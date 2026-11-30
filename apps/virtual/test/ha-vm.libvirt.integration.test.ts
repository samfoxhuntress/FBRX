import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LibvirtHypervisor } from '../src/drivers/libvirt';
import { IMAGES_POOL, ISOS_POOL } from '../src/drivers/types';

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
    const vm = await hv.createVm({ name, os: 'linux', cpus: 1, memoryMb: 256, diskGb: 1, network: { kind: 'network', source: 'default' }, firmware: 'bios', startNow: true }, null);
    const disk = vm.disks.find((d) => d.device === 'disk')!;
    const t = disk.target;
    const path = disk.path ?? '';
    step(`machine running, disk ${t} at ${disk.path}`, { ok: true, out: '' });
    const snap = async (what: string, fn: () => Promise<void>) => step(what, await fn().then(() => ({ ok: true, out: '' }), (e: Error) => ({ ok: false, out: e.message })));

    // 1. A checkpoint on a running machine with no snapshots.
    step('checkpoint on a running machine with no snapshots', virsh('checkpoint-create-as', name, 'cp1'));

    // 2. A pull backup of what changed since it, over NBD on local TCP (QEMU may not write in a temporary folder).
    const port = 10_800 + (process.pid % 500);
    writeFileSync(join(dir, 'backup.xml'), `<domainbackup mode='pull'><incremental>cp1</incremental><server transport='tcp' name='127.0.0.1' port='${port}'/><disks><disk name='${t}' backup='yes' type='file'><scratch file='${join(dir, 'scratch.qcow2')}'/></disk></disks></domainbackup>`);
    writeFileSync(join(dir, 'cp2.xml'), `<domaincheckpoint><name>cp2</name><disks><disk name='${t}' checkpoint='bitmap'/></disks></domaincheckpoint>`);
    const began = step('pull backup since cp1 over TCP (and checkpoint cp2)', virsh('backup-begin', name, join(dir, 'backup.xml'), join(dir, 'cp2.xml')));
    if (began.ok) {
      step('the backup job', virsh('domjobinfo', name));
      const nbd = `driver=nbd,server.type=inet,server.host=127.0.0.1,server.port=${port},export=${t}`;
      step('changed extents (qemu-img map with the dirty bitmap)', tryRun('qemu-img', ['map', '--output=json', '--image-opts', `${nbd},x-dirty-bitmap=qemu:dirty-bitmap:backup-${t}`]));
      step('read the disk over NBD', tryRun('qemu-img', ['convert', '-f', 'raw', '-O', 'raw', '--image-opts', `driver=raw,file.${nbd.replace(/,/g, ',file.')}`, join(dir, 'copy.raw')]));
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
