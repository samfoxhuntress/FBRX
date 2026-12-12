import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { XMLParser } from 'fast-xml-parser';
import { virshRunner, type VirshRunner } from '../drivers/virsh';
import { NbdClient } from './nbd';
import type { VmHost } from './vm-role';
import { VM_CHECKPOINT, type DiskRead, type DiskWriter, type Extent, type SourceDisk, type SourceVm, type TargetDisk, type VmCopy, type VmDiskSource, type VmDiskTarget, type VmFileKind } from './vms';

/**
 * The virtual machines' disks for high availability, with libvirt and QEMU's tools: on the active server a checkpoint
 * and a pull backup per round (read over NBD, the changed areas from the backup's dirty bitmap), and a stopped
 * machine's disk through qemu-nbd; on the standby each copy through qemu-nbd, a round staged in an overlay and
 * committed into the copy whole.
 */

type Run = (cmd: string, args: string[], timeoutMs?: number) => Promise<string>;

const run: Run = (cmd, args, timeoutMs = 120_000) =>
  new Promise((resolvePromise, reject) => {
    execFile(cmd, args, { timeout: timeoutMs, maxBuffer: 256 * 1024 * 1024, env: { ...process.env, LC_ALL: 'C' } }, (err, stdout, stderr) => {
      if (!err) return resolvePromise(stdout);
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return reject(new Error(`${cmd} is not installed on this server (apt install qemu-utils)`));
      const e = err as Error & { code?: number | string; signal?: string | null; killed?: boolean };
      const said = stderr.trim().split('\n').filter(Boolean).pop();
      reject(new Error(`${cmd} ${args[0] ?? ''}: ${said || (e.killed ? 'it took too long' : e.signal ? `stopped by ${e.signal}` : `exit ${e.code ?? '?'}`)}`));
    });
  });

const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@', removeNSPrefix: true, isArray: (name) => name === 'disk' });
const RUNNING = new Set(['running', 'paused', 'idle', 'blocked', 'in shutdown', 'pmsuspended']);

interface MapEntry {
  start: number;
  length: number;
  data: boolean;
  zero: boolean;
}

/** qemu-img map's areas, merged where they touch. */
function areas(entries: MapEntry[], keep: (e: MapEntry) => boolean): Extent[] {
  const out: Extent[] = [];
  for (const e of entries) {
    if (!keep(e)) continue;
    const last = out[out.length - 1];
    if (last && last.start + last.length === e.start) last.length += e.length;
    else out.push({ start: e.start, length: e.length });
  }
  return out;
}

const merge = (lists: Extent[][]): Extent[] => {
  const all = lists.flat().sort((a, b) => a.start - b.start);
  const out: Extent[] = [];
  for (const e of all) {
    const last = out[out.length - 1];
    if (last && e.start <= last.start + last.length) last.length = Math.max(last.length, e.start + e.length - last.start);
    else out.push({ ...e });
  }
  return out;
};

/** A local TCP port nothing listens on now. */
function freePort(): Promise<number> {
  return new Promise((ok, fail) => {
    const s = createServer();
    s.once('error', fail);
    s.listen(0, '127.0.0.1', () => {
      const port = (s.address() as { port: number }).port;
      s.close(() => ok(port));
    });
  });
}

/** qemu-nbd serving one image on a socket, until stopped. */
class QemuNbd {
  private constructor(
    private readonly child: ChildProcess,
    readonly socket: string,
  ) {}

  static async start(socket: string, args: string[]): Promise<QemuNbd> {
    if (existsSync(socket)) unlinkSync(socket);
    const child = spawn('qemu-nbd', ['--persistent', '--socket', socket, ...args], { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    child.stderr?.on('data', (d: Buffer) => (err += d.toString()).length > 4000 && (err = err.slice(-4000)));
    let exited: number | null = null;
    let spawnErr: Error | null = null;
    child.on('exit', (code) => (exited = code ?? -1));
    child.on('error', (e) => (spawnErr = e));
    for (const until = Date.now() + 20_000; Date.now() < until; await new Promise((r) => setTimeout(r, 50))) {
      if (spawnErr) throw (spawnErr as NodeJS.ErrnoException).code === 'ENOENT' ? new Error('qemu-nbd is not installed on this server (apt install qemu-utils)') : spawnErr;
      if (exited !== null) throw new Error(`qemu-nbd: ${err.trim().split('\n').pop() || `exit ${exited}`}`);
      if (existsSync(socket)) return new QemuNbd(child, socket);
    }
    child.kill('SIGKILL');
    throw new Error('qemu-nbd did not start in time');
  }

  async stop(): Promise<void> {
    if (this.child.exitCode !== null || this.child.signalCode !== null) return;
    const gone = new Promise<void>((r) => this.child.once('exit', () => r()));
    this.child.kill('SIGTERM');
    const t = setTimeout(() => this.child.kill('SIGKILL'), 10_000);
    await gone;
    clearTimeout(t);
    if (existsSync(this.socket)) unlinkSync(this.socket);
  }
}

export class LibvirtVmDisks implements VmDiskSource, VmDiskTarget {
  private readonly virsh: VirshRunner;
  private readonly run: Run;

  constructor(
    private readonly o: {
      uri: string;
      /** The images folder (the disks inside it keep their place on the standby). */
      imagesDir: string;
      /** For the backup's settings and qemu-nbd's sockets. */
      workDir: string;
      virsh?: VirshRunner;
      run?: Run;
      /** "Start with the server" as the pair keeps it (libvirt's own is off in a pair). */
      autostartOf?: (id: string, libvirt: boolean) => boolean;
      /** Where libvirt keeps machines' UEFI settings and TPM state. */
      nvramDir?: string;
      swtpmDir?: string;
    },
  ) {
    this.virsh = o.virsh ?? virshRunner(o.uri);
    this.run = o.run ?? run;
  }

  private work(): string {
    mkdirSync(this.o.workDir, { recursive: true, mode: 0o700 });
    return this.o.workDir;
  }

  private sock(name: string): string {
    return join(this.work(), `${createHash('sha256').update(name).digest('hex').slice(0, 16)}.sock`);
  }

  // ------------------------------------------------------------------------------------------- the active server

  async list(): Promise<SourceVm[]> {
    const ids = (await this.virsh(['list', '--all', '--uuid'])).split('\n').map((l) => l.trim()).filter(Boolean);
    const out: SourceVm[] = [];
    for (const id of ids) {
      try {
        const info = Object.fromEntries(
          (await this.virsh(['dominfo', id]))
            .split('\n')
            .map((l) => /^([^:]+):\s*(.*)$/.exec(l))
            .filter((m): m is RegExpExecArray => !!m)
            .map((m) => [m[1]!.trim().toLowerCase(), m[2]!.trim()]),
        );
        const name = info.name ?? id;
        // FBRX Time's boot checks are its own, for a moment; a machine that is not kept is not copied either.
        if (name.startsWith('fbrx-time-check-') || info.persistent === 'no') continue;
        const running = RUNNING.has((info.state ?? '').toLowerCase());
        const xml = await this.virsh(['dumpxml', id, '--inactive']);
        // The disks as the machine uses them now (a snapshot's overlay when it has one).
        const live = running ? await this.virsh(['dumpxml', id]) : xml;
        const dom = parser.parse(live).domain ?? {};
        const disks: SourceDisk[] = [];
        for (const d of (dom.devices?.disk ?? []) as Array<Record<string, any>>) {
          if (d['@device'] !== 'disk' || d['@type'] !== 'file' || !d.source?.['@file']) continue;
          const target = String(d.target?.['@dev'] ?? '');
          const path = String(d.source['@file']);
          const blk = await this.virsh(['domblkinfo', id, target]).catch(() => '');
          const size = Number(/Capacity:\s*(\d+)/.exec(blk)?.[1] ?? NaN);
          if (!target || !Number.isFinite(size)) continue;
          // The copy keeps the name of the disk's base file: a snapshot's overlay on top comes and goes.
          const chain = await this.run('qemu-img', ['info', '--output=json', '-U', '--backing-chain', path]).then((o) => JSON.parse(o) as Array<{ filename?: string }>, () => []);
          const home = chain[chain.length - 1]?.filename ?? path;
          const rel = relative(resolve(this.o.imagesDir), resolve(home));
          disks.push({ target, path, size, format: String(d.driver?.['@type'] ?? 'raw'), rel: rel && !rel.startsWith('..') && !rel.startsWith(sep) && !rel.includes(`..${sep}`) ? rel.split(sep).join('/') : null });
        }
        const files: SourceVm['files'] = [];
        const nvram = typeof dom.os?.nvram === 'object' ? dom.os.nvram['#text'] : dom.os?.nvram;
        if (nvram) files.push({ which: 'nvram', path: String(nvram) });
        if (dom.devices?.tpm?.backend?.['@type'] === 'emulator') files.push({ which: 'tpm', path: join(this.swtpmDir, id, 'tpm2', 'tpm2-00.permall') });
        out.push({ id, name, running, xml, autostart: this.o.autostartOf ? this.o.autostartOf(id, info.autostart === 'enable') : info.autostart === 'enable', disks, files });
      } catch {
        /* gone meanwhile */
      }
    }
    return out;
  }

  async checkpoints(vm: SourceVm): Promise<string[]> {
    const names = (await this.virsh(['checkpoint-list', vm.id, '--name', '--topological'])).split('\n').map((l) => l.trim());
    return names.filter((n) => n.startsWith(VM_CHECKPOINT)).sort((a, b) => Number(a.slice(VM_CHECKPOINT.length)) - Number(b.slice(VM_CHECKPOINT.length)));
  }

  async backup(vm: SourceVm, since: string | null, next: string): Promise<DiskRead> {
    const port = await freePort();
    const disks = vm.disks.map((d) => d.target);
    const esc = (s: string) => s.replace(/[<>&'"]/g, '');
    const backupXml = `<domainbackup mode='pull'>${since ? `<incremental>${esc(since)}</incremental>` : ''}<server transport='tcp' name='127.0.0.1' port='${port}'/><disks>${disks.map((t) => `<disk name='${esc(t)}' backup='yes' type='file'/>`).join('')}</disks></domainbackup>`;
    const cpXml = `<domaincheckpoint><name>${esc(next)}</name><disks>${disks.map((t) => `<disk name='${esc(t)}' checkpoint='bitmap'/>`).join('')}</disks></domaincheckpoint>`;
    const bf = join(this.work(), `backup-${vm.id}.xml`);
    const cf = join(this.work(), `checkpoint-${vm.id}.xml`);
    writeFileSync(bf, backupXml);
    writeFileSync(cf, cpXml);
    await this.virsh(['backup-begin', vm.id, bf, cf]);
    const nbd = (t: string) => `driver=nbd,server.type=inet,server.host=127.0.0.1,server.port=${port},export=${t}`;
    const clients = new Map<string, Promise<NbdClient>>();
    const client = (t: string) => {
      let c = clients.get(t);
      if (!c) {
        c = NbdClient.open({ host: '127.0.0.1', port }, t);
        clients.set(t, c);
      }
      return c;
    };
    return {
      extents: async (t) => {
        // With the backup's bitmap, the changed areas read as "not data"; without, the areas that hold data.
        const out = await this.run('qemu-img', ['map', '--output=json', '--image-opts', since ? `${nbd(t)},x-dirty-bitmap=qemu:dirty-bitmap:backup-${t}` : nbd(t)], 180_000);
        const entries = JSON.parse(out) as MapEntry[];
        return since ? areas(entries, (e) => !e.data) : areas(entries, (e) => e.data && !e.zero);
      },
      read: async (t, offset, length) => (await client(t)).read(offset, length),
      end: async () => {
        for (const c of clients.values()) await (await c.catch(() => null))?.close().catch(() => undefined);
        await this.virsh(['domjobabort', vm.id]).catch(() => undefined);
      },
    };
  }

  async offline(vm: SourceVm, since: string[] | null): Promise<DiskRead> {
    const served = new Map<string, QemuNbd>();
    const clients = new Map<string, NbdClient>();
    const stop = async () => {
      for (const c of clients.values()) await c.close().catch(() => undefined);
      for (const s of served.values()) await s.stop().catch(() => undefined);
    };
    try {
      for (const d of vm.disks) {
        // Read-only and without taking the image's lock (qemu-nbd has no --force-share): the machine can still be
        // started meanwhile, and a copy that saw it start is not used.
        const opts = `driver=${d.format},file.driver=file,file.filename=${d.path.replace(/,/g, ',,')},file.locking=off`;
        // Several clients at once (qemu-nbd takes one by default): the reader below, and qemu-img asking what changed.
        const s = await QemuNbd.start(this.sock(`offline-${vm.id}-${d.target}`), ['--read-only', '--shared=4', ...(since ?? []).flatMap((b) => ['--bitmap', b]), '--image-opts', opts]);
        served.set(d.target, s);
        clients.set(d.target, await NbdClient.open({ path: s.socket }, ''));
      }
    } catch (e) {
      await stop();
      throw e;
    }
    return {
      extents: async (t) => {
        const s = served.get(t)!;
        const opts = `driver=nbd,server.type=unix,server.path=${s.socket}`;
        if (!since) return areas(JSON.parse(await this.run('qemu-img', ['map', '--output=json', '--image-opts', opts], 180_000)) as MapEntry[], (e) => e.data && !e.zero);
        const lists: Extent[][] = [];
        for (const b of since) lists.push(areas(JSON.parse(await this.run('qemu-img', ['map', '--output=json', '--image-opts', `${opts},x-dirty-bitmap=qemu:dirty-bitmap:${b}`], 180_000)) as MapEntry[], (e) => !e.data));
        return merge(lists);
      },
      read: (t, offset, length) => clients.get(t)!.read(offset, length),
      end: stop,
    };
  }

  async dropCheckpoints(vm: SourceVm, names: string[]): Promise<void> {
    const state = (await this.virsh(['domstate', vm.id]).catch(() => '')).trim().toLowerCase();
    for (const n of names) {
      if (RUNNING.has(state)) {
        await this.virsh(['checkpoint-delete', vm.id, n]);
        continue;
      }
      // Off, libvirt cannot: its record goes, then the bitmap in each disk.
      await this.virsh(['checkpoint-delete', vm.id, n, '--metadata']).catch(() => undefined);
      for (const d of vm.disks.filter((x) => x.format === 'qcow2')) await this.run('qemu-img', ['bitmap', '--remove', d.path, n]).catch(() => undefined);
    }
  }

  async stamp(vm: SourceVm): Promise<string> {
    return vm.disks
      .map((d) => {
        try {
          const s = statSync(d.path);
          return `${d.target}:${s.size}:${s.mtimeMs}`;
        } catch {
          return `${d.target}:-`;
        }
      })
      .join(',');
  }

  // ------------------------------------------------------------------------------------------- the standby

  /** Where the copy is here: the same place in the images folder, or beside the others when it was elsewhere. */
  path(d: TargetDisk): string {
    const p = d.rel ? resolve(this.o.imagesDir, d.rel) : resolve(this.o.imagesDir, `ha-${d.vm}-${d.target}.qcow2`);
    if (!p.startsWith(resolve(this.o.imagesDir) + sep)) throw new Error('Not a path inside the images folder');
    return p;
  }

  private stage(d: TargetDisk): string {
    return `${this.path(d)}.ha-stage`;
  }

  private ownersAt = 0;
  private ownersCache = new Map<string, string>();

  /** The disks of the machines defined here, and whose they are. */
  private async owners(): Promise<Map<string, string>> {
    if (Date.now() - this.ownersAt < 30_000) return this.ownersCache;
    const map = new Map<string, string>();
    for (const id of (await this.virsh(['list', '--all', '--uuid']).catch(() => '')).split('\n').map((l) => l.trim()).filter(Boolean)) {
      const dom = parser.parse(await this.virsh(['dumpxml', id, '--inactive']).catch(() => '')).domain ?? {};
      for (const d of (dom.devices?.disk ?? []) as Array<Record<string, any>>) if (d.source?.['@file']) map.set(resolve(String(d.source['@file'])), id);
    }
    this.ownersCache = map;
    this.ownersAt = Date.now();
    return map;
  }

  /** Not a disk of another machine defined here (one with the same file name as the active server's). */
  private async mine(d: TargetDisk): Promise<string> {
    const p = this.path(d);
    const owner = (await this.owners()).get(p);
    if (owner && owner.toLowerCase() !== d.vm.toLowerCase()) throw new Error(`${p} is the disk of another virtual machine on this server: rename one of the two machines' disks`);
    return p;
  }

  async size(d: TargetDisk): Promise<number | null> {
    const p = this.path(d);
    if (!existsSync(p)) return null;
    const info = JSON.parse(await this.run('qemu-img', ['info', '--output=json', '-U', p])) as { 'virtual-size'?: number };
    return info['virtual-size'] ?? null;
  }

  async allocated(d: TargetDisk): Promise<Extent[]> {
    const p = this.path(d);
    if (!existsSync(p)) return [];
    return areas(JSON.parse(await this.run('qemu-img', ['map', '--output=json', '-U', '-f', 'qcow2', p], 600_000)) as MapEntry[], (e) => e.data && !e.zero);
  }

  async open(d: TargetDisk, size: number, stage: boolean): Promise<DiskWriter> {
    const p = await this.mine(d);
    mkdirSync(dirname(p), { recursive: true });
    const now = await this.size(d);
    if (now === null) await this.run('qemu-img', ['create', '-q', '-f', 'qcow2', p, String(size)]);
    else if (now !== size) await this.run('qemu-img', ['resize', '-q', '-f', 'qcow2', ...(size < now ? ['--shrink'] : []), p, String(size)]);
    const file = stage ? this.stage(d) : p;
    if (stage) {
      if (existsSync(file)) unlinkSync(file);
      await this.run('qemu-img', ['create', '-q', '-f', 'qcow2', '-b', p, '-F', 'qcow2', file, String(size)]);
    }
    // A copy a machine here has open (it runs here) cannot be written: qemu-nbd does not get its lock.
    const server = await QemuNbd.start(this.sock(`copy-${d.vm}-${d.target}`), ['--format', 'qcow2', '--cache', 'writeback', '--discard', 'unmap', '--detect-zeroes', 'unmap', file]);
    let c: NbdClient;
    try {
      c = await NbdClient.open({ path: server.socket }, '');
    } catch (e) {
      await server.stop();
      throw e;
    }
    return {
      write: (offset, data) => c.write(offset, data),
      zero: (offset, length) => c.zero(offset, length),
      read: (offset, length) => c.read(offset, length),
      close: async () => {
        await c.flush().catch(() => undefined);
        await c.close().catch(() => undefined);
        await server.stop();
      },
    };
  }

  async apply(d: TargetDisk): Promise<void> {
    const s = this.stage(d);
    if (!existsSync(s)) return;
    // Into the copy (its backing file); safe to repeat if it stopped in between, the stage being whole.
    await this.run('qemu-img', ['commit', '-q', '-f', 'qcow2', s], 6 * 3600_000);
    unlinkSync(s);
  }

  async discard(d: TargetDisk): Promise<void> {
    const s = this.stage(d);
    if (existsSync(s)) unlinkSync(s);
  }

  private get swtpmDir() {
    return resolve(this.o.swtpmDir ?? '/var/lib/libvirt/swtpm');
  }

  async writeFile(c: VmCopy, which: VmFileKind, data: Buffer): Promise<void> {
    const nvramDir = resolve(this.o.nvramDir ?? '/var/lib/libvirt/qemu/nvram');
    const named = /<nvram\b[^>]*>([^<]+)<\/nvram>/.exec(c.xml)?.[1]?.trim();
    const file = which === 'nvram' ? resolve(named ?? join(nvramDir, `${c.name}_VARS.fd`)) : join(this.swtpmDir, c.id.toLowerCase(), 'tpm2', 'tpm2-00.permall');
    const home = which === 'nvram' ? nvramDir : this.swtpmDir;
    if (!file.startsWith(home + sep)) throw new Error(`${file} is not where libvirt keeps them`);
    // Not under a machine running here (the standby runs none).
    const state = (await this.virsh(['domstate', c.id]).catch(() => '')).trim().toLowerCase();
    if (RUNNING.has(state)) throw new Error(`${c.name} runs on this server`);
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.ha-tmp`;
    writeFileSync(tmp, data, { mode: 0o600 });
    renameSync(tmp, file);
  }

  async forget(vm: string): Promise<void> {
    const state = (await this.virsh(['domstate', vm]).catch(() => '')).trim().toLowerCase();
    if (!state || RUNNING.has(state)) return;
    await this.virsh(['undefine', vm, '--nvram', '--snapshots-metadata', '--checkpoints-metadata', '--managed-save']);
    this.ownersAt = 0;
  }

  async remove(d: TargetDisk): Promise<void> {
    await this.discard(d);
    const p = await this.mine(d);
    if (existsSync(p)) unlinkSync(p);
  }
}

/** The machines on this server for the takeover (vm-role.ts), through virsh. */
export class LibvirtVmHost implements VmHost {
  private readonly virsh: VirshRunner;

  constructor(private readonly o: { uri: string; workDir: string; virsh?: VirshRunner }) {
    this.virsh = o.virsh ?? virshRunner(o.uri);
  }

  async list() {
    const out: Array<{ id: string; name: string; running: boolean; autostart: boolean; xml: string }> = [];
    for (const id of (await this.virsh(['list', '--all', '--uuid'])).split('\n').map((l) => l.trim()).filter(Boolean)) {
      try {
        const info = await this.virsh(['dominfo', id]);
        const field = (k: string) => new RegExp(`^${k}:\\s*(.*)$`, 'mi').exec(info)?.[1]?.trim() ?? '';
        if (field('Persistent') === 'no' || field('Name').startsWith('fbrx-time-check-')) continue;
        out.push({ id, name: field('Name'), running: RUNNING.has(field('State').toLowerCase()), autostart: field('Autostart') === 'enable', xml: await this.virsh(['dumpxml', id, '--inactive']) });
      } catch {
        /* gone meanwhile */
      }
    }
    return out;
  }

  async define(xml: string) {
    mkdirSync(this.o.workDir, { recursive: true, mode: 0o700 });
    const f = join(this.o.workDir, `define-${process.pid}-${Date.now()}.xml`);
    writeFileSync(f, xml, { mode: 0o600 });
    try {
      await this.virsh(['define', f]);
    } finally {
      unlinkSync(f);
    }
  }

  async start(id: string) {
    await this.virsh(['start', id]);
  }

  async shutdown(id: string, timeoutMs: number) {
    await this.virsh(['shutdown', id]).catch(() => undefined);
    for (const until = Date.now() + timeoutMs; Date.now() < until; await new Promise((r) => setTimeout(r, 1000))) {
      const state = (await this.virsh(['domstate', id]).catch(() => 'shut off')).trim().toLowerCase();
      if (!RUNNING.has(state)) return true;
    }
    return false;
  }

  async destroy(id: string) {
    await this.virsh(['destroy', id]);
  }

  async setAutostart(id: string, on: boolean) {
    await this.virsh(['autostart', id, ...(on ? [] : ['--disable'])]);
  }
}
