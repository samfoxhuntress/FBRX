import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LibvirtHypervisor } from '../src/drivers/libvirt';
import { IMAGES_POOL, ISOS_POOL } from '../src/drivers/types';
import { NbdClient } from '../src/ha/nbd';

/**
 * What the hypervisor allows for copying a virtual machine's disk to the pair's standby (high availability, chunk 6):
 * a checkpoint (a dirty bitmap kept in the disk), a pull backup of what changed since it (read over NBD), and whether
 * checkpoints and FBRX's own snapshots (internal, with the memory, on BIOS machines) can be on the same machine, in
 * either order. It reports each step; it fails only if the probe itself cannot run. Runs where FBRX_TEST_LIBVIRT=1
 * (the CI's libvirt job).
 */
const enabled = process.env.FBRX_TEST_LIBVIRT === '1';
const uri = process.env.FBRX_TEST_LIBVIRT_URI ?? 'qemu:///system';
const tryRun = (cmd: string, args: string[]): { ok: boolean; out: string } => {
  try {
    return { ok: true, out: execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60_000 }).trim() };
  } catch (e) {
    const x = e as { stderr?: string; stdout?: string; message: string };
    return { ok: false, out: `${x.stderr || x.stdout || x.message}`.trim().split('\n').slice(-3).join(' | ') };
  }
};
const virsh = (...args: string[]) => tryRun('virsh', ['-c', uri, ...args]);

describe.skipIf(!enabled)('virtual machines in a pair: what the hypervisor allows (probe)', () => {
  let dir: string;
  let hv: LibvirtHypervisor;
  const name = `fbrx-ha-${process.pid}`;
  const results: Array<[string, boolean, string]> = [];
  const step = (what: string, r: { ok: boolean; out: string }) => {
    results.push([what, r.ok, r.out.slice(0, 300)]);
    return r;
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'fbrx-ha-vm-'));
    chmodSync(dir, 0o755);
    for (const p of [IMAGES_POOL, ISOS_POOL]) {
      virsh('pool-destroy', p);
      virsh('pool-undefine', p);
    }
    hv = new LibvirtHypervisor({ uri, imagesDir: join(dir, 'images'), isosDir: join(dir, 'isos') });
    await hv.prepare();
  }, 120_000);

  afterAll(async () => {
    console.log(`\n== What the hypervisor allows (high availability, virtual machines)\n${results.map(([w, ok, out]) => `${ok ? 'OK  ' : 'NO  '} ${w}${out ? `\n       ${out}` : ''}`).join('\n')}\n`);
    virsh('destroy', name);
    for (const cp of ['cp1', 'cp2', 'cp3', 'cp4']) virsh('checkpoint-delete', name, cp, '--metadata');
    virsh('snapshot-delete', name, 's3', '--metadata');
    virsh('undefine', name, '--nvram', '--snapshots-metadata', '--checkpoints-metadata', '--remove-all-storage');
    for (const p of [IMAGES_POOL, ISOS_POOL]) {
      virsh('pool-destroy', p);
      virsh('pool-undefine', p);
    }
    rmSync(dir, { recursive: true, force: true });
  }, 120_000);

  it('reports checkpoints, pull backups and snapshots together', async () => {
    step('versions', virsh('version'));
    const made = await hv.createVm({ name, os: 'linux', cpus: 1, memoryMb: 256, diskGb: 1, network: { kind: 'network', source: 'default' }, firmware: 'bios', startNow: false }, null);
    // The probe writes as the guest would, with qemu-io in the monitor, which finds a disk by its device's id: a virtio
    // disk's id is on the PCI device, not on the one that holds the disk, so the probe's disk goes on SATA (sdc).
    const xml = virsh('dumpxml', name).out.replace(/(<disk type='file' device='disk'>[\s\S]*?)<target dev='vda' bus='virtio'\/>\s*(<alias[^>]*\/>\s*)?<address type='pci'[^>]*\/>/, "$1<target dev='sdc' bus='sata'/>");
    writeFileSync(join(dir, 'domain.xml'), xml);
    step('the disk on SATA (redefined)', virsh('define', join(dir, 'domain.xml')));
    step('start it', virsh('start', name));
    const vm = await hv.getVm(made.id);
    const disk = vm.disks.find((d) => d.device === 'disk')!;
    const t = disk.target;
    const path = disk.path ?? '';
    const blocks = tryRun('virsh', ['-c', uri, 'qemu-monitor-command', name, '{"execute":"query-block"}']);
    let qdev = 'sata0-0-2';
    try {
      const found = (JSON.parse(blocks.out) as { return: Array<{ qdev?: string; inserted?: { file?: string } }> }).return.find((b) => b.inserted?.file === path);
      if (found?.qdev) qdev = found.qdev;
    } catch {
      /* the default above */
    }
    step(`machine running, disk ${t} (device ${qdev}) at ${disk.path}`, { ok: !qdev.startsWith('/'), out: '' });
    const snap = async (what: string, fn: () => Promise<void>) => step(what, await fn().then(() => ({ ok: true, out: '' }), (e: Error) => ({ ok: false, out: e.message })));

    // 1. A checkpoint on a running machine with no snapshots.
    step('checkpoint on a running machine with no snapshots', virsh('checkpoint-create-as', name, 'cp1'));

    // 2. The guest writes after cp1 (as a running machine does), then a pull backup of what changed since cp1, over NBD
    // on local TCP (QEMU may not bind a socket in a temporary folder). The changed areas come from the backup's dirty
    // bitmap; FBRX's NBD client reads them and writes them into a copy served by qemu-nbd (as on the standby).
    const pattern = 0xab;
    const wrote = [
      virsh('qemu-monitor-command', name, '--hmp', `qemu-io -d ${qdev} "write -P 0x${pattern.toString(16)} 1M 64k"`),
      virsh('qemu-monitor-command', name, '--hmp', `qemu-io -d ${qdev} "write -P 0x${pattern.toString(16)} 512M 4k"`),
    ];
    step('the guest writes 64 KiB at 1 MiB and 4 KiB at 512 MiB (qemu-io in the monitor)', { ok: wrote.every((w) => w.ok && !/error/i.test(w.out)), out: wrote.map((w) => w.out).join(' | ') });
    const port = 10_800 + (process.pid % 500);
    writeFileSync(join(dir, 'backup.xml'), `<domainbackup mode='pull'><incremental>cp1</incremental><server transport='tcp' name='127.0.0.1' port='${port}'/><disks><disk name='${t}' backup='yes' type='file'><scratch file='${join(dir, 'scratch.qcow2')}'/></disk></disks></domainbackup>`);
    writeFileSync(join(dir, 'cp2.xml'), `<domaincheckpoint><name>cp2</name><disks><disk name='${t}' checkpoint='bitmap'/></disks></domaincheckpoint>`);
    const began = step('pull backup since cp1 over TCP (and checkpoint cp2)', virsh('backup-begin', name, join(dir, 'backup.xml'), join(dir, 'cp2.xml')));
    if (began.ok) {
      const nbd = `driver=nbd,server.type=inet,server.host=127.0.0.1,server.port=${port},export=${t}`;
      const map = step('changed areas (qemu-img map with the dirty bitmap)', tryRun('qemu-img', ['map', '--output=json', '--image-opts', `${nbd},x-dirty-bitmap=qemu:dirty-bitmap:backup-${t}`]));
      // With x-dirty-bitmap, qemu-img map reports the bitmap's dirty areas as not data ("data": false).
      let dirty: Array<{ start: number; length: number }> = [];
      try {
        dirty = (JSON.parse(map.out) as Array<{ start: number; length: number; data: boolean }>).filter((e) => !e.data);
      } catch {
        /* reported above */
      }
      step(`the dirty areas: ${dirty.map((d) => `${d.start}+${d.length}`).join(', ') || 'none'}`, { ok: dirty.some((d) => d.start <= 1 << 20 && d.start + d.length >= (1 << 20) + 65536) && dirty.some((d) => d.start <= 512 << 20 && d.start + d.length >= (512 << 20) + 4096), out: '' });
      // The standby's side: an empty copy of the same size, served by qemu-nbd.
      const copy = join(dir, 'copy.qcow2');
      const sock = join(dir, 'copy.sock');
      step('an empty copy (qemu-img create)', tryRun('qemu-img', ['create', '-q', '-f', 'qcow2', copy, '1G']));
      step('qemu-nbd serves it', tryRun('qemu-nbd', ['--fork', '--persistent', '--pid-file', join(dir, 'qemu-nbd.pid'), '--socket', sock, '--format', 'qcow2', '--cache', 'none', '--aio', 'native', copy]));
      try {
        const src = await NbdClient.open({ host: '127.0.0.1', port }, t);
        const dst = await NbdClient.open({ path: sock }, '');
        let moved = 0;
        for (const d of dirty) {
          await dst.write(d.start, await src.read(d.start, d.length));
          moved += d.length;
        }
        await dst.flush();
        const back = await dst.read(1 << 20, 65536);
        const far = await dst.read(512 << 20, 4096);
        step(`FBRX's NBD client copied ${moved} bytes (export of ${src.size} bytes)`, { ok: back.every((b) => b === pattern) && far.every((b) => b === pattern), out: `at 1 MiB: ${back[0]?.toString(16)}, at 512 MiB: ${far[0]?.toString(16)}` });
        await src.close();
        await dst.close();
      } catch (e) {
        step("FBRX's NBD client copied the changed areas", { ok: false, out: (e as Error).message });
      }
      tryRun('sh', ['-c', `kill $(cat ${join(dir, 'qemu-nbd.pid')}) 2>/dev/null || true`]);
      step('end the backup job', virsh('domjobabort', name));
    }
    step('checkpoints now', virsh('checkpoint-list', name, '--name'));

    // 3. FBRX's own snapshots with checkpoints gone first (going back fails, and stops the machine, while they exist).
    for (const cp of ['cp2', 'cp1']) step(`delete checkpoint ${cp} (running)`, virsh('checkpoint-delete', name, cp));
    await snap('FBRX snapshot (internal, running), no checkpoints', () => hv.createSnapshot(vm.id, 's1', ''));
    await snap('go back to it, no checkpoints', () => hv.revertSnapshot(vm.id, 's1'));
    step('state after going back', virsh('domstate', name));

    // 4. A checkpoint on a running machine that has an internal snapshot, then a new snapshot beside it.
    step('checkpoint on a running machine with an internal snapshot', virsh('checkpoint-create-as', name, 'cp3'));
    await snap('a second FBRX snapshot while cp3 exists', () => hv.createSnapshot(vm.id, 's2', ''));
    step('delete checkpoint cp3 (running)', virsh('checkpoint-delete', name, 'cp3'));
    await snap('go back to s2 once cp3 is gone', () => hv.revertSnapshot(vm.id, 's2'));

    // 5. Off: a checkpoint left from running time is removed without libvirt (its metadata, then the disk's bitmap),
    // so the disk-only snapshot of a UEFI machine (taken while off) can be made.
    step('state', virsh('domstate', name));
    step('start it if off', virsh('start', name));
    step('checkpoint cp4 (running)', virsh('checkpoint-create-as', name, 'cp4'));
    step('turn it off', virsh('destroy', name));
    step('bitmaps in the disk (off)', tryRun('qemu-img', ['info', '--output=json', '-U', path]));
    step('delete cp4 metadata (off)', virsh('checkpoint-delete', name, 'cp4', '--metadata'));
    step('remove its bitmap from the disk (off)', tryRun('qemu-img', ['bitmap', '--remove', path, 'cp4']));
    step('external disk-only snapshot (off, no checkpoints)', virsh('snapshot-create-as', name, 's3', '--disk-only', '--atomic'));

    expect(results.length).toBeGreaterThan(5);
  }, 300_000);
});
