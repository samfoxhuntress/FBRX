import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LibvirtHypervisor } from '../src/drivers/libvirt';
import { IMAGES_POOL, ISOS_POOL } from '../src/drivers/types';
import { NbdClient } from '../src/ha/nbd';
import { LibvirtVmDisks, LibvirtVmHost } from '../src/ha/vm-disks';
import { VmRole } from '../src/ha/vm-role';
import { VM_CHECKPOINT, VmMirror, type VmStore } from '../src/ha/vms';

/**
 * Virtual machines in a pair on a real hypervisor (the CI's libvirt job, FBRX_TEST_LIBVIRT=1): the active server's
 * copy loop and the standby's copies in one process, each with its own images folder.
 */
const enabled = process.env.FBRX_TEST_LIBVIRT === '1';
const uri = process.env.FBRX_TEST_LIBVIRT_URI ?? 'qemu:///system';
const sh = (cmd: string, args: string[]) => execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120_000 }).trim();
const virsh = (...args: string[]) => sh('virsh', ['-c', uri, ...args]);
const tryVirsh = (...args: string[]) => {
  try {
    return virsh(...args);
  } catch (e) {
    return `failed: ${(e as { stderr?: string }).stderr ?? (e as Error).message}`;
  }
};
const memoryStore = (): VmStore => {
  const data = new Map<string, string>();
  return { get: <T>(k: string) => (data.has(k) ? (JSON.parse(data.get(k)!) as T) : null), put: (k, v) => void data.set(k, JSON.stringify(v)) };
};

describe.skipIf(!enabled)('virtual machines in a pair, on a real hypervisor', () => {
  let dir: string;
  let hv: LibvirtHypervisor;
  const name = `fbrx-ha-copy-${process.pid}`;
  const notes: string[] = [];

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'fbrx-ha-vms-'));
    chmodSync(dir, 0o755);
    for (const p of [IMAGES_POOL, ISOS_POOL]) {
      tryVirsh('pool-destroy', p);
      tryVirsh('pool-undefine', p);
    }
    hv = new LibvirtHypervisor({ uri, imagesDir: join(dir, 'a', 'images'), isosDir: join(dir, 'a', 'isos') });
    await hv.prepare();
  }, 120_000);

  afterAll(async () => {
    console.log(`\n== Virtual machines in a pair (real hypervisor)\n${notes.join('\n')}\n`);
    tryVirsh('destroy', name);
    tryVirsh('undefine', name, '--nvram', '--snapshots-metadata', '--checkpoints-metadata', '--remove-all-storage');
    for (const p of [IMAGES_POOL, ISOS_POOL]) {
      tryVirsh('pool-destroy', p);
      tryVirsh('pool-undefine', p);
    }
    rmSync(dir, { recursive: true, force: true });
  }, 120_000);

  /** Reads part of a disk image through qemu-nbd (read-only, without its lock). */
  async function readImage(file: string, offset: number, length: number): Promise<Buffer> {
    const sock = join(dir, 'look.sock');
    const pid = join(dir, 'look.pid');
    sh('qemu-nbd', ['--fork', '--persistent', '--pid-file', pid, '--socket', sock, '--read-only', '--image-opts', `driver=qcow2,file.driver=file,file.filename=${file},file.locking=off`]);
    try {
      const c = await NbdClient.open({ path: sock }, '');
      const b = await c.read(offset, length);
      await c.close();
      return b;
    } finally {
      try {
        process.kill(Number(readFileSync(pid, 'utf8').trim()));
      } catch {
        /* gone */
      }
      for (let i = 0; i < 50 && existsSync(sock); i++) await new Promise((r) => setTimeout(r, 50));
    }
  }

  /** Writes into a stopped machine's disk through qemu-nbd (as if it had been changed while off). */
  async function writeImage(file: string, offset: number, data: Buffer): Promise<void> {
    const sock = join(dir, 'write.sock');
    const pid = join(dir, 'write.pid');
    sh('qemu-nbd', ['--fork', '--persistent', '--pid-file', pid, '--socket', sock, '--format', 'qcow2', file]);
    try {
      const c = await NbdClient.open({ path: sock }, '');
      await c.write(offset, data);
      await c.flush();
      await c.close();
    } finally {
      try {
        process.kill(Number(readFileSync(pid, 'utf8').trim()));
      } catch {
        /* gone */
      }
      for (let i = 0; i < 100 && existsSync(sock); i++) await new Promise((r) => setTimeout(r, 50));
    }
  }

  it('copies a running machine to the standby, then what changes, through snapshots and while it is off', async () => {
    const made = await hv.createVm({ name, os: 'linux', cpus: 1, memoryMb: 256, diskGb: 1, network: { kind: 'network', source: 'default' }, firmware: 'bios', startNow: false }, null);
    // The guest's writes come from qemu-io in the monitor, which finds a disk by its device id: SATA (see the probe).
    const xml = virsh('dumpxml', name).replace(/(<disk type='file' device='disk'>[\s\S]*?)<target dev='vda' bus='virtio'\/>\s*(<alias[^>]*\/>\s*)?<address type='pci'[^>]*\/>/, "$1<target dev='sdc' bus='sata'/>");
    writeFileSync(join(dir, 'domain.xml'), xml);
    virsh('define', join(dir, 'domain.xml'));
    virsh('start', name);
    const id = made.id;
    const guest = (cmd: string) => {
      const out = virsh('qemu-monitor-command', name, '--hmp', `qemu-io -d sata0-0-2 "${cmd}"`);
      if (/error|fail/i.test(out)) throw new Error(out);
    };

    const work = (side: string) => {
      mkdirSync(join(dir, side, 'images'), { recursive: true });
      return new LibvirtVmDisks({ uri, imagesDir: join(dir, side, 'images'), workDir: join(dir, side, 'work') });
    };
    const src = work('a');
    const dst = work('b');
    const log = (_l: string, m: string) => notes.push(`  log: ${m}`);
    const standbyStore = memoryStore();
    const standby = new VmMirror({ source: null, target: dst, store: standbyStore, send: async () => ({}), log });
    let wrote = 0;
    const active = new VmMirror({
      source: src,
      target: null,
      store: memoryStore(),
      intervalMs: 600_000,
      log,
      send: async (p) => {
        const op = JSON.parse(JSON.stringify(p)) as { kind: string; data?: string };
        if (op.data) wrote += Buffer.from(op.data, 'base64').length;
        return standby.receive(op);
      },
    });
    active.setActive(true);
    const vm = (await src.list()).find((v) => v.id === id)!;
    expect(vm.disks.map((d) => [d.target, d.format, d.rel])).toEqual([['sdc', 'qcow2', `${name}.qcow2`]]);
    const copy = dst.path({ vm: id, target: 'sdc', rel: vm.disks[0]!.rel });
    const has = async (offset: number, length: number, byte: number) => (await readImage(copy, offset, length)).every((b) => b === byte);
    const round = async (what: string) => {
      const before = wrote;
      const t = Date.now();
      const ok = await active.flush(180_000);
      notes.push(`${ok ? 'OK  ' : 'NO  '} ${what}: ${wrote - before} bytes in ${Date.now() - t} ms (${active.view().state})`);
      return { ok, bytes: wrote - before };
    };

    try {
      // 1. The first copy, then only a change.
      guest('write -P 0xab 1M 64k');
      const first = await round('first copy');
      expect(first.ok).toBe(true);
      expect(first.bytes).toBeGreaterThanOrEqual(65536);
      expect(await has(1 << 20, 65536, 0xab)).toBe(true);
      guest('write -P 0xcd 300M 4k');
      const second = await round('a change of 4 KiB');
      expect(second.ok).toBe(true);
      expect(second.bytes).toBeLessThanOrEqual(1 << 20);
      expect(await has(300 << 20, 4096, 0xcd)).toBe(true);
      expect(await has(1 << 20, 65536, 0xab)).toBe(true);
      expect((await src.checkpoints(vm)).filter((c) => c.startsWith(VM_CHECKPOINT))).toHaveLength(1);
      expect(standby.copies()[id]!.round).toBe((await src.checkpoints(vm))[0]);

      // 2. FBRX's snapshot, gone back to: the checkpoints go first, the whole disk is compared after.
      await active.hold(
        id,
        async () => {
          await hv.createSnapshot(id, 'before', '');
          guest('write -P 0x22 1M 64k');
          await hv.revertSnapshot(id, 'before');
        },
        { dropCheckpoints: true },
      );
      notes.push(`     state after going back: ${tryVirsh('domstate', name)}`);
      expect((await round('compared after going back to a snapshot')).ok).toBe(true);
      expect(await has(1 << 20, 65536, 0xab)).toBe(true);

      // 3. FBRX Time's backup of a running machine (an overlay for a moment, then merged back) with a checkpoint there.
      const overlay = join(dir, 'a', 'images', `${name}.time-overlay`);
      notes.push(`     Time-style overlay: ${tryVirsh('snapshot-create-as', name, 'time', '--disk-only', '--atomic', '--no-metadata', '--diskspec', `sdc,snapshot=external,file=${overlay}`)}`);
      notes.push(`     checkpoints on the overlay: ${tryVirsh('checkpoint-list', name, '--name').replace(/\n/g, ' ')}`);
      // The copy goes on while Time copies the disk underneath (the machine writes into the overlay).
      guest('write -P 0x11 600M 64k');
      expect((await round('while a Time-style overlay is on')).ok).toBe(true);
      expect(await has(600 << 20, 65536, 0x11)).toBe(true);
      notes.push(`     merged back: ${tryVirsh('blockcommit', name, 'sdc', '--active', '--pivot', '--wait')}`);
      notes.push(`     checkpoints after: ${tryVirsh('checkpoint-list', name, '--name').replace(/\n/g, ' ')}`);
      guest('write -P 0x12 700M 64k');
      expect((await round('after a Time-style backup')).ok).toBe(true);
      expect(await has(700 << 20, 65536, 0x12)).toBe(true);
      expect(await has(600 << 20, 65536, 0x11)).toBe(true);

      // 4. Off: copied as it was left, and again when changed while off (the checkpoint's bitmap is in the disk).
      virsh('destroy', name);
      {
        // What the tools say about the checkpoint's bitmap in the stopped disk (for the report).
        const disk = (await src.list()).find((v) => v.id === id)!.disks[0]!.path;
        const cps = await src.checkpoints(vm);
        const look = (cmd: string, args: string[]) => {
          try {
            return sh(cmd, args).replace(/\s+/g, ' ').slice(0, 400);
          } catch (e) {
            return `failed: ${`${(e as { stderr?: string }).stderr ?? ''} ${(e as { status?: number }).status ?? ''} ${(e as { signal?: string }).signal ?? ''}`.trim()}`;
          }
        };
        notes.push(`     bitmaps in the stopped disk: ${look('qemu-img', ['info', '--output=json', '-U', disk]).replace(/.*"bitmaps":/, '"bitmaps":').slice(0, 300)}`);
        const sock = join(dir, 'bm.sock');
        const pid = join(dir, 'bm.pid');
        notes.push(`     qemu-nbd with the bitmap: ${look('qemu-nbd', ['--fork', '--persistent', '--pid-file', pid, '--socket', sock, '--read-only', '--bitmap', cps.at(-1) ?? 'none', '--image-opts', `driver=qcow2,file.driver=file,file.filename=${disk},file.locking=off`])}`);
        notes.push(`     its changed areas: ${look('qemu-img', ['map', '--output=json', '--image-opts', `driver=nbd,server.type=unix,server.path=${sock},x-dirty-bitmap=qemu:dirty-bitmap:${cps.at(-1)}`])}`);
        try {
          process.kill(Number(readFileSync(pid, 'utf8').trim()));
        } catch {
          /* not started */
        }
      }
      expect((await round('stopped')).ok).toBe(true);
      const path = (await src.list()).find((v) => v.id === id)!.disks[0]!.path;
      await writeImage(path, 2 << 20, Buffer.alloc(65536, 0xef));
      const off = await round('changed while off');
      expect(off.ok).toBe(true);
      expect(await has(2 << 20, 65536, 0xef)).toBe(true);
      expect(await has(600 << 20, 65536, 0x11)).toBe(true);
      expect(standby.copies()[id]).toMatchObject({ running: false, applying: null });

      // 5. A takeover: the active server is gone (its machine with it); the standby puts the machine in place from its
      // copy, on its own file, and it starts there.
      active.stop();
      virsh('undefine', name, '--nvram', '--snapshots-metadata', '--checkpoints-metadata');
      const role = new VmRole({
        mirror: standby,
        host: new LibvirtVmHost({ uri, workDir: join(dir, 'b', 'work') }),
        path: (d) => dst.path(d),
        store: standbyStore,
        paired: () => true,
        serving: () => true,
        standby: () => false,
        partner: () => 'the other server',
        log,
      });
      const steps = await role.activate('the other server fell silent');
      notes.push(`     takeover: ${steps.map((x) => x.text).join(' | ')}`);
      expect(steps.map((x) => x.text)).toEqual([`${name} is in place (it was off)`]);
      expect(virsh('domblklist', name, '--details')).toContain(copy);
      notes.push(`     started from the copy: ${tryVirsh('start', name)}`);
      expect(virsh('domstate', name)).toBe('running');
    } finally {
      active.stop();
    }
  }, 900_000);
});
