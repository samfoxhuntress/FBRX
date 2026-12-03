import { existsSync, mkdirSync, statSync } from 'node:fs';
import { basename, join, posix } from 'node:path';
import type { SFTPWrapper, Stats } from 'ssh2';
import type { RemoteEntry, RemoteListing } from '@fbrx/shared';
import { CoreError } from '../errors';

/**
 * FBRX View's Files for an SSH console (2.7.1): the other computer's folders over SFTP, on the console's own connection
 * (its login, and its host key as checked when it connected). Look around, save a file here (Downloads → FBRX View),
 * send one there, make a folder, remove a file or an empty folder. Never a whole folder at once: nothing is removed by
 * accident. Every transfer and change is in the audit log.
 */
export class ConsoleFiles {
  constructor(
    private readonly d: {
      sftp: (id: string) => Promise<SFTPWrapper>;
      /** Where a saved file goes (Downloads → FBRX View). */
      saveDir: () => string;
      /** Files on in FBRX View (an organization can turn them off). */
      allowed: () => boolean;
      target: (id: string) => string;
      audit: (action: string, target: string, details: Record<string, unknown>) => void;
      progress: (p: { id: string; name: string; done: number; total: number; direction: 'download' | 'upload' }) => void;
    },
  ) {}

  private async sftp(id: string): Promise<SFTPWrapper> {
    if (!this.d.allowed()) throw new CoreError('FORBIDDEN', 'Your organization turned files off for FBRX View');
    return this.d.sftp(id);
  }

  /** A folder over there: its full path, its parent, and what is in it (folders first). */
  async list(id: string, path?: string): Promise<RemoteListing> {
    const s = await this.sftp(id);
    const at = await call<string>((cb) => s.realpath(remotePath(path || '.'), cb));
    const items = await call<Array<{ filename: string; attrs: Stats }>>((cb) => s.readdir(at, cb)).catch((e: Error) => {
      throw new CoreError('UNAVAILABLE', `Could not open ${at}: ${e.message}`);
    });
    const entries: RemoteEntry[] = items
      .filter((i) => i.filename !== '.' && i.filename !== '..')
      .map((i): RemoteEntry => ({
        name: i.filename,
        kind: i.attrs.isDirectory() ? 'folder' : i.attrs.isFile() ? 'file' : i.attrs.isSymbolicLink() ? 'link' : 'other',
        size: i.attrs.isFile() ? i.attrs.size : 0,
        modified: i.attrs.mtime ? new Date(i.attrs.mtime * 1000).toISOString() : null,
      }))
      .sort((a, b) => (a.kind === 'folder') !== (b.kind === 'folder') ? (a.kind === 'folder' ? -1 : 1) : a.name.localeCompare(b.name));
    return { path: at, parent: at === '/' ? null : posix.dirname(at), entries };
  }

  /** A file over there, saved here: Downloads → FBRX View, under a name not taken yet. */
  async download(id: string, path: string): Promise<{ saved: string }> {
    const s = await this.sftp(id);
    const from = remotePath(path);
    const st = await call<Stats>((cb) => s.stat(from, cb));
    if (!st.isFile()) throw new CoreError('INVALID_ARGUMENT', 'Only files are saved here (open a folder to see its files)');
    const dir = this.d.saveDir();
    mkdirSync(dir, { recursive: true });
    const to = freeName(dir, safeName(posix.basename(from)));
    const name = basename(to);
    await call<void>((cb) => s.fastGet(from, to, { step: (done, _chunk, total) => this.d.progress({ id, name, done, total, direction: 'download' }) }, cb));
    this.d.audit('files.saved', this.d.target(id), { from, name, bytes: st.size });
    return { saved: to };
  }

  /** A file from here (one the person picked), sent into a folder over there. */
  async upload(id: string, localPath: string, dir: string): Promise<{ path: string }> {
    const s = await this.sftp(id);
    if (!existsSync(localPath) || !statSync(localPath).isFile()) throw new CoreError('INVALID_ARGUMENT', 'Pick a file to send');
    const name = basename(localPath);
    const to = posix.join(remotePath(dir), name);
    const exists = await call<Stats>((cb) => s.stat(to, cb)).then(
      () => true,
      () => false,
    );
    if (exists) throw new CoreError('CONFLICT', `${name} is already there: rename or remove that one first`);
    const bytes = statSync(localPath).size;
    await call<void>((cb) => s.fastPut(localPath, to, { step: (done, _chunk, total) => this.d.progress({ id, name, done, total, direction: 'upload' }) }, cb));
    this.d.audit('files.sent', this.d.target(id), { to, bytes });
    return { path: to };
  }

  async mkdir(id: string, path: string): Promise<{ ok: true }> {
    const s = await this.sftp(id);
    const p = remotePath(path);
    await call<void>((cb) => s.mkdir(p, cb)).catch((e: Error) => {
      throw new CoreError('UNAVAILABLE', `Could not make ${p}: ${e.message}`);
    });
    this.d.audit('files.folder', this.d.target(id), { path: p });
    return { ok: true };
  }

  /** A file, or an empty folder: never a folder with things in it. */
  async remove(id: string, path: string): Promise<{ ok: true }> {
    const s = await this.sftp(id);
    const p = remotePath(path);
    const st = await call<Stats>((cb) => s.lstat(p, cb));
    if (st.isDirectory()) {
      await call<void>((cb) => s.rmdir(p, cb)).catch(() => {
        throw new CoreError('CONFLICT', 'Only an empty folder is removed here: remove what is in it first');
      });
    } else await call<void>((cb) => s.unlink(p, cb));
    this.d.audit('files.removed', this.d.target(id), { path: p, folder: st.isDirectory() });
    return { ok: true };
  }
}

/** A path over there, as SFTP takes it: forward slashes, no NUL, not absurdly long. */
function remotePath(p: string): string {
  if (typeof p !== 'string' || !p || p.length > 4096 || p.includes('\0')) throw new CoreError('INVALID_ARGUMENT', 'Not a path');
  return p.replace(/\\/g, '/');
}

/** A file name this computer can hold: no folders, no characters names cannot have, never empty. */
export function safeName(name: string): string {
  return name.replace(/[\u0000-\u001f<>:"/\\|?*]/g, '_').replace(/^\.+/, '').replace(/[. ]+$/, '').slice(0, 200) || 'file';
}

/** name, or name (2), name (3)… in that folder, whichever is not taken yet. */
export function freeName(dir: string, name: string): string {
  const dot = name.lastIndexOf('.');
  const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
  let p = join(dir, name);
  for (let n = 2; existsSync(p); n++) p = join(dir, `${stem} (${n})${ext}`);
  return p;
}

function call<T>(fn: (cb: (err: Error | null | undefined, v: T) => void) => void): Promise<T> {
  return new Promise((ok, no) => fn((err, v) => (err ? no(err) : ok(v))));
}
