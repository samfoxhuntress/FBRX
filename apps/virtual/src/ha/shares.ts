import { createHash, randomBytes } from 'node:crypto';
import { watch, type FSWatcher, type Stats } from 'node:fs';
import { chmod, chown, lchown, lstat, mkdir, open, readdir, readlink, rename, rm, symlink, utimes } from 'node:fs/promises';
import { join, sep } from 'node:path';
import { z } from 'zod';
import { FILES_ACCOUNT_RE, type HaCopyView } from '@fbrx/shared';

/**
 * High availability for the file shares: what people save in them is copied to the standby as it is saved, about a
 * second behind (decided with Sam, 2026-11-30: on every server as installed, with no spare disk).
 *
 * On the active server a watcher hears every change under the shares' folder; once a file has been quiet for a moment
 * (or has changed on and on for a few seconds) it goes to the standby in signed parts, and the standby puts it in place
 * only when its size and SHA-256 match, with its owner (by name), mode and time. Folders, links and deletions go the
 * same way. A comparison of both sides (on becoming active, every few minutes, and for a folder that appears whole, as
 * a move does) catches whatever a watcher can miss. The share accounts go too: their Samba password hashes, never the
 * passwords, so the same people sign in after a takeover.
 */

/** One part of a file in a request (requests between the two are limited to 16 MiB, base64 included). */
export const SHARE_CHUNK = 4 * 1024 * 1024;
/** A change goes once its file has been quiet this long. */
const SETTLE_MS = 300;
/** A file changing on and on goes anyway after this long (and again when it changes). */
const MAX_WAIT_MS = 5_000;
/** Both sides compared this often, besides on becoming active. */
const RECONCILE_MS = 5 * 60_000;
/** Entries in one part of a comparison. */
const MANIFEST_PART = 4000;
/** Files in the middle of arriving on the standby (never copied, never shown by Samba's listing as anything else). */
export const SHARE_TMP = '.fbrx-ha-';

/** A share account as Samba keeps it: the NT hash of its password and whether it may sign in. */
export interface ShareAccount {
  name: string;
  ntHash: string;
  enabled: boolean;
}

/** One file, folder or link under the shares' folder (p is relative, with /). */
export interface ShareEntry {
  p: string;
  k: 'f' | 'd' | 'l';
  size?: number;
  mtime?: number;
  mode: number;
  u: string;
  g: string;
  t?: string;
}

export interface ShareNames {
  user(uid: number): string;
  group(gid: number): string;
  uid(name: string): number | null;
  gid(name: string): number | null;
}

export interface ShareMirrorOptions {
  /** The shares' folder (each share is a folder in it). */
  root: string;
  /** A signed request to the partner (HaService's peer op "share"). */
  send: (payload: object, timeoutMs?: number) => Promise<unknown>;
  /** Owners by name, so they match on both servers. */
  names: ShareNames;
  /** Samba's share accounts (their hashes), read on the active server and set on the standby. */
  accounts?: { read(): Promise<ShareAccount[]>; write(list: ShareAccount[]): Promise<void> };
  log: (level: 'info' | 'warn' | 'error', msg: string) => void;
  /** Tests make these quicker. */
  settleMs?: number;
  reconcileMs?: number;
}

const PathSchema = z
  .string()
  .min(1)
  .max(4096)
  .refine((p) => !p.startsWith('/') && !p.includes('\0') && p.split('/').every((s) => s && s !== '.' && s !== '..' && !s.startsWith(SHARE_TMP)), 'Not a path in the shares');
const Owner = { mode: z.number().int().min(0).max(0o7777), u: z.string().max(64), g: z.string().max(64) };
const EntrySchema = z.object({ p: PathSchema, k: z.enum(['f', 'd', 'l']), size: z.number().int().min(0).optional(), mtime: z.number().optional(), t: z.string().max(4096).optional(), ...Owner });
export const ShareOpSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('put'),
    p: PathSchema,
    id: z.string().regex(/^[\w-]{8,40}$/),
    offset: z.number().int().min(0),
    data: z.string().max(Math.ceil(SHARE_CHUNK / 3) * 4 + 8),
    done: z.object({ size: z.number().int().min(0), sha256: z.string().regex(/^[a-f0-9]{64}$/), mtime: z.number(), ...Owner }).optional(),
  }),
  z.object({ kind: z.literal('dir'), p: PathSchema, ...Owner }),
  z.object({ kind: z.literal('meta'), p: PathSchema, mtime: z.number().optional(), ...Owner }),
  z.object({ kind: z.literal('link'), p: PathSchema, t: z.string().min(1).max(4096), u: Owner.u, g: Owner.g }),
  z.object({ kind: z.literal('del'), p: PathSchema }),
  z.object({ kind: z.literal('manifest'), id: z.string().regex(/^[\w-]{8,40}$/), scope: z.string().max(4096), part: z.number().int().min(0), last: z.boolean(), entries: z.array(EntrySchema).max(MANIFEST_PART) }),
  z.object({ kind: z.literal('accounts'), list: z.array(z.object({ name: z.string().regex(FILES_ACCOUNT_RE), ntHash: z.string().regex(/^[A-F0-9]{32}$/i), enabled: z.boolean() })).max(5000) }),
]);
export type ShareOp = z.infer<typeof ShareOpSchema>;

interface Pending {
  first: number;
  last: number;
}

const errno = (e: unknown) => (e as NodeJS.ErrnoException)?.code;
const toPosix = (p: string) => p.split(sep).join('/');

/** Walks a folder: every file, folder and link under it, with what is compared (temporary files left out). */
async function walk(root: string, scope: string, names: ShareNames): Promise<ShareEntry[]> {
  const out: ShareEntry[] = [];
  const visit = async (rel: string) => {
    let items: import('node:fs').Dirent[];
    try {
      items = await readdir(rel ? join(root, rel) : root, { withFileTypes: true });
    } catch (e) {
      if (errno(e) === 'ENOENT' || errno(e) === 'ENOTDIR') return;
      throw e;
    }
    for (const d of items) {
      if (d.name.startsWith(SHARE_TMP)) continue;
      const p = rel ? `${rel}/${d.name}` : d.name;
      const e = await entry(root, p, names).catch(() => null);
      if (!e) continue;
      out.push(e);
      if (e.k === 'd') await visit(p);
    }
  };
  if (scope) {
    const top = await entry(root, scope, names).catch(() => null);
    if (!top) return out;
    out.push(top);
    if (top.k === 'd') await visit(scope);
  } else await visit('');
  return out;
}

/**
 * A whole-millisecond time as seconds for `utimes`, half a millisecond in: seconds as a binary fraction can fall just
 * short (.462 as .46199…), which the file system keeps and reads back as the millisecond before.
 */
const stamp = (ms: number) => (ms + 0.5) / 1000;

async function entry(root: string, p: string, names: ShareNames, st?: Stats): Promise<ShareEntry | null> {
  const s = st ?? (await lstat(join(root, p)));
  const base = { p, mode: s.mode & 0o7777, u: names.user(s.uid), g: names.group(s.gid) };
  if (s.isDirectory()) return { ...base, k: 'd' };
  if (s.isSymbolicLink()) return { ...base, k: 'l', t: await readlink(join(root, p)) };
  // Whole milliseconds, rounded down: what setting the time on the other side gives back (see `stamp`).
  if (s.isFile()) return { ...base, k: 'f', size: s.size, mtime: Math.floor(s.mtimeMs) };
  return null;
}

class Absent extends Error {}

/** The shares' copy: sending on the active server, putting in place on the standby. */
export class ShareMirror {
  readonly name = 'shares';
  readonly label = 'File shares';
  private active = false;
  private watcher: FSWatcher | null = null;
  private timers: NodeJS.Timeout[] = [];
  private readonly pending = new Map<string, Pending>();
  private working = false;
  /** A comparison of both sides is due (null: none), and for which folder ('' is all of them). */
  private reconcileDue = new Set<string>();
  private reconciling = false;
  /** Changes taken off the queue and on their way now (the standby is not caught up until they arrive). */
  private inFlight = 0;
  private reconciledOnce = false;
  private accountsDue = false;
  private failingSince: number | null = null;
  private retryAt = 0;
  private lastOkAt: number | null = null;
  /** The standby has no files role: nothing is copied, and it is asked again every few minutes. */
  private absent = false;
  /** On the standby: files arriving, and comparisons being received. */
  private readonly arriving = new Map<string, { id: string; size: number; tmp: string }>();
  private readonly manifests = new Map<string, { scope: string; entries: ShareEntry[]; parts: number }>();
  private currentAt: string | null = null;
  private readonly settleMs: number;
  private readonly reconcileMs: number;

  constructor(private readonly o: ShareMirrorOptions) {
    this.settleMs = o.settleMs ?? SETTLE_MS;
    this.reconcileMs = o.reconcileMs ?? RECONCILE_MS;
  }

  // ------------------------------------------------------------------------------------------- active side

  /** This server became the active one of a pair (on: send to the standby) or stopped being it. */
  setActive(on: boolean): void {
    if (on === this.active) return;
    this.active = on;
    this.stopWatching();
    this.pending.clear();
    this.reconcileDue.clear();
    this.reconciledOnce = false;
    this.failingSince = null;
    this.absent = false;
    this.retryAt = 0;
    if (!on) return;
    // Everything compared first: the standby may have been away, or had the work (its newer files win nothing).
    this.reconcileDue.add('');
    this.accountsDue = true;
    this.startWatching();
    const every = (ms: number, fn: () => void) => {
      const t = setInterval(fn, ms);
      t.unref?.();
      this.timers.push(t);
    };
    every(Math.max(20, Math.round(this.settleMs / 3)), () => void this.pump());
    every(this.reconcileMs, () => this.reconcileDue.add(''));
  }

  /** The share accounts changed (added, removed, a new password): they go at once. */
  accountsChanged(): void {
    if (this.active) this.accountsDue = true;
  }

  private startWatching() {
    try {
      this.watcher = watch(this.o.root, { recursive: true }, (_event, file) => {
        if (!file) return void this.reconcileDue.add('');
        const p = toPosix(String(file));
        if (p.split('/').some((s) => s.startsWith(SHARE_TMP))) return;
        const now = Date.now();
        const was = this.pending.get(p);
        this.pending.set(p, { first: was?.first ?? now, last: now });
      });
      this.watcher.on('error', (e) => {
        // Too many folders to watch, or the folder went: the comparisons carry on, more often.
        this.o.log('warn', `High availability: watching the shares stopped (${(e as Error).message}); they are compared every few seconds instead`);
        this.stopWatching();
        const t = setInterval(() => this.reconcileDue.add(''), 15_000);
        t.unref?.();
        this.timers.push(t);
      });
    } catch (e) {
      this.o.log('warn', `High availability: the shares cannot be watched (${(e as Error).message}); they are compared every few seconds instead`);
      const t = setInterval(() => this.reconcileDue.add(''), 15_000);
      t.unref?.();
      this.timers.push(t);
    }
  }

  private stopWatching() {
    this.watcher?.close();
    this.watcher = null;
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
  }

  stop(): void {
    this.setActive(false);
  }

  /** To the standby; one without the files role answers that it has no shares to copy to. */
  private async send(payload: object, timeoutMs?: number): Promise<unknown> {
    const r = await this.o.send(payload, timeoutMs);
    if ((r as { absent?: boolean } | null)?.absent === true) throw new Absent();
    return r;
  }

  /** Sends what is due, one thing at a time: the accounts, a comparison, then the changes that have settled. */
  private async pump(): Promise<void> {
    if (!this.active || this.working) return;
    if (Date.now() < this.retryAt) {
      if (this.absent) this.pending.clear();
      return;
    }
    this.working = true;
    try {
      if (this.accountsDue && this.o.accounts) {
        await this.send({ kind: 'accounts', list: await this.o.accounts.read() }, 30_000);
        this.accountsDue = false;
      }
      const scope = this.reconcileDue.has('') ? '' : [...this.reconcileDue][0];
      if (scope !== undefined) {
        this.reconcileDue.delete(scope);
        await this.reconcile(scope).catch((e) => {
          this.reconcileDue.add(scope);
          throw e;
        });
        if (scope === '') this.reconciledOnce = true;
      }
      const now = Date.now();
      for (const [p, w] of [...this.pending]) {
        if (!this.active) break;
        if (now - w.last < this.settleMs && now - w.first < MAX_WAIT_MS) continue;
        this.pending.delete(p);
        this.inFlight++;
        try {
          await this.sendPath(p);
        } catch (e) {
          // Back in the queue, as it was: it waits for the standby.
          if (!this.pending.has(p)) this.pending.set(p, w);
          throw e;
        } finally {
          this.inFlight--;
        }
      }
      this.failingSince = null;
      this.lastOkAt = Date.now();
      this.absent = false;
    } catch (e) {
      if (e instanceof Absent) {
        // Compared whole when the standby has the role, so nothing that changed meanwhile is missed.
        if (!this.absent) this.o.log('info', 'High availability: the standby has no file server role, so the shares are not copied');
        this.absent = true;
        this.failingSince = null;
        this.pending.clear();
        this.reconcileDue.add('');
        this.reconciledOnce = false;
        this.accountsDue = !!this.o.accounts;
        this.retryAt = Date.now() + this.reconcileMs;
        return;
      }
      if (this.failingSince === null) {
        this.failingSince = Date.now();
        this.o.log('warn', `High availability: copying the shares failed: ${(e as Error).message}`);
      }
      // The standby away for long: one comparison when it is back, instead of every change one by one.
      if (this.pending.size > 5000) {
        this.pending.clear();
        this.reconcileDue.add('');
        this.reconciledOnce = false;
      }
      this.retryAt = Date.now() + Math.min(10_000, 1_000 + (Date.now() - this.failingSince) / 4);
    } finally {
      this.working = false;
    }
  }

  /** One path as it is now: sent, or deleted on the standby when it is gone here. */
  private async sendPath(p: string): Promise<void> {
    let st: Stats;
    try {
      st = await lstat(join(this.o.root, p));
    } catch (e) {
      if (errno(e) === 'ENOENT' || errno(e) === 'ENOTDIR') return void (await this.send({ kind: 'del', p }));
      throw e;
    }
    const e = await entry(this.o.root, p, this.o.names, st);
    if (!e) return;
    if (e.k === 'd') {
      await this.send({ kind: 'dir', p, mode: e.mode, u: e.u, g: e.g });
      // A folder that appears whole (moved in, unpacked) has things in it the watcher may not name one by one.
      this.reconcileDue.add(p);
    } else if (e.k === 'l') await this.send({ kind: 'link', p, t: e.t!, u: e.u, g: e.g });
    else await this.sendFile(e);
  }

  /** A file in parts; it changing while it goes means it goes again (its next change is heard). */
  private async sendFile(e: ShareEntry): Promise<void> {
    const fh = await open(join(this.o.root, e.p), 'r').catch((err) => {
      if (errno(err) === 'ENOENT') return null;
      throw err;
    });
    if (!fh) return void (await this.send({ kind: 'del', p: e.p }));
    try {
      const id = randomBytes(9).toString('base64url');
      const hash = createHash('sha256');
      const buf = Buffer.allocUnsafe(SHARE_CHUNK);
      let offset = 0;
      for (;;) {
        const { bytesRead } = await fh.read(buf, 0, SHARE_CHUNK, offset);
        const part = buf.subarray(0, bytesRead);
        hash.update(part);
        const last = bytesRead < SHARE_CHUNK;
        let done: object | undefined;
        if (last) {
          const now = await fh.stat();
          if (now.size !== offset + bytesRead || Math.floor(now.mtimeMs) !== e.mtime) {
            // Written to while it went: heard again, and sent when it settles.
            const t = Date.now();
            this.pending.set(e.p, { first: t, last: t });
            return;
          }
          done = { size: offset + bytesRead, sha256: hash.digest('hex'), mtime: e.mtime!, mode: e.mode, u: e.u, g: e.g };
        }
        await this.send({ kind: 'put', p: e.p, id, offset, data: part.toString('base64'), ...(done ? { done } : {}) }, 60_000);
        offset += bytesRead;
        if (last) return;
      }
    } finally {
      await fh.close();
    }
  }

  /** Both sides compared under a folder ('' : all of them): what differs here is sent, what is only there deleted. */
  private async reconcile(scope: string): Promise<void> {
    this.reconciling = scope === '';
    try {
      const entries = await walk(this.o.root, scope, this.o.names);
      const id = randomBytes(9).toString('base64url');
      let answer: { need: string[]; meta: string[] } = { need: [], meta: [] };
      const parts = Math.max(1, Math.ceil(entries.length / MANIFEST_PART));
      for (let i = 0; i < parts; i++) {
        const last = i === parts - 1;
        const r = (await this.send({ kind: 'manifest', id, scope, part: i, last, entries: entries.slice(i * MANIFEST_PART, (i + 1) * MANIFEST_PART) }, 120_000)) as { need?: string[]; meta?: string[] };
        if (last) answer = { need: r.need ?? [], meta: r.meta ?? [] };
      }
      const byPath = new Map(entries.map((e) => [e.p, e]));
      // Folders first (in order, parents before children), then the files.
      for (const p of answer.need) {
        const e = byPath.get(p);
        if (!e) continue;
        if (e.k === 'd') await this.send({ kind: 'dir', p, mode: e.mode, u: e.u, g: e.g });
        else if (e.k === 'l') await this.send({ kind: 'link', p, t: e.t!, u: e.u, g: e.g });
      }
      for (const p of answer.meta) {
        const e = byPath.get(p);
        if (e) await this.send({ kind: 'meta', p, mode: e.mode, u: e.u, g: e.g, ...(e.k === 'f' ? { mtime: e.mtime } : {}) });
      }
      for (const p of answer.need) {
        const e = byPath.get(p);
        if (e?.k === 'f' && !this.pending.has(p)) await this.sendFile(e);
      }
    } finally {
      this.reconciling = false;
    }
  }

  /** How far behind the standby is, for the page and the alerts. */
  view(): HaCopyView {
    const oldest = Math.min(...[...this.pending.values()].map((w) => w.first));
    const behind = this.pending.size + this.inFlight + (this.reconcileDue.size ? 1 : 0);
    if (!this.active) return { name: this.name, label: this.label, state: 'caught-up', behind: 0, behindMs: null, currentAt: this.currentAt };
    if (this.absent) return { name: this.name, label: this.label, state: 'absent', behind: 0, behindMs: null, currentAt: null };
    const state: HaCopyView['state'] = this.failingSince !== null && !this.lastOkAt ? 'waiting' : this.reconciling || !this.reconciledOnce ? 'full-copy' : behind ? 'copying' : 'caught-up';
    const since = Number.isFinite(oldest) ? oldest : this.failingSince;
    return { name: this.name, label: this.label, state, behind, behindMs: state === 'caught-up' || since === null ? null : Date.now() - since, currentAt: null };
  }

  caughtUp(): boolean {
    return !this.active || this.absent || (this.reconciledOnce && !this.reconciling && !this.pending.size && !this.inFlight && !this.reconcileDue.size && !this.accountsDue && this.failingSince === null);
  }

  /** Waits until everything that changed so far is on the standby (before a switchover), or the time is up. */
  async flush(timeoutMs: number): Promise<boolean> {
    for (const until = Date.now() + timeoutMs; Date.now() < until; ) {
      for (const w of this.pending.values()) w.first = w.last = 0;
      await this.pump();
      if (this.caughtUp()) return true;
      await new Promise((r) => setTimeout(r, 50));
    }
    return this.caughtUp();
  }

  // ------------------------------------------------------------------------------------------- standby side

  /** A request from the active server (HaService checked it is the partner's, and that this server is the standby). */
  async receive(raw: unknown): Promise<unknown> {
    const m = ShareOpSchema.parse(raw);
    this.currentAt = new Date().toISOString();
    switch (m.kind) {
      case 'put':
        return this.put(m);
      case 'dir': {
        const full = await this.inside(m.p);
        const st = await lstat(full).catch(() => null);
        if (st && !st.isDirectory()) await rm(full, { recursive: true, force: true });
        await mkdir(full, { recursive: true });
        await this.own(full, m.mode, m.u, m.g);
        return { ok: true };
      }
      case 'meta': {
        const full = await this.inside(m.p);
        await this.own(full, m.mode, m.u, m.g).catch((e) => {
          if (errno(e) !== 'ENOENT') throw e;
        });
        if (m.mtime !== undefined) await utimes(full, Date.now() / 1000, stamp(m.mtime)).catch(() => undefined);
        return { ok: true };
      }
      case 'link': {
        const full = await this.inside(m.p);
        await this.parent(m.p);
        await rm(full, { recursive: true, force: true });
        await symlink(m.t, full);
        await this.own(full, null, m.u, m.g, true);
        return { ok: true };
      }
      case 'del':
        await rm(await this.inside(m.p), { recursive: true, force: true });
        this.arriving.delete(m.p);
        return { ok: true };
      case 'manifest':
        return this.compare(m);
      case 'accounts':
        await this.o.accounts?.write(m.list);
        return { ok: true };
    }
  }

  /** Where a path is here, checked to be inside the shares' folder. */
  private path(p: string): string {
    const full = join(this.o.root, ...p.split('/'));
    if (!full.startsWith(this.o.root + sep)) throw new Error('Not a path in the shares');
    return full;
  }

  /** Nothing is written, changed or deleted through a link: each folder on the way must be a folder. */
  private async inside(p: string): Promise<string> {
    const segs = p.split('/');
    for (let i = 1; i < segs.length; i++) {
      const st = await lstat(join(this.o.root, ...segs.slice(0, i))).catch(() => null);
      if (st?.isSymbolicLink()) throw new Error(`${segs.slice(0, i).join('/')} is a link: nothing is put through it`);
    }
    return this.path(p);
  }

  /** A file's folders, made (as the file server makes share folders) when the folder op has not come yet. */
  private async parent(p: string) {
    const i = p.lastIndexOf('/');
    if (i > 0) await mkdir(this.path(p.slice(0, i)), { recursive: true });
  }

  private async own(full: string, mode: number | null, u: string, g: string, link = false) {
    if (mode !== null && !link) await chmod(full, mode);
    const uid = this.o.names.uid(u);
    const gid = this.o.names.gid(g);
    if (uid === null && gid === null) return;
    try {
      // A link is changed itself, not what it points to.
      if (link) await lchown(full, uid ?? -1, gid ?? -1);
      else await chown(full, uid ?? -1, gid ?? -1);
    } catch (e) {
      // Not root (tests, development): the files stay this program's.
      if (errno(e) !== 'EPERM') throw e;
    }
  }

  private async put(m: Extract<ShareOp, { kind: 'put' }>): Promise<unknown> {
    const full = await this.inside(m.p);
    const tmp = join(full.slice(0, full.lastIndexOf(sep)), `${SHARE_TMP}${m.id}`);
    let cur = this.arriving.get(m.p);
    if (m.offset === 0) {
      if (cur && cur.id !== m.id) await rm(cur.tmp, { force: true });
      await this.parent(m.p);
      cur = { id: m.id, size: 0, tmp };
      this.arriving.set(m.p, cur);
      await rm(tmp, { force: true });
    }
    if (!cur || cur.id !== m.id || cur.size !== m.offset) throw new Error(`Out of step on ${m.p}: send it again`);
    const data = Buffer.from(m.data, 'base64');
    const fh = await open(tmp, m.offset === 0 ? 'w' : 'r+');
    try {
      await fh.write(data, 0, data.length, m.offset);
      if (m.done) await fh.sync();
    } finally {
      await fh.close();
    }
    cur.size += data.length;
    if (!m.done) return { ok: true };
    this.arriving.delete(m.p);
    // Whole and the same, or nothing changes here.
    const hash = createHash('sha256');
    const fr = await open(tmp, 'r');
    let size = 0;
    try {
      for await (const chunk of fr.createReadStream()) {
        hash.update(chunk as Buffer);
        size += (chunk as Buffer).length;
      }
    } finally {
      await fr.close().catch(() => undefined);
    }
    if (size !== m.done.size || hash.digest('hex') !== m.done.sha256) {
      await rm(tmp, { force: true });
      throw new Error(`${m.p} did not arrive whole: send it again`);
    }
    await this.own(tmp, m.done.mode, m.done.u, m.done.g);
    await utimes(tmp, Date.now() / 1000, stamp(m.done.mtime));
    const st = await lstat(full).catch(() => null);
    if (st?.isDirectory()) await rm(full, { recursive: true, force: true });
    await rename(tmp, full);
    return { ok: true };
  }

  /** The active server's list against what is here: what it should send, and what is only here (deleted now). */
  private async compare(m: Extract<ShareOp, { kind: 'manifest' }>): Promise<unknown> {
    let acc = this.manifests.get(m.id);
    if (m.part === 0 || !acc) {
      acc = { scope: m.scope, entries: [], parts: 0 };
      this.manifests.set(m.id, acc);
    }
    if (m.part !== acc.parts) throw new Error('Out of step: compare again');
    acc.entries.push(...m.entries);
    acc.parts++;
    if (!m.last) return { ok: true };
    this.manifests.delete(m.id);
    if (acc.scope && PathSchema.safeParse(acc.scope).success === false) throw new Error('Not a path in the shares');
    // Temporary files left by an interrupted copy go first.
    await this.sweepTemps(acc.scope);
    const mine = await walk(this.o.root, acc.scope, this.o.names);
    const theirs = new Map(acc.entries.map((e) => [e.p, e]));
    const here = new Map(mine.map((e) => [e.p, e]));
    // Only here: deleted, deepest first (a folder's things before the folder).
    const extra = mine.filter((e) => !theirs.has(e.p)).sort((a, b) => b.p.length - a.p.length);
    for (const e of extra) await rm(this.path(e.p), { recursive: true, force: true });
    const need: string[] = [];
    const meta: string[] = [];
    for (const e of acc.entries) {
      const h = here.get(e.p);
      if (!h || h.k !== e.k || (e.k === 'f' && (h.size !== e.size || h.mtime !== e.mtime)) || (e.k === 'l' && h.t !== e.t)) need.push(e.p);
      else if (e.k !== 'l' && (h.mode !== e.mode || h.u !== e.u || h.g !== e.g)) meta.push(e.p);
    }
    return { need, meta, removed: extra.length };
  }

  private async sweepTemps(scope: string) {
    const base = scope ? this.path(scope) : this.o.root;
    const visit = async (dir: string) => {
      const items = await readdir(dir, { withFileTypes: true }).catch(() => []);
      for (const d of items) {
        const full = join(dir, d.name);
        if (d.name.startsWith(SHARE_TMP)) {
          if (![...this.arriving.values()].some((a) => a.tmp === full)) await rm(full, { force: true });
        } else if (d.isDirectory()) await visit(full);
      }
    };
    await visit(base);
  }
}

/** Owners by name from the system's account files (FBRX Server), read again when an unknown id or name comes up. */
export function systemNames(read: (path: string) => string): ShareNames {
  let users = new Map<number, string>();
  let groups = new Map<number, string>();
  let byUser = new Map<string, number>();
  let byGroup = new Map<string, number>();
  const load = () => {
    const parse = (text: string) => text.split('\n').filter((l) => l && !l.startsWith('#')).map((l) => l.split(':'));
    const pw = parse(safe(() => read('/etc/passwd')));
    const gr = parse(safe(() => read('/etc/group')));
    users = new Map(pw.map((f) => [Number(f[2]), f[0]!]));
    groups = new Map(gr.map((f) => [Number(f[2]), f[0]!]));
    byUser = new Map(pw.map((f) => [f[0]!, Number(f[2])]));
    byGroup = new Map(gr.map((f) => [f[0]!, Number(f[2])]));
  };
  const safe = (f: () => string) => {
    try {
      return f();
    } catch {
      return '';
    }
  };
  load();
  const look = <K, V>(m: () => Map<K, V>, k: K): V | undefined => {
    if (!m().has(k)) load();
    return m().get(k);
  };
  return {
    user: (uid) => look(() => users, uid) ?? String(uid),
    group: (gid) => look(() => groups, gid) ?? String(gid),
    uid: (name) => look(() => byUser, name) ?? null,
    gid: (name) => look(() => byGroup, name) ?? null,
  };
}

/** Owners as numbers (development and tests, where nothing is chown'd). */
export const plainNames: ShareNames = {
  user: (uid) => String(uid),
  group: (gid) => String(gid),
  uid: (name) => (/^\d+$/.test(name) ? Number(name) : null),
  gid: (name) => (/^\d+$/.test(name) ? Number(name) : null),
};
