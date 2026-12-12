import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ServerNodeImageView } from '@fbrx/shared';
import { download, readServerRelease, sha256File, type ServerRelease } from './server-update';

/**
 * The FBRX Server Node image (2.8.0): FBRX Server with the node role, released beside the server bundle (the same build
 * also comes as an ISO, for a machine of its own). Every AI Node on this server starts from it: each node's system disk
 * is a layer over it, and the agent's data has a disk of its own. Downloaded the first time a node starts, then looked
 * for every 6 hours: the newest release's, even ahead of this server (Sam, 2026-12-10). Each is checked against its
 * published SHA-256 before any node uses it. The one before is kept too, for a node that goes back to it; an older one
 * goes once no node's disk is a layer over it.
 */

/** The image's address: as the release list names it, or beside the server bundle. */
export function serverNodeImageUrl(r: ServerRelease): string {
  if (r.serverNode) return r.serverNode;
  const i = r.bundle.lastIndexOf('/');
  return `${r.bundle.slice(0, i + 1)}fbrx-server-node-${r.version}-amd64.qcow2`;
}

/** An image this server keeps: its file (in dir), its version and its checksum. */
interface KeptImage {
  file: string;
  version: string;
  sha256: string;
}

export class ServerNodeImage {
  private state: ServerNodeImageView = { state: 'missing', version: null, progress: null, message: null };
  private getting: Promise<string> | null = null;

  constructor(
    private readonly o: {
      /** Where node images are kept (the hypervisor reads them as the nodes' disks' base). */
      dir: string;
      release?: () => Promise<ServerRelease>;
      fetchImpl?: typeof fetch;
      /** An image already on this server (FBRX_V_SERVER_NODE_IMAGE: development, or a server without the internet). */
      local?: string | null;
    },
  ) {
    const ready = this.ready();
    if (ready) this.state = { state: 'ready', version: ready.version, progress: null, message: null };
  }

  /** The newest image, the one before it, and older ones a node is still made from (or held to). */
  private kept(): { current: KeptImage; previous: KeptImage | null; older: KeptImage[] } | null {
    try {
      const k = JSON.parse(readFileSync(join(this.o.dir, 'ready.json'), 'utf8')) as KeptImage & { previous?: KeptImage | null; older?: KeptImage[] };
      const current = { file: k.file, version: k.version, sha256: k.sha256 };
      if (!existsSync(join(this.o.dir, current.file))) return null;
      const there = (i: KeptImage | null | undefined): i is KeptImage => !!i && existsSync(join(this.o.dir, i.file));
      return { current, previous: there(k.previous) ? k.previous : null, older: (k.older ?? []).filter(there) };
    } catch {
      return null;
    }
  }

  private write(k: { current: KeptImage; previous: KeptImage | null; older: KeptImage[] }) {
    writeFileSync(join(this.o.dir, 'ready.json.part'), JSON.stringify({ ...k.current, previous: k.previous, older: k.older }));
    renameSync(join(this.o.dir, 'ready.json.part'), join(this.o.dir, 'ready.json'));
  }

  /** The image ready to use (downloaded and checked), if there is one. */
  private ready(): { path: string; version: string | null } | null {
    if (this.o.local) return existsSync(this.o.local) ? { path: this.o.local, version: null } : null;
    const k = this.kept();
    return k ? { path: join(this.o.dir, k.current.file), version: k.current.version } : null;
  }

  status(): ServerNodeImageView {
    return { ...this.state };
  }

  path(): string | null {
    return this.ready()?.path ?? null;
  }

  /** The newest image's version (null: none yet, or one set by hand). */
  version(): string | null {
    return this.ready()?.version ?? null;
  }

  /** The image before the newest, kept for a node that goes back to it. */
  previous(): { path: string; version: string } | null {
    if (this.o.local) return null;
    const p = this.kept()?.previous;
    return p ? { path: join(this.o.dir, p.file), version: p.version } : null;
  }

  /** The image of this version, when it is kept. */
  pathFor(version: string): string | null {
    const k = this.kept();
    if (!k) return null;
    for (const i of [k.current, k.previous, ...k.older]) if (i && i.version === version) return join(this.o.dir, i.file);
    return null;
  }

  /** The image's path, downloading and checking it first if this server has none yet (once at a time). */
  ensure(): Promise<string> {
    const ready = this.ready();
    if (ready) return Promise.resolve(ready.path);
    if (this.o.local) return Promise.reject(new Error(`The FBRX Server Node image set for this server is not there (${this.o.local})`));
    this.getting ??= this.get().finally(() => (this.getting = null));
    return this.getting;
  }

  /**
   * Looks for a newer release's image, and gets it when there is one (the one it had is kept as the one before).
   * Resolves with the newest version kept. An image set by hand is never replaced.
   */
  async check(): Promise<string | null> {
    if (this.o.local) return null;
    if (this.getting) await this.getting.catch(() => undefined);
    const k = this.kept();
    const release = await (this.o.release ?? (() => readServerRelease(undefined, this.o.fetchImpl ?? fetch)))();
    if (k && k.current.version === release.version) return k.current.version;
    this.getting ??= this.get(release).finally(() => (this.getting = null));
    await this.getting;
    return this.version();
  }

  /**
   * Removes the images that are neither the newest nor the one before, once no node is made from them or held to them
   * (`inUse`, by path).
   */
  prune(inUse: (path: string) => boolean): void {
    const k = this.kept();
    if (!k || !existsSync(this.o.dir)) return;
    const older = k.older.filter((i) => inUse(join(this.o.dir, i.file)));
    const keep = new Set([k.current.file, k.previous?.file, ...older.map((i) => i.file)].filter(Boolean));
    for (const f of readdirSync(this.o.dir)) if (f.endsWith('.qcow2') && !keep.has(f) && !inUse(join(this.o.dir, f))) rmSync(join(this.o.dir, f), { force: true });
    if (older.length !== k.older.length) this.write({ ...k, older });
  }

  private async get(given?: ServerRelease): Promise<string> {
    const fetchImpl = this.o.fetchImpl ?? fetch;
    const had = this.kept();
    this.state = { state: 'downloading', version: null, progress: 0, message: null };
    try {
      const release = given ?? (await (this.o.release ?? (() => readServerRelease(undefined, fetchImpl)))());
      const url = serverNodeImageUrl(release);
      const file = url.slice(url.lastIndexOf('/') + 1);
      if (!/^[A-Za-z0-9._-]+\.qcow2$/.test(file)) throw new Error('The release list names an FBRX Server Node image that is not a .qcow2 file');
      this.state = { state: 'downloading', version: release.version, progress: 0, message: null };
      const sums = await fetchImpl(`${url}.sha256`, { signal: AbortSignal.timeout(60_000) });
      if (!sums.ok) throw new Error(`FBRX Server ${release.version} has no FBRX Server Node image yet (HTTP ${sums.status} for its checksum)`);
      const want = /^[a-f0-9]{64}/i.exec((await sums.text()).trim())?.[0]?.toLowerCase();
      if (!want) throw new Error('The FBRX Server Node image’s checksum file is not a SHA-256');
      mkdirSync(this.o.dir, { recursive: true });
      const to = join(this.o.dir, file);
      const part = `${to}.part`;
      await download(url, part, fetchImpl, (got, total) => (this.state = { ...this.state, progress: total ? Math.min(1, got / total) : null }));
      const got = await sha256File(part);
      if (got !== want) {
        rmSync(part, { force: true });
        throw new Error('The FBRX Server Node image did not match its checksum: it was not kept');
      }
      renameSync(part, to);
      const current = { file, version: release.version, sha256: got };
      const moved = had && had.current.file !== file;
      // The one it had becomes the one before; the one before that stays among the older ones until pruned.
      const older = [...(moved && had.previous ? [had.previous] : []), ...(had?.older ?? [])].filter((i, n, all) => i.file !== file && all.findIndex((x) => x.file === i.file) === n);
      this.write({ current, previous: moved ? had.current : (had?.previous ?? null), older });
      this.state = { state: 'ready', version: release.version, progress: null, message: null };
      return to;
    } catch (e) {
      // A newer image that could not be got leaves the one there was in use.
      const still = this.ready();
      this.state = still ? { state: 'ready', version: still.version, progress: null, message: (e as Error).message } : { state: 'failed', version: this.state.version, progress: null, message: (e as Error).message };
      throw e;
    }
  }
}
