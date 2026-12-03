import { closeSync, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, rmdirSync, statSync, unlinkSync, writeFileSync, writeSync, type Stats as FsStats } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { join, posix } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Server, utils } from 'ssh2';
import type { ConsoleConnectResult, RemoteListing } from '@fbrx/shared';
import { makeKernel, tempDir, USER } from './helpers';

const { STATUS_CODE } = utils.sftp;

function hostKey() {
  for (;;) {
    const key = utils.generateKeyPairSync('ed25519');
    if (!(utils.parseKey(key.private) instanceof Error)) return key;
  }
}

/** A computer over SSH with a shell and SFTP, its files in a folder here (its "/" is that folder). */
function sshComputer(root: string, hostKeyPem: string) {
  const local = (p: string) => join(root, posix.normalize(`/${p}`));
  const attrs = (st: FsStats) => ({ mode: st.mode, uid: 0, gid: 0, size: st.size, atime: Math.floor(st.atimeMs / 1000), mtime: Math.floor(st.mtimeMs / 1000) });
  const server = new Server({ hostKeys: [hostKeyPem] }, (client) => {
    client.on('authentication', (ctx) => (ctx.method === 'password' && ctx.username === 'sam' && ctx.password === 'secret' ? ctx.accept() : ctx.reject(['password'])));
    client.on('ready', () => {
      client.on('session', (accept) => {
        const session = accept();
        session.on('pty', (ok) => ok?.());
        session.on('shell', (ok) => ok().write('$ '));
        session.on('sftp', (ok) => {
          const sftp = ok();
          const files = new Map<string, number>();
          const dirs = new Map<string, { path: string; done: boolean }>();
          let next = 0;
          const handle = () => Buffer.from(String(++next));
          const fail = (id: number, e: unknown) => sftp.status(id, (e as NodeJS.ErrnoException).code === 'ENOENT' ? STATUS_CODE.NO_SUCH_FILE : STATUS_CODE.FAILURE);
          sftp.on('REALPATH', (id, p) => {
            const abs = posix.normalize(p === '.' ? '/home/sam' : p.startsWith('/') ? p : `/home/sam/${p}`);
            sftp.name(id, [{ filename: abs, longname: abs, attrs: {} as never }]);
          });
          for (const ev of ['STAT', 'LSTAT'] as const) {
            sftp.on(ev as 'STAT', (id: number, p: string) => {
              try {
                sftp.attrs(id, attrs(ev === 'STAT' ? statSync(local(p)) : lstatSync(local(p))));
              } catch (e) {
                fail(id, e);
              }
            });
          }
          sftp.on('OPENDIR', (id, p) => {
            if (!existsSync(local(p))) return sftp.status(id, STATUS_CODE.NO_SUCH_FILE);
            const h = handle();
            dirs.set(h.toString(), { path: p, done: false });
            sftp.handle(id, h);
          });
          sftp.on('READDIR', (id, h) => {
            const d = dirs.get(h.toString());
            if (!d || d.done) return sftp.status(id, STATUS_CODE.EOF);
            d.done = true;
            sftp.name(
              id,
              readdirSync(local(d.path)).map((n) => ({ filename: n, longname: n, attrs: attrs(lstatSync(join(local(d.path), n))) as never })),
            );
          });
          sftp.on('OPEN', (id, p, flags) => {
            try {
              const fd = openSync(local(p), utils.sftp.flagsToString(flags) ?? 'r');
              const h = handle();
              files.set(h.toString(), fd);
              sftp.handle(id, h);
            } catch (e) {
              fail(id, e);
            }
          });
          sftp.on('READ', (id, h, offset, length) => {
            const buf = Buffer.alloc(length);
            const n = readSync(files.get(h.toString())!, buf, 0, length, offset);
            return n ? sftp.data(id, buf.subarray(0, n)) : sftp.status(id, STATUS_CODE.EOF);
          });
          sftp.on('WRITE', (id, h, offset, data) => {
            writeSync(files.get(h.toString())!, data, 0, data.length, offset);
            sftp.status(id, STATUS_CODE.OK);
          });
          sftp.on('FSTAT', (id, h) => sftp.attrs(id, attrs(fstatSync(files.get(h.toString())!))));
          sftp.on('CLOSE', (id, h) => {
            const fd = files.get(h.toString());
            if (fd !== undefined) closeSync(fd);
            files.delete(h.toString());
            dirs.delete(h.toString());
            sftp.status(id, STATUS_CODE.OK);
          });
          const act = (fn: (p: string) => void) => (id: number, p: string) => {
            try {
              fn(local(p));
              sftp.status(id, STATUS_CODE.OK);
            } catch (e) {
              fail(id, e);
            }
          };
          sftp.on('MKDIR', act((p) => mkdirSync(p)));
          sftp.on('RMDIR', act((p) => rmdirSync(p)));
          sftp.on('REMOVE', act((p) => unlinkSync(p)));
        });
      });
    });
    client.on('error', () => undefined);
  });
  return new Promise<{ port: number; close: () => void }>((ok) => server.listen(0, '127.0.0.1', () => ok({ port: (server.address() as AddressInfo).port, close: () => server.close() })));
}

describe("FBRX View's Files for an SSH console", () => {
  it('looks around over there, saves a file here, sends one there, makes and removes', async () => {
    const root = tempDir('fbrx-sftp-');
    mkdirSync(join(root, 'home', 'sam', 'logs'), { recursive: true });
    writeFileSync(join(root, 'home', 'sam', 'notes.txt'), 'remember the milk');
    writeFileSync(join(root, 'home', 'sam', 'logs', 'app.log'), 'x'.repeat(200_000));
    const key = hostKey();
    const pc = await sshComputer(root, key.private);
    // Downloads in a folder of the test's own, not the real one.
    const downloads = tempDir('fbrx-downloads-');
    const dirs = { home: downloads, documents: downloads, desktop: downloads, downloads, pictures: downloads };
    const { kernel, sandbox, cleanup } = await makeKernel({ platform: { flavor: 'view', specialDirs: () => dirs } });
    try {
      const base = { host: '127.0.0.1', port: pc.port, protocol: 'ssh' as const, username: 'sam', password: 'secret' };
      const first = (await kernel.call('console.connect', base, USER)) as ConsoleConnectResult;
      const fp = 'hostKey' in first ? first.hostKey.fingerprint : '';
      const r = (await kernel.call('console.connect', { ...base, trustFingerprint: fp }, USER)) as ConsoleConnectResult;
      if (!('session' in r)) throw new Error('not connected');
      const id = r.session.id;

      // The home folder first: folders before files.
      const home = (await kernel.call('console.files.list', { id }, USER)) as RemoteListing;
      expect(home).toMatchObject({ path: '/home/sam', parent: '/home' });
      expect(home.entries.map((e) => [e.name, e.kind, e.size])).toEqual([
        ['logs', 'folder', 0],
        ['notes.txt', 'file', 17],
      ]);

      // Saved here, in Downloads → FBRX View, under a name not taken yet.
      const progress: number[] = [];
      kernel.events.on('console.files.progress', (p) => progress.push(p.done));
      const a = (await kernel.call('console.files.download', { id, path: '/home/sam/logs/app.log' }, USER)) as { saved: string };
      const b = (await kernel.call('console.files.download', { id, path: '/home/sam/logs/app.log' }, USER)) as { saved: string };
      expect(a.saved).toBe(join(downloads, 'FBRX View', 'app.log'));
      expect(b.saved).toMatch(/FBRX View[\\/]app \(2\)\.log$/);
      expect(readFileSync(a.saved, 'utf8')).toHaveLength(200_000);
      expect(progress.at(-1)).toBe(200_000);
      await expect(kernel.call('console.files.download', { id, path: '/home/sam/logs' }, USER)).rejects.toThrow(/Only files/);

      // Sent there, into the folder open over there; not over a file already there.
      const pick = join(sandbox, 'report.pdf');
      writeFileSync(pick, 'pdf bytes');
      expect(await kernel.call('console.files.upload', { id, localPath: pick, dir: '/home/sam' }, USER)).toEqual({ path: '/home/sam/report.pdf' });
      expect(readFileSync(join(root, 'home', 'sam', 'report.pdf'), 'utf8')).toBe('pdf bytes');
      await expect(kernel.call('console.files.upload', { id, localPath: pick, dir: '/home/sam' }, USER)).rejects.toThrow(/already there/);

      // A folder made; a folder with things in it is never removed, an empty one and a file are.
      await kernel.call('console.files.mkdir', { id, path: '/home/sam/backups' }, USER);
      expect(existsSync(join(root, 'home', 'sam', 'backups'))).toBe(true);
      await expect(kernel.call('console.files.remove', { id, path: '/home/sam/logs' }, USER)).rejects.toThrow(/Only an empty folder/);
      await kernel.call('console.files.remove', { id, path: '/home/sam/backups' }, USER);
      await kernel.call('console.files.remove', { id, path: '/home/sam/report.pdf' }, USER);
      expect(existsSync(join(root, 'home', 'sam', 'backups')) || existsSync(join(root, 'home', 'sam', 'report.pdf'))).toBe(false);

      // Every transfer and change is in the audit log.
      expect(kernel.audit.query({ category: 'console' }).map((e) => e.action)).toEqual(expect.arrayContaining(['files.saved', 'files.sent', 'files.folder', 'files.removed']));

      // The person's, never the AI's or another app's; and off when the organization says so.
      await expect(kernel.call('console.files.list', { id }, { origin: 'api', actor: 'localapi:full' })).rejects.toThrow();
      kernel.settings.update({ view: { clipboard: true, files: false } } as never);
      await expect(kernel.call('console.files.list', { id }, USER)).rejects.toThrow(/turned files off/);
    } finally {
      await cleanup();
      pc.close();
    }
  });

  it('is FBRX View’s alone', async () => {
    const { kernel, cleanup } = await makeKernel({ platform: { flavor: 'digger' } });
    try {
      await expect(kernel.call('console.files.list', { id: 'con_x' }, USER)).rejects.toThrow(/FBRX View/);
    } finally {
      await cleanup();
    }
  });
});
