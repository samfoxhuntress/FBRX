import { createHash } from 'node:crypto';
import { z } from 'zod';
import { type HaCopyView, VM_COPY_CONTINUOUS, type VmCopySchedule, vmCopyScheduleText } from '@fbrx/shared';
import type { HaStream } from './service';

/**
 * High availability for virtual machines: each machine's disks are copied to the standby a few seconds behind, with
 * its definition (chunk 6 of the 2.7.0 work).
 *
 * A running machine is copied in rounds: a checkpoint (a dirty bitmap kept in its disk) marks a moment, a pull backup
 * exports the disk as it was then, and only what changed since the round before is read and sent. The standby writes a
 * round into a stage beside its copy and applies it whole, so its copy is always the machine's disk as it was at the
 * start of a round (as after a power cut), never half of one. A stopped machine's disk is copied once more as it was
 * left. Where no checkpoint can be trusted (the first copy, a snapshot gone back to, a crash), the whole disk is
 * compared block by block and only what differs is sent.
 */

/** The most one message carries. */
export const VM_CHUNK = 4 * 1024 * 1024;
/** What a full comparison hashes at a time. */
export const VM_BLOCK = 1024 * 1024;
/** FBRX's checkpoints on a machine start with this; the number after it is when it was made. */
export const VM_CHECKPOINT = 'fbrx-ha-';
const HASH_BATCH = 64;
/** Writes on their way to the standby at once. */
const WINDOW = 3;

export interface Extent {
  start: number;
  length: number;
}

/** A disk of a machine, on the active server. */
export interface SourceDisk {
  /** Its target (vda, sda). */
  target: string;
  path: string;
  /** Its size as the machine sees it, in bytes. */
  size: number;
  /** Only qcow2 disks keep checkpoints. */
  format: string;
  /** Where the standby keeps its copy: the path inside the images folder (null: somewhere else). */
  rel: string | null;
}

export interface SourceVm {
  id: string;
  name: string;
  running: boolean;
  /** Its definition, copied to the standby. */
  xml: string;
  autostart: boolean;
  disks: SourceDisk[];
  /** Its own small files that go with it: its UEFI settings, its TPM's state (BitLocker's keys are sealed in it). */
  files?: Array<{ which: VmFileKind; path: string }>;
}

export type VmFileKind = 'nvram' | 'tpm';
/** The most a machine's own file may be. */
const VM_FILE_MAX = 8 * 1024 * 1024;

/** One look at a machine's disks, as they were at one moment. */
export interface DiskRead {
  /**
   * What to copy: since a checkpoint, the areas that changed; for a whole copy, the areas that hold data (the rest
   * reads as zeroes).
   */
  extents(target: string): Promise<Extent[]>;
  read(target: string, offset: number, length: number): Promise<Buffer>;
  end(): Promise<void>;
}

/** The active server's side: its machines, and reading their disks. */
export interface VmDiskSource {
  list(): Promise<SourceVm[]>;
  /** FBRX's checkpoints on the machine, oldest first. */
  checkpoints(vm: SourceVm): Promise<string[]>;
  /** A running machine: its disks now, all of them (since null) or what changed since a checkpoint; makes `next`. */
  backup(vm: SourceVm, since: string | null, next: string): Promise<DiskRead>;
  /** A stopped machine: its disks as left, all of them (since null) or what changed since these checkpoints. */
  offline(vm: SourceVm, since: string[] | null): Promise<DiskRead>;
  dropCheckpoints(vm: SourceVm, names: string[]): Promise<void>;
  /** What the disks' files look like now (sizes and change times), to tell that a stopped machine's did not change. */
  stamp(vm: SourceVm): Promise<string>;
}

/** Writes into the standby's copy of one disk (or into its stage). */
export interface DiskWriter {
  write(offset: number, data: Buffer): Promise<void>;
  zero(offset: number, length: number): Promise<void>;
  read(offset: number, length: number): Promise<Buffer>;
  close(): Promise<void>;
}

/** The standby's side: its copies of the active server's disks. */
export interface VmDiskTarget {
  /** The copy's size (null: there is none). */
  size(disk: TargetDisk): Promise<number | null>;
  /** The areas of the copy that hold data (to clear only those where the machine's disk has none). */
  allocated(disk: TargetDisk): Promise<Extent[]>;
  /** Straight into the copy (made or grown to `size` first), or into a stage applied whole later. */
  open(disk: TargetDisk, size: number, stage: boolean): Promise<DiskWriter>;
  /** Applies a stage to the copy; safe to repeat (a restart in between), nothing if there is none. */
  apply(disk: TargetDisk): Promise<void>;
  discard(disk: TargetDisk): Promise<void>;
  remove(disk: TargetDisk): Promise<void>;
  /** The machine as defined here (from a time this server served it), when it is off: deleted on the active server. */
  forget?(vm: string): Promise<void>;
  /** Its UEFI settings or TPM state, where this server keeps them for it (its definition says where). */
  writeFile?(vm: VmCopy, which: VmFileKind, data: Buffer): Promise<void>;
}

/** A disk's copy on the standby: the machine's id, its target, and where the active server keeps it. */
export interface TargetDisk {
  vm: string;
  target: string;
  rel: string | null;
}

/** The standby's record of one machine's copy. */
export interface VmCopy {
  id: string;
  name: string;
  xml: string;
  autostart: boolean;
  /** Was it running on the active server (the takeover starts those). */
  running: boolean;
  disks: Array<{ target: string; rel: string | null; size: number; complete: boolean }>;
  /** The checkpoint its disks match (null: none to go on from). */
  round: string | null;
  /** The moment its disks are as of. */
  currentAt: string | null;
  /** A round being applied (redone after a restart). */
  applying: { round: string | null; at: string; staged: string[]; all: string[] } | null;
}

export interface VmStore {
  get<T>(key: string): T | null;
  put(key: string, value: unknown): void;
}

const ACTIVE_KEY = 'ha.vms.sent';
const STANDBY_KEY = 'ha.vms.copies';

const Name = z.string().min(1).max(128);
const Target = z.string().regex(/^[a-z]{2,4}[a-z0-9]{0,4}$/);
const Rel = z
  .string()
  .max(512)
  .refine((r) => !r.startsWith('/') && !r.split('/').some((p) => p === '..' || p === '.' || p === ''), 'Not a path inside the images folder')
  .nullable();
const Id = z.string().regex(/^[0-9a-f-]{8,64}$/i);
const Offset = z.number().int().min(0).max(2 ** 53);
const DiskSpec = z.object({ target: Target, rel: Rel, size: Offset });
const VmOpSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('vms'), vms: z.array(z.object({ id: Id, name: Name, xml: z.string().max(256 * 1024), autostart: z.boolean(), running: z.boolean(), disks: z.array(DiskSpec).max(32) })).max(500) }),
  z.object({ kind: z.literal('state'), id: Id }),
  z.object({ kind: z.literal('begin'), id: Id, disks: z.array(DiskSpec.extend({ stage: z.boolean() })).max(32) }),
  z.object({ kind: z.literal('w'), id: Id, target: Target, offset: Offset, data: z.string().max(Math.ceil(VM_CHUNK / 3) * 4 + 4) }),
  z.object({ kind: z.literal('z'), id: Id, target: Target, ranges: z.array(z.tuple([Offset, Offset])).max(10_000) }),
  z.object({ kind: z.literal('holes'), id: Id, target: Target, ranges: z.array(z.tuple([Offset, Offset])).max(100_000) }),
  z.object({ kind: z.literal('hashes'), id: Id, target: Target, offset: Offset, length: z.number().int().min(1).max(HASH_BATCH * VM_BLOCK), block: z.number().int().min(4096).max(VM_CHUNK), sums: z.array(z.string().regex(/^[0-9a-f]{64}$/)).max(HASH_BATCH) }),
  z.object({ kind: z.literal('commit'), id: Id, round: z.string().max(64).nullable(), at: z.string().max(40) }),
  z.object({ kind: z.literal('abort'), id: Id }),
  z.object({ kind: z.literal('file'), id: Id, which: z.enum(['nvram', 'tpm']), data: z.string().max(Math.ceil(VM_FILE_MAX / 3) * 4 + 4) }),
]);
type VmOp = z.infer<typeof VmOpSchema>;

interface Sent {
  /** The checkpoint the standby's copy matches, as far as this server knows. */
  delivered: string | null;
  /** A stopped machine's disks as last copied (their stamp). */
  offline: string | null;
  /** Its own files as last sent (their stamps). */
  files?: Record<string, string>;
  /** When its last round began (ms): the standby's copy is as of then. */
  at?: number;
}

/** On the active server: how each machine's copy stands, for the page. */
interface Live {
  name: string;
  running: boolean;
  /** The moment the standby's copy is as of (ms). */
  copiedAt: number | null;
  /** First seen without a current copy (ms). */
  waitingSince: number | null;
  /** On a schedule: when its next round is due (ms); null when it is copied continuously. */
  dueAt: number | null;
  full: boolean;
  error: string | null;
}

class Absent extends Error {}
/** A round stopped for an operation on the machine (or this server stopping being the active one). */
class Interrupted extends Error {}

const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

/** When, for the page: "at 13:00" today, else "on Tuesday at 02:00". */
function clock(ms: number, now: number): string {
  const d = new Date(ms);
  const hm = `at ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  return new Date(now).toDateString() === d.toDateString() ? hm : `on ${['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][d.getDay()]} ${hm}`;
}

/**
 * When a running machine's next round is due on a schedule, after its last round at `last` (ms): null when it is
 * copied continuously. At set times it is the first of them after `last`, on the server's own clock.
 */
export function nextCopyAt(s: VmCopySchedule, last: number | null, now = Date.now()): number | null {
  if (s.mode === 'continuous') return null;
  if (last === null) return now;
  if (s.mode === 'every') return last + s.everyMin * 60_000;
  const times = [...s.times].sort().map((t) => t.split(':').map(Number) as [number, number]);
  const from = new Date(last);
  for (let d = 0; d <= 8; d++) {
    const day = new Date(from.getFullYear(), from.getMonth(), from.getDate() + d);
    if (!s.days.includes(day.getDay())) continue;
    for (const [h, m] of times) {
      const at = new Date(day.getFullYear(), day.getMonth(), day.getDate(), h, m).getTime();
      if (at > last) return at;
    }
  }
  return null;
}
const isZero = (b: Buffer) => {
  for (let i = 0; i < b.length; i++) if (b[i] !== 0) return false;
  return true;
};

/** The areas in [0, size) that none of the extents cover. */
export function holes(extents: Extent[], size: number): Extent[] {
  const out: Extent[] = [];
  let at = 0;
  for (const e of [...extents].sort((a, b) => a.start - b.start)) {
    if (e.start > at) out.push({ start: at, length: e.start - at });
    at = Math.max(at, e.start + e.length);
  }
  if (at < size) out.push({ start: at, length: size - at });
  return out;
}

/** Where two lists of areas overlap. */
export function overlap(a: Extent[], b: Extent[]): Extent[] {
  const out: Extent[] = [];
  const x = [...a].sort((p, q) => p.start - q.start);
  const y = [...b].sort((p, q) => p.start - q.start);
  let i = 0;
  let j = 0;
  while (i < x.length && j < y.length) {
    const s = Math.max(x[i]!.start, y[j]!.start);
    const e = Math.min(x[i]!.start + x[i]!.length, y[j]!.start + y[j]!.length);
    if (s < e) out.push({ start: s, length: e - s });
    if (x[i]!.start + x[i]!.length < y[j]!.start + y[j]!.length) i++;
    else j++;
  }
  return out;
}

export class VmMirror implements HaStream {
  readonly name = 'vms';
  readonly label = 'Virtual machines';
  private active = false;
  private absent = false;
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<void> | null = null;
  private contacted = false;
  private lastDefs = '';
  private live = new Map<string, Live>();
  private holds = new Map<string, number>();
  /** The machine a round is on now. */
  private copying: string | null = null;
  private nowDue = false;
  /** A last pass after this server stopped serving (its machines are off): it still sends. */
  private final = false;
  /** On the standby: one machine's requests in order (a round is not begun while the one before is applied). */
  private chains = new Map<string, Promise<unknown>>();
  /** On the standby: the round being received, per machine. */
  private open = new Map<string, { writers: Map<string, { writer: DiskWriter; stage: boolean; disk: TargetDisk }>; allocated: Map<string, Extent[]> }>();
  private recovered: Promise<void> | null = null;

  constructor(
    private readonly o: {
      source: VmDiskSource | null;
      target: VmDiskTarget | null;
      store: VmStore;
      send: (payload: object, timeoutMs?: number) => Promise<unknown>;
      log: (level: 'info' | 'warn' | 'error', msg: string) => void;
      /** How often running machines are copied (a few seconds). */
      intervalMs?: number;
      /** Reads a machine's own file (its UEFI settings, its TPM state) with a stamp of when it last changed. */
      readFile?: (path: string) => Promise<{ data: Buffer; stamp: string }>;
      /** When running machines are copied (the pair's setting): continuously unless it says otherwise. */
      schedule?: () => VmCopySchedule;
    },
  ) {}

  private get every(): number {
    return this.o.intervalMs ?? 5000;
  }

  private get schedule(): VmCopySchedule {
    return this.o.schedule?.() ?? VM_COPY_CONTINUOUS;
  }

  /** A switchover is under way: every running machine gets a round now, whatever the schedule (since then, ms). */
  private catchUpFrom: number | null = null;

  // ------------------------------------------------------------------------------------------- the active server

  setActive(on: boolean): void {
    if (on === this.active) return;
    this.active = on;
    this.absent = false;
    this.contacted = false;
    this.lastDefs = '';
    this.live.clear();
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (!on || !this.o.source) return;
    // A machine's own files go again once to a standby newly there (they are small).
    for (const r of Object.values(this.sent())) delete r.files;
    this.timer = setInterval(() => void this.tick(), this.every);
    this.timer.unref?.();
    void this.tick();
  }

  /** Stops copying (the server is stopping). */
  stop(): void {
    this.setActive(false);
  }

  /**
   * Runs an operation on a machine's disks with no copy round on it (FBRX's own snapshots and backups), and drops
   * FBRX's checkpoints first when it says so (going back to a snapshot cannot be done with them): the next round
   * then compares the whole disk.
   */
  async hold<T>(vmId: string, fn: () => Promise<T>, o: { dropCheckpoints?: boolean } = {}): Promise<T> {
    this.holds.set(vmId, (this.holds.get(vmId) ?? 0) + 1);
    try {
      // A round on it now stops (it is sent again after).
      while (this.copying === vmId) await new Promise((r) => setTimeout(r, 50));
      if (o.dropCheckpoints && this.o.source) {
        const vm = (await this.o.source.list().catch(() => [])).find((v) => v.id === vmId);
        if (vm) {
          const mine = await this.o.source.checkpoints(vm).catch(() => []);
          if (mine.length) await this.o.source.dropCheckpoints(vm, mine);
          this.sentOf(vmId).delivered = null;
          this.saveSent();
        }
      }
      return await fn();
    } finally {
      const n = (this.holds.get(vmId) ?? 1) - 1;
      if (n > 0) this.holds.set(vmId, n);
      else this.holds.delete(vmId);
      this.nowDue = true;
    }
  }

  private sent(): Record<string, Sent> {
    return (this.sentCache ??= this.o.store.get<Record<string, Sent>>(ACTIVE_KEY) ?? {});
  }
  private sentCache: Record<string, Sent> | null = null;

  private sentOf(id: string): Sent {
    const all = this.sent();
    return (all[id] ??= { delivered: null, offline: null });
  }

  private saveSent() {
    this.o.store.put(ACTIVE_KEY, this.sent());
  }

  private async request(payload: VmOp, timeoutMs = 60_000): Promise<Record<string, unknown>> {
    const r = (await this.o.send(payload, timeoutMs)) as Record<string, unknown> | null;
    if (r && r.absent === true) throw new Absent();
    this.contacted = true;
    return r ?? {};
  }

  /** One pass over every machine. */
  private tick(): Promise<void> {
    if (!this.active || !this.o.source) return Promise.resolve();
    if (this.running) {
      this.nowDue = true;
      return this.running;
    }
    this.running = this.pass().finally(() => {
      this.running = null;
      // A pass that took longer than the interval: the next one at once (unless one began meanwhile).
      if (this.nowDue && this.active)
        setImmediate(() => {
          if (this.nowDue && !this.running) void this.tick();
        });
    });
    return this.running;
  }

  private async pass(): Promise<void> {
    const src = this.o.source!;
    this.nowDue = false;
    let vms: SourceVm[];
    try {
      vms = await src.list();
    } catch (e) {
      this.o.log('warn', `High availability: could not list the virtual machines (${(e as Error).message})`);
      return;
    }
    try {
      // The definitions first (and which machines there are: the standby drops copies of those deleted here).
      const defs = JSON.stringify(vms.map((v) => ({ id: v.id, name: v.name, xml: v.xml, autostart: v.autostart, running: v.running, disks: v.disks.map((d) => ({ target: d.target, rel: d.rel, size: d.size })) })));
      if (defs !== this.lastDefs) {
        await this.request({ kind: 'vms', vms: JSON.parse(defs) });
        this.lastDefs = defs;
      }
      this.absent = false;
    } catch (e) {
      if (e instanceof Absent) {
        this.absent = true;
        this.lastDefs = '';
        return;
      }
      for (const v of vms) this.liveOf(v).error = `The standby did not answer (${(e as Error).message})`;
      return;
    }
    const ids = new Set(vms.map((v) => v.id));
    for (const id of [...this.live.keys()]) if (!ids.has(id)) this.live.delete(id);
    const sent = this.sent();
    for (const id of Object.keys(sent)) if (!ids.has(id)) delete sent[id];
    const schedule = this.schedule;
    const catchUp = this.catchUpFrom;
    for (const vm of vms) {
      if (!this.active && !this.final) return;
      if (this.holds.has(vm.id)) continue;
      // On a schedule a running machine waits for its next round (unless a switchover or the last pass needs it now).
      const rec = this.sentOf(vm.id);
      const live = this.liveOf(vm);
      const due = nextCopyAt(schedule, rec.at ?? null);
      live.dueAt = vm.running ? due : null;
      if (vm.running && due !== null && Date.now() < due && catchUp === null && !this.final) {
        // Its own files (UEFI settings, TPM) wait for the round too, so they match its disks.
        if (rec.delivered && rec.at) live.copiedAt ??= rec.at;
        continue;
      }
      this.copying = vm.id;
      try {
        await this.syncVm(vm);
        live.dueAt = vm.running ? nextCopyAt(schedule, rec.at ?? null) : null;
        await this.syncFiles(vm);
        this.liveOf(vm).error = null;
      } catch (e) {
        if (e instanceof Absent) {
          this.absent = true;
          return;
        }
        if (e instanceof Interrupted) continue;
        const l = this.liveOf(vm);
        l.error = (e as Error).message;
        l.full = false;
        this.o.log('warn', `High availability: ${vm.name} was not copied this time (${(e as Error).message})`);
      } finally {
        this.copying = null;
      }
    }
    if (catchUp !== null && this.caughtUpSince(catchUp)) this.catchUpFrom = null;
  }

  /** Every running machine copied in a round that began at `from` or later (stopped ones as they were left). */
  private caughtUpSince(from: number): boolean {
    return [...this.live.values()].every((l) => !l.error && !l.full && l.copiedAt !== null && (!l.running || l.copiedAt >= from));
  }

  private check(vm: SourceVm) {
    if ((!this.active && !this.final) || this.holds.has(vm.id)) throw new Interrupted();
  }

  private liveOf(vm: SourceVm): Live {
    let l = this.live.get(vm.id);
    if (!l) {
      l = { name: vm.name, running: vm.running, copiedAt: null, waitingSince: Date.now(), dueAt: null, full: false, error: null };
      this.live.set(vm.id, l);
    }
    l.name = vm.name;
    l.running = vm.running;
    return l;
  }

  private async syncVm(vm: SourceVm): Promise<void> {
    const src = this.o.source!;
    const live = this.liveOf(vm);
    const rec = this.sentOf(vm.id);
    const disks = vm.disks.filter((d) => d.format === 'qcow2' || !vm.running);
    if (vm.disks.some((d) => d.format !== 'qcow2') && vm.running) throw new Error(`only qcow2 disks can be copied while running (${vm.disks.filter((d) => d.format !== 'qcow2').map((d) => d.target).join(', ')} is not)`);
    const st = (await this.request({ kind: 'state', id: vm.id })) as { round: string | null; disks: Record<string, { size: number; complete: boolean } | null> };
    const theirs = (d: SourceDisk) => st.disks?.[d.target] ?? null;
    // A disk grown since is grown on the standby too (the area added holds nothing yet).
    const allThere = disks.every((d) => theirs(d)?.complete);
    const mine = await src.checkpoints(vm).catch(() => [] as string[]);
    // What the standby has is a checkpoint here: only what changed since it goes.
    const since = allThere && st.round && mine.includes(st.round) ? st.round : null;
    if (rec.delivered !== since) {
      rec.delivered = since;
      this.saveSent();
    }

    if (!vm.running) {
      const stamp = await src.stamp(vm);
      if (rec.offline === stamp && allThere) {
        live.copiedAt ??= Date.now();
        live.waitingSince = null;
        live.full = false;
        return;
      }
      const at = new Date().toISOString();
      const attempt = async (changes: boolean) => {
        live.full = !changes;
        const read = await src.offline(vm, changes && since ? mine.slice(mine.indexOf(since)) : null);
        try {
          await this.copyRound(vm, disks, read, changes ? 'changes' : null, theirs);
          // Its checkpoint stays what it was: when it starts again, what changed since is sent (this too, again).
          await this.request({ kind: 'commit', id: vm.id, round: changes ? since : null, at }, 15 * 60_000);
        } catch (e) {
          await this.request({ kind: 'abort', id: vm.id }).catch(() => undefined);
          throw e;
        } finally {
          await read.end().catch(() => undefined);
        }
      };
      try {
        await attempt(!!since);
      } catch (e) {
        if (!since || e instanceof Absent || e instanceof Interrupted) throw e;
        // The checkpoints' bitmaps cannot be read (left from a crash, or the tools cannot): the whole disk compared.
        this.o.log('warn', `High availability: what changed on ${vm.name} since its checkpoint could not be read (${(e as Error).message}); comparing its disks whole`);
        await attempt(false);
      }
      rec.offline = stamp;
      rec.at = Date.parse(at);
      this.saveSent();
      live.copiedAt = Date.parse(at);
      live.waitingSince = null;
      live.full = false;
      return;
    }

    rec.offline = null;
    const next = `${VM_CHECKPOINT}${Math.max(Date.now(), ...mine.map((m) => Number(m.slice(VM_CHECKPOINT.length)) + 1).filter(Number.isFinite))}`;
    live.full = !since;
    let read: DiskRead;
    try {
      read = await src.backup(vm, since, next);
    } catch (e) {
      if (!since) throw e;
      // The checkpoint cannot be gone on from (its bitmap is not whole after a crash): drop them, compare it all.
      await src.dropCheckpoints(vm, await src.checkpoints(vm).catch(() => mine)).catch(() => undefined);
      rec.delivered = null;
      this.saveSent();
      throw new Error(`its changes could not be read (${(e as Error).message}); the whole disk is compared next time`);
    }
    const at = new Date().toISOString();
    try {
      await this.copyRound(vm, disks, read, since ? 'changes' : null, theirs);
      await this.request({ kind: 'commit', id: vm.id, round: next, at }, 15 * 60_000);
    } catch (e) {
      await this.request({ kind: 'abort', id: vm.id }).catch(() => undefined);
      throw e;
    } finally {
      await read.end().catch(() => undefined);
    }
    rec.delivered = next;
    rec.at = Date.parse(at);
    this.saveSent();
    live.copiedAt = Date.parse(at);
    live.waitingSince = null;
    live.full = false;
    // The ones before are not needed any more: the next round goes on from this one.
    const older = (await src.checkpoints(vm).catch(() => [] as string[])).filter((c) => c !== next);
    if (older.length) await src.dropCheckpoints(vm, older).catch((e) => this.o.log('warn', `High availability: ${vm.name}'s older checkpoints were not removed (${(e as Error).message})`));
  }

  /** Its UEFI settings and TPM state, when they changed since they last went. */
  private async syncFiles(vm: SourceVm) {
    if (!vm.files?.length || !this.o.readFile) return;
    const rec = this.sentOf(vm.id);
    const sent = (rec.files ??= {});
    for (const f of vm.files) {
      const got = await this.o.readFile(f.path).catch(() => null);
      if (!got || got.data.length > VM_FILE_MAX || sent[f.which] === got.stamp) continue;
      await this.request({ kind: 'file', id: vm.id, which: f.which, data: got.data.toString('base64') });
      sent[f.which] = got.stamp;
      this.saveSent();
    }
  }

  /** Sends one round: what changed (staged), or each disk whole (compared where the standby has a copy). */
  private async copyRound(vm: SourceVm, disks: SourceDisk[], read: DiskRead, mode: 'changes' | null, theirs: (d: SourceDisk) => { size: number; complete: boolean } | null) {
    const plan = disks.map((d) => {
      const t = theirs(d);
      // A copy that was whole stays usable until this round is: it goes into a stage. A new or partial one is written
      // straight into (it is not usable until a round completes anyway).
      const how: 'changes' | 'compare' | 'fresh' = mode === 'changes' ? 'changes' : t ? 'compare' : 'fresh';
      return { d, how, stage: !!t?.complete };
    });
    await this.request({ kind: 'begin', id: vm.id, disks: plan.map((p) => ({ target: p.d.target, rel: p.d.rel, size: p.d.size, stage: p.stage })) });
    for (const p of plan) {
      const extents = await read.extents(p.d.target);
      if (p.how === 'compare') await this.compareDisk(vm, p.d, read, extents);
      else await this.sendAreas(vm, p.d, read, extents);
    }
  }

  /** Reads the areas and sends them in parts, a few at once; all-zero parts go as zeroes. */
  private async sendAreas(vm: SourceVm, d: SourceDisk, read: DiskRead, areas: Extent[]) {
    const parts: Extent[] = [];
    for (const a of areas) for (let at = a.start; at < a.start + a.length; at += VM_CHUNK) parts.push({ start: at, length: Math.min(VM_CHUNK, a.start + a.length - at) });
    await this.inWindow(parts, async (p) => {
      this.check(vm);
      const data = await read.read(d.target, p.start, p.length);
      if (isZero(data)) await this.request({ kind: 'z', id: vm.id, target: d.target, ranges: [[p.start, p.length]] });
      else await this.request({ kind: 'w', id: vm.id, target: d.target, offset: p.start, data: data.toString('base64') });
    });
  }

  /** The whole disk compared: blocks that hold data by their hashes, the rest cleared where the copy has data. */
  private async compareDisk(vm: SourceVm, d: SourceDisk, read: DiskRead, data: Extent[]) {
    const blocks = new Set<number>();
    for (const e of data) for (let b = Math.floor(e.start / VM_BLOCK); b * VM_BLOCK < e.start + e.length; b++) blocks.add(b);
    const list = [...blocks].sort((a, b) => a - b);
    // Runs of neighbouring blocks go in one batch.
    for (let i = 0; i < list.length; ) {
      this.check(vm);
      const first = list[i]!;
      let n = 1;
      while (i + n < list.length && n < HASH_BATCH && list[i + n] === first + n) n++;
      const offset = first * VM_BLOCK;
      const length = Math.min(n * VM_BLOCK, d.size - offset);
      const buf = await read.read(d.target, offset, length);
      const sums: string[] = [];
      for (let k = 0; k < n; k++) sums.push(sha(buf.subarray(k * VM_BLOCK, (k + 1) * VM_BLOCK)));
      const r = (await this.request({ kind: 'hashes', id: vm.id, target: d.target, offset, length, block: VM_BLOCK, sums })) as { differ?: number[] };
      const differ = new Set(r.differ ?? []);
      const send: Extent[] = [];
      for (const k of differ) if (k >= 0 && k < n) send.push({ start: offset + k * VM_BLOCK, length: Math.min(VM_BLOCK, d.size - offset - k * VM_BLOCK) });
      await this.inWindow(send, async (p) => {
        const part = buf.subarray(p.start - offset, p.start - offset + p.length);
        if (isZero(part)) await this.request({ kind: 'z', id: vm.id, target: d.target, ranges: [[p.start, p.length]] });
        else await this.request({ kind: 'w', id: vm.id, target: d.target, offset: p.start, data: part.toString('base64') });
      });
      i += n;
    }
    // Where this disk holds nothing, the copy must not either.
    const empty = holes(
      list.map((b) => ({ start: b * VM_BLOCK, length: VM_BLOCK })),
      d.size,
    );
    for (let i = 0; i < empty.length; i += 50_000) await this.request({ kind: 'holes', id: vm.id, target: d.target, ranges: empty.slice(i, i + 50_000).map((e) => [e.start, e.length] as [number, number]) }, 300_000);
  }

  private async inWindow<T>(items: T[], fn: (x: T) => Promise<void>) {
    let next = 0;
    let failed: Error | null = null;
    const worker = async () => {
      while (!failed && next < items.length) {
        const x = items[next++]!;
        try {
          await fn(x);
        } catch (e) {
          failed ??= e as Error;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(WINDOW, items.length) }, worker));
    if (failed) throw failed;
  }

  view(): HaCopyView {
    const base = { name: this.name, label: this.label };
    if (!this.active) {
      // As of the oldest running machine's copy (a stopped machine's copy is as it was left).
      const copies = Object.values(this.copies());
      const times = (list: VmCopy[]) => list.map((c) => (c.currentAt ? Date.parse(c.currentAt) : NaN)).filter(Number.isFinite);
      const running = times(copies.filter((c) => c.running));
      const at = running.length ? Math.min(...running) : times(copies).length ? Math.max(...times(copies)) : null;
      return { ...base, state: 'caught-up', behind: 0, behindMs: null, currentAt: at === null ? null : new Date(at).toISOString() };
    }
    if (this.absent) return { ...base, state: 'absent', behind: 0, behindMs: null, currentAt: null };
    const now = Date.now();
    const late = [...this.live].filter(([, l]) => !this.current(l, now));
    const state: HaCopyView['state'] = !this.contacted && this.live.size === 0 ? 'waiting' : late.some(([, l]) => l.full) ? 'full-copy' : late.length ? 'copying' : 'caught-up';
    // A machine FBRX itself is working on (a snapshot, a backup) is not "falling behind" meanwhile. On a schedule a
    // machine is behind from when its round was due, not from its last copy.
    const ages = late.filter(([id]) => !this.holds.has(id)).map(([, l]) => now - Math.min(now, (l.running && l.dueAt !== null ? l.dueAt : null) ?? l.copiedAt ?? l.waitingSince ?? now));
    const problems = [...this.live.values()].filter((l) => l.error).map((l) => `${l.name}: ${l.error}`);
    const s = this.schedule;
    const dues = [...this.live.values()].filter((l) => l.running && l.dueAt !== null).map((l) => l.dueAt!);
    const next = dues.length ? Math.max(now, Math.min(...dues)) : null;
    const note = s.mode === 'continuous' ? undefined : `Running machines are copied ${vmCopyScheduleText(s)}${next !== null ? `; the next round ${next <= now + 5000 ? 'is now' : clock(next, now)}` : ''}.`;
    return { ...base, state, behind: late.length, behindMs: ages.length ? Math.max(...ages) : null, currentAt: null, ...(problems.length ? { problems } : {}), ...(note ? { note } : {}) };
  }

  /**
   * A machine's copy is current: copied, and (running) within a few rounds, or on a schedule until its next round is
   * late by as much.
   */
  private current(l: Live, now: number): boolean {
    if (l.error || l.full || l.copiedAt === null) return false;
    const grace = Math.max(3 * this.every, 15_000);
    if (!l.running) return true;
    return l.dueAt === null ? now - l.copiedAt <= grace : now < l.dueAt + grace;
  }

  caughtUp(): boolean {
    if (!this.active || this.absent || !this.o.source) return true;
    const now = Date.now();
    if (!this.contacted || ![...this.live.values()].every((l) => this.current(l, now))) return false;
    // During a switchover's catch-up, a round since it began.
    return this.catchUpFrom === null || this.caughtUpSince(this.catchUpFrom);
  }

  /**
   * After this server stopped serving and its machines are off (a switchover): one more pass, so the other server has
   * each machine as it was left. False if a machine's copy did not go.
   */
  async finalPass(timeoutMs: number): Promise<boolean> {
    if (!this.o.source) return true;
    while (this.running) await this.running;
    this.final = true;
    this.live.clear();
    this.lastDefs = '';
    this.contacted = false;
    try {
      const done = this.pass();
      const timer = new Promise<'late'>((r) => setTimeout(() => r('late'), timeoutMs).unref?.());
      if ((await Promise.race([done.then(() => 'done' as const), timer])) === 'late') {
        this.final = false;
        await done.catch(() => undefined);
        return false;
      }
      return !this.absent && [...this.live.values()].every((l) => !l.error && l.copiedAt !== null);
    } finally {
      this.final = false;
      this.live.clear();
    }
  }

  /** A round on every machine now, until they are all current or the time is up. */
  async flush(timeoutMs: number): Promise<boolean> {
    if (!this.active || !this.o.source) return true;
    // On a schedule, a switchover sends every running machine now (it goes on after a refusal, for the next try).
    if (this.schedule.mode !== 'continuous') this.catchUpFrom ??= Date.now();
    for (const until = Date.now() + timeoutMs; Date.now() < until; ) {
      // A pass under way may have begun before the last changes: a new one after it.
      if (this.running) await this.running;
      await this.tick();
      if (this.caughtUp()) return true;
      await new Promise((r) => setTimeout(r, 100));
    }
    return this.caughtUp();
  }

  // ------------------------------------------------------------------------------------------- the standby

  copies(): Record<string, VmCopy> {
    return (this.copyCache ??= this.o.store.get<Record<string, VmCopy>>(STANDBY_KEY) ?? {});
  }
  private copyCache: Record<string, VmCopy> | null = null;

  private saveCopies() {
    this.o.store.put(STANDBY_KEY, this.copies());
  }

  /** After a restart: a round that was being applied is applied again; a stage left half-written is dropped. */
  recover(): Promise<void> {
    return (this.recovered ??= this.settle());
  }

  /**
   * Before this server starts the copies (a takeover): a round only half received is dropped, one being applied is
   * applied, so each copy is the machine as it was at the end of its last whole round.
   */
  async settle(): Promise<void> {
    for (const id of [...this.open.keys()]) await this.closeRound(id, false);
    await (async () => {
      const t = this.o.target;
      if (!t) return;
      for (const c of Object.values(this.copies())) {
        try {
          if (c.applying) await this.finishApplying(c);
          for (const d of c.disks) await t.discard({ vm: c.id, target: d.target, rel: d.rel });
        } catch (e) {
          this.o.log('error', `High availability: the copy of ${c.name} could not be put right after a restart (${(e as Error).message})`);
        }
      }
      this.saveCopies();
    })();
  }

  /** A round that was being applied is applied (again: its stage was whole). */
  private async finishApplying(c: VmCopy) {
    const a = c.applying;
    if (!a) return;
    for (const target of a.staged) {
      const d = c.disks.find((x) => x.target === target);
      if (d) await this.o.target!.apply({ vm: c.id, target, rel: d.rel });
    }
    c.round = a.round;
    c.currentAt = a.at;
    for (const d of c.disks) if (a.all.includes(d.target)) d.complete = true;
    c.applying = null;
    this.saveCopies();
  }

  private async closeRound(id: string, keep: boolean): Promise<{ staged: string[]; all: string[] }> {
    const r = this.open.get(id);
    this.open.delete(id);
    if (!r) return { staged: [], all: [] };
    const staged: string[] = [];
    for (const [target, w] of r.writers) {
      await w.writer.close().catch(() => undefined);
      if (w.stage) {
        if (keep) staged.push(target);
        else await this.o.target!.discard(w.disk).catch(() => undefined);
      }
    }
    return { staged, all: [...r.writers.keys()] };
  }

  async receive(raw: unknown): Promise<unknown> {
    const m = VmOpSchema.parse(raw);
    if (!this.o.target) return { absent: true };
    await this.recover();
    const key = m.kind === 'vms' ? '' : m.id;
    const before = this.chains.get(key) ?? Promise.resolve();
    const p = before.then(
      () => this.handle(m),
      () => this.handle(m),
    );
    const settled = p.catch(() => undefined);
    this.chains.set(key, settled);
    void settled.then(() => {
      if (this.chains.get(key) === settled) this.chains.delete(key);
    });
    return p;
  }

  private async handle(m: VmOp): Promise<unknown> {
    const t = this.o.target!;
    const copies = this.copies();
    const writer = (id: string, target: string) => {
      const w = this.open.get(id)?.writers.get(target);
      if (!w) throw new Error(`No round of ${copies[id]?.name ?? id} is open for ${target}`);
      return w;
    };
    switch (m.kind) {
      case 'vms': {
        const ids = new Set(m.vms.map((v) => v.id));
        for (const c of Object.values(copies)) {
          if (ids.has(c.id)) continue;
          // Deleted on the active server: so is its copy (and the machine here, from a time this server served it).
          await this.closeRound(c.id, false);
          for (const d of c.disks) await t.remove({ vm: c.id, target: d.target, rel: d.rel }).catch(() => undefined);
          await t.forget?.(c.id).catch(() => undefined);
          delete copies[c.id];
        }
        for (const v of m.vms) {
          const c = (copies[v.id] ??= { id: v.id, name: v.name, xml: v.xml, autostart: v.autostart, running: v.running, disks: [], round: null, currentAt: null, applying: null });
          Object.assign(c, { name: v.name, xml: v.xml, autostart: v.autostart, running: v.running });
          const targets = new Set(v.disks.map((d) => d.target));
          for (const d of c.disks.filter((x) => !targets.has(x.target))) await t.remove({ vm: c.id, target: d.target, rel: d.rel }).catch(() => undefined);
          c.disks = v.disks.map((d) => {
            const was = c.disks.find((x) => x.target === d.target && x.rel === d.rel);
            return { target: d.target, rel: d.rel, size: was?.size ?? d.size, complete: !!was?.complete };
          });
        }
        this.saveCopies();
        return { ok: true };
      }
      case 'state': {
        const c = copies[m.id];
        if (!c) return { round: null, disks: {} };
        await this.finishApplying(c);
        const disks: Record<string, { size: number; complete: boolean } | null> = {};
        for (const d of c.disks) {
          const size = await t.size({ vm: c.id, target: d.target, rel: d.rel });
          disks[d.target] = size === null ? null : { size, complete: d.complete };
        }
        return { round: c.round, disks };
      }
      case 'begin': {
        const c = copies[m.id];
        if (!c) throw new Error('Send the definitions first');
        await this.closeRound(m.id, false);
        await this.finishApplying(c);
        const r = { writers: new Map<string, { writer: DiskWriter; stage: boolean; disk: TargetDisk }>(), allocated: new Map<string, Extent[]>() };
        this.open.set(m.id, r);
        try {
          for (const d of m.disks) {
            const disk = { vm: m.id, target: d.target, rel: d.rel };
            const known = c.disks.find((x) => x.target === d.target);
            // Staged only onto a whole copy; otherwise straight in, and not whole until this round is.
            const stage = d.stage && !!known?.complete && (await t.size(disk)) !== null;
            if (known && !stage) known.complete = false;
            if (known) known.size = d.size;
            r.writers.set(d.target, { writer: await t.open(disk, d.size, stage), stage, disk });
          }
        } catch (e) {
          await this.closeRound(m.id, false);
          throw e;
        }
        this.saveCopies();
        return { ok: true };
      }
      case 'w': {
        await writer(m.id, m.target).writer.write(m.offset, Buffer.from(m.data, 'base64'));
        return { ok: true };
      }
      case 'z': {
        const w = writer(m.id, m.target).writer;
        for (const [start, length] of m.ranges) if (length) await w.zero(start, length);
        return { ok: true };
      }
      case 'holes': {
        const w = writer(m.id, m.target);
        const r = this.open.get(m.id)!;
        let has = r.allocated.get(m.target);
        if (!has) {
          has = await t.allocated(w.disk);
          r.allocated.set(m.target, has);
        }
        for (const e of overlap(
          m.ranges.map(([start, length]) => ({ start, length })),
          has,
        ))
          for (let at = e.start; at < e.start + e.length; at += VM_CHUNK) await w.writer.zero(at, Math.min(VM_CHUNK, e.start + e.length - at));
        return { ok: true };
      }
      case 'hashes': {
        const w = writer(m.id, m.target).writer;
        // A copy shorter than this (it is grown at the start of the round) reads as different.
        const buf = await w.read(m.offset, m.length).catch(() => Buffer.alloc(0));
        const differ: number[] = [];
        m.sums.forEach((s, k) => {
          if (sha(buf.subarray(k * m.block, (k + 1) * m.block)) !== s) differ.push(k);
        });
        return { differ };
      }
      case 'commit': {
        const c = copies[m.id];
        if (!c || !this.open.has(m.id)) throw new Error('No round is open to apply');
        const { staged, all } = await this.closeRound(m.id, true);
        // Noted first: if this server stops while applying, it applies the round again when it starts.
        c.applying = { round: m.round, at: m.at, staged, all };
        this.saveCopies();
        await this.finishApplying(c);
        return { ok: true };
      }
      case 'abort': {
        await this.closeRound(m.id, false);
        return { ok: true };
      }
      case 'file': {
        const c = copies[m.id];
        if (!c) throw new Error('Send the definitions first');
        if (!t.writeFile) return { ok: false };
        await t.writeFile(c, m.which, Buffer.from(m.data, 'base64'));
        return { ok: true };
      }
    }
  }
}

// ------------------------------------------------------------------------------------------- disks in memory

/** Areas of the size of `gran` that are not all zero. */
function dataAreas(b: Buffer, gran: number): Extent[] {
  const out: Extent[] = [];
  for (let at = 0; at < b.length; at += gran) {
    const n = Math.min(gran, b.length - at);
    if (isZero(b.subarray(at, at + n))) continue;
    const last = out[out.length - 1];
    if (last && last.start + last.length === at) last.length += n;
    else out.push({ start: at, length: n });
  }
  return out;
}

/**
 * Machines and copies in memory (the tests, and a server without a hypervisor): a disk is a buffer, a checkpoint a set
 * of the 64 KiB areas written since it.
 */
export class MemoryVmDisks implements VmDiskSource, VmDiskTarget {
  static readonly GRAN = 64 * 1024;
  readonly vms = new Map<string, SourceVm & { data: Map<string, Buffer>; cps: Array<{ name: string; dirty: Set<number> }> }>();
  readonly copies = new Map<string, Buffer>();
  readonly stages = new Map<string, Map<number, Buffer>>();
  /** Fail the next backup that goes on from a checkpoint (a bitmap left from a crash). */
  failSince = false;
  /** A stopped machine's changes cannot be read from its checkpoints' bitmaps. */
  failOfflineSince = false;

  addVm(v: { id: string; name: string; running: boolean; disks: Array<{ target: string; size: number }> }) {
    this.vms.set(v.id, { id: v.id, name: v.name, running: v.running, xml: `<domain><name>${v.name}</name><uuid>${v.id}</uuid></domain>`, autostart: true, disks: v.disks.map((d) => ({ target: d.target, size: d.size, path: `/images/${v.name}-${d.target}.qcow2`, format: 'qcow2', rel: `${v.name}-${d.target}.qcow2` })), data: new Map(v.disks.map((d) => [d.target, Buffer.alloc(d.size)])), cps: [] });
  }

  /** The guest writes: the newest checkpoint notes where. */
  write(id: string, target: string, offset: number, data: Buffer) {
    const vm = this.vms.get(id)!;
    data.copy(vm.data.get(target)!, offset);
    const cp = vm.cps[vm.cps.length - 1];
    if (cp) for (let g = Math.floor(offset / MemoryVmDisks.GRAN); g * MemoryVmDisks.GRAN < offset + data.length; g++) cp.dirty.add(g * 1000 + this.targetNo(vm, target));
  }

  private targetNo(vm: SourceVm, target: string) {
    return vm.disks.findIndex((d) => d.target === target);
  }

  async list() {
    return [...this.vms.values()].map((v) => ({ id: v.id, name: v.name, running: v.running, xml: v.xml, autostart: v.autostart, disks: v.disks.map((d) => ({ ...d })) }));
  }

  async checkpoints(vm: SourceVm) {
    return this.vms.get(vm.id)!.cps.map((c) => c.name);
  }

  private reader(vm: SourceVm, since: string[] | null): DiskRead {
    const v = this.vms.get(vm.id)!;
    // A moment in time: what the disks hold now.
    const frozen = new Map([...v.data].map(([t, b]) => [t, Buffer.from(b)]));
    const dirty = new Set<number>();
    if (since) for (const c of v.cps.filter((x) => since.includes(x.name))) for (const g of c.dirty) dirty.add(g);
    return {
      extents: async (target) => {
        const b = frozen.get(target)!;
        if (!since) return dataAreas(b, MemoryVmDisks.GRAN);
        const no = this.targetNo(vm, target);
        const out: Extent[] = [];
        for (const g of [...dirty].filter((x) => x % 1000 === no).map((x) => Math.floor(x / 1000)).sort((a, b) => a - b)) {
          const start = g * MemoryVmDisks.GRAN;
          const last = out[out.length - 1];
          const length = Math.min(MemoryVmDisks.GRAN, b.length - start);
          if (last && last.start + last.length === start) last.length += length;
          else out.push({ start, length });
        }
        return out;
      },
      read: async (target, offset, length) => Buffer.from(frozen.get(target)!.subarray(offset, offset + length)),
      end: async () => undefined,
    };
  }

  async backup(vm: SourceVm, since: string | null, next: string) {
    const v = this.vms.get(vm.id)!;
    if (since && this.failSince) {
      this.failSince = false;
      throw new Error('Bitmap is inconsistent');
    }
    if (since && !v.cps.some((c) => c.name === since)) throw new Error(`No checkpoint ${since}`);
    const from = since ? v.cps.slice(v.cps.findIndex((c) => c.name === since)).map((c) => c.name) : null;
    const r = this.reader(vm, from);
    v.cps.push({ name: next, dirty: new Set() });
    return r;
  }

  async offline(vm: SourceVm, since: string[] | null) {
    const r = this.reader(vm, since);
    if (since && this.failOfflineSince) return { ...r, extents: async () => Promise.reject(new Error('qemu-img map: exit 1')) };
    return r;
  }

  async dropCheckpoints(vm: SourceVm, names: string[]) {
    const v = this.vms.get(vm.id)!;
    v.cps = v.cps.filter((c) => !names.includes(c.name));
  }

  async stamp(vm: SourceVm) {
    const v = this.vms.get(vm.id)!;
    return [...v.data.values()].map((b) => sha(b)).join(',');
  }

  // The standby's copies.

  private key(d: TargetDisk) {
    return d.rel ?? `${d.vm}-${d.target}`;
  }

  async size(d: TargetDisk) {
    return this.copies.get(this.key(d))?.length ?? null;
  }

  async allocated(d: TargetDisk) {
    const b = this.copies.get(this.key(d));
    return b ? dataAreas(b, MemoryVmDisks.GRAN) : [];
  }

  async open(d: TargetDisk, size: number, stage: boolean): Promise<DiskWriter> {
    const k = this.key(d);
    let base = this.copies.get(k);
    if (!base || base.length !== size) {
      const grown = Buffer.alloc(size);
      base?.copy(grown, 0, 0, Math.min(size, base.length));
      base = grown;
      this.copies.set(k, base);
    }
    const st = stage ? new Map<number, Buffer>() : null;
    if (st) this.stages.set(k, st);
    const b = base;
    const put = (offset: number, data: Buffer) => {
      if (offset + data.length > size) throw new Error('Past the end of the disk');
      if (st) st.set(offset, Buffer.from(data));
      else data.copy(b, offset);
    };
    return {
      write: async (offset, data) => put(offset, data),
      zero: async (offset, length) => put(offset, Buffer.alloc(length)),
      read: async (offset, length) => {
        if (offset + length > size) throw new Error('Past the end of the disk');
        const out = Buffer.from(b.subarray(offset, offset + length));
        if (st) for (const [o, data] of [...st].sort((x, y) => x[0] - y[0])) {
          const s = Math.max(o, offset);
          const e = Math.min(o + data.length, offset + length);
          if (s < e) data.copy(out, s - offset, s - o, e - o);
        }
        return out;
      },
      close: async () => undefined,
    };
  }

  async apply(d: TargetDisk) {
    const k = this.key(d);
    const st = this.stages.get(k);
    const b = this.copies.get(k);
    if (!st || !b) return;
    for (const [o, data] of [...st].sort((x, y) => x[0] - y[0])) data.copy(b, o);
    this.stages.delete(k);
  }

  async discard(d: TargetDisk) {
    this.stages.delete(this.key(d));
  }

  async remove(d: TargetDisk) {
    this.copies.delete(this.key(d));
    this.stages.delete(this.key(d));
  }
}

/**
 * The hypervisor with FBRX's own operations on a machine's disks holding its copy for their moment: going back to a
 * snapshot (and a UEFI machine's snapshots, taken while off) drops FBRX's checkpoints first, which QEMU cannot keep
 * through them; the next round compares the disk whole.
 */
export function withCopyHolds<H extends { getVm(id: string): Promise<{ id: string; firmware?: string }> }>(hv: H, mirror: () => VmMirror | null): H {
  const holding =
    (name: string, drop: (vm: { firmware?: string }) => boolean) =>
    async (id: string, ...rest: unknown[]) => {
      const fn = (hv as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>)[name]!.bind(hv);
      const m = mirror();
      if (!m) return fn(id, ...rest);
      const vm = await hv.getVm(id);
      return m.hold(vm.id, () => fn(id, ...rest), { dropCheckpoints: drop(vm) });
    };
  const uefi = (vm: { firmware?: string }) => vm.firmware === 'uefi';
  const wrapped: Record<string, unknown> = {
    revertSnapshot: holding('revertSnapshot', () => true),
    createSnapshot: holding('createSnapshot', uefi),
    deleteSnapshot: holding('deleteSnapshot', uefi),
    updateVm: holding('updateVm', () => false),
    deleteVm: holding('deleteVm', () => false),
  };
  return new Proxy(hv, {
    get(t, p, r) {
      if (typeof p === 'string' && p in wrapped && typeof (t as Record<string, unknown>)[p] === 'function') return wrapped[p];
      const v = Reflect.get(t, p, r);
      return typeof v === 'function' ? v.bind(t) : v;
    },
  });
}
