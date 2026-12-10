import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ServerNodeImageView } from '@fbrx/shared';
import { download, readServerRelease, sha256File, type ServerRelease } from './server-update';

/**
 * The FBRX Server Node image (2.8.0): FBRX Server with the node role, released beside the server bundle (the same build
 * also comes as an ISO, for a machine of its own). Every AI Node on this server starts from it: each node's system disk
 * is a layer over it, and the agent's data has a disk of its own. Downloaded once, the first time a node starts, and
 * checked against its published SHA-256 before any node uses it. Nodes made later start from a newer image; the ones
 * already made update themselves.
 */

/** The image's address: as the release list names it, or beside the server bundle. */
export function serverNodeImageUrl(r: ServerRelease): string {
  if (r.serverNode) return r.serverNode;
  const i = r.bundle.lastIndexOf('/');
  return `${r.bundle.slice(0, i + 1)}fbrx-server-node-${r.version}-amd64.qcow2`;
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

  /** The image ready to use (downloaded and checked), if there is one. */
  private ready(): { path: string; version: string | null } | null {
    if (this.o.local) return existsSync(this.o.local) ? { path: this.o.local, version: null } : null;
    try {
      const k = JSON.parse(readFileSync(join(this.o.dir, 'ready.json'), 'utf8')) as { file: string; version: string };
      const path = join(this.o.dir, k.file);
      return existsSync(path) ? { path, version: k.version } : null;
    } catch {
      return null;
    }
  }

  status(): ServerNodeImageView {
    return { ...this.state };
  }

  path(): string | null {
    return this.ready()?.path ?? null;
  }

  /** The image's path, downloading and checking it first if this server has none yet (once at a time). */
  ensure(): Promise<string> {
    const ready = this.ready();
    if (ready) return Promise.resolve(ready.path);
    if (this.o.local) return Promise.reject(new Error(`The FBRX Server Node image set for this server is not there (${this.o.local})`));
    this.getting ??= this.get().finally(() => (this.getting = null));
    return this.getting;
  }

  private async get(): Promise<string> {
    const fetchImpl = this.o.fetchImpl ?? fetch;
    this.state = { state: 'downloading', version: null, progress: 0, message: null };
    try {
      const release = await (this.o.release ?? (() => readServerRelease(undefined, fetchImpl)))();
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
      await download(url, to, fetchImpl, (got, total) => (this.state = { ...this.state, progress: total ? Math.min(1, got / total) : null }));
      const got = await sha256File(to);
      if (got !== want) {
        rmSync(to, { force: true });
        throw new Error('The FBRX Server Node image did not match its checksum: it was not kept');
      }
      writeFileSync(join(this.o.dir, 'ready.json'), JSON.stringify({ file, version: release.version, sha256: got }));
      this.state = { state: 'ready', version: release.version, progress: null, message: null };
      return to;
    } catch (e) {
      this.state = { state: 'failed', version: this.state.version, progress: null, message: (e as Error).message };
      throw e;
    }
  }
}
