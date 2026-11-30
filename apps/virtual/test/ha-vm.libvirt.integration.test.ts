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
    step(`machine running, disk ${disk.target} at ${disk.path}`, { ok: true, out: '' });

    // 1. A checkpoint on a machine without snapshots.
    step('checkpoint on a machine with no snapshots', virsh('checkpoint-create-as', name, 'cp1'));

    // 2. A pull backup of what changed since it, read over NBD (the changed extents, then the data).
    const sock = join(dir, 'nbd.sock');
    writeFileSync(join(dir, 'backup.xml'), `<domainbackup mode='pull'><incremental>cp1</incremental><server transport='unix' socket='${sock}'/><disks><disk name='${disk.target}' backup='yes' type='file'><scratch file='${join(dir, 'scratch.qcow2')}'/></disk></disks></domainbackup>`);
    writeFileSync(join(dir, 'cp2.xml'), `<domaincheckpoint><name>cp2</name><disks><disk name='${disk.target}' checkpoint='bitmap'/></disks></domaincheckpoint>`);
    const began = step('pull backup since cp1 (and checkpoint cp2)', virsh('backup-begin', name, join(dir, 'backup.xml'), join(dir, 'cp2.xml')));
    if (began.ok) {
      step('backup job', virsh('domjobinfo', name));
      step(
        'changed extents over NBD (qemu-img map, x-dirty-bitmap)',
        tryRun('qemu-img', ['map', '--output=json', '--image-opts', `driver=nbd,server.type=unix,server.path=${sock},export=${disk.target},x-dirty-bitmap=qemu:dirty-bitmap:backup-${disk.target}`]),
      );
      step('read the data over NBD (qemu-img convert, first 1 MiB)', tryRun('qemu-img', ['convert', '-f', 'raw', '-O', 'raw', '--image-opts', `driver=raw,file.driver=nbd,file.server.type=unix,file.server.path=${sock},file.export=${disk.target}`, join(dir, 'copy.raw')]));
      step('end the backup job', virsh('domjobabort', name));
    }
    step('checkpoints now', virsh('checkpoint-list', name, '--name'));

    // 3. FBRX's own snapshot (internal, with the memory) while checkpoints exist.
    const snapWithCp = await hv.createSnapshot(vm.id, 's1', 'While checkpoints exist').then(
      () => ({ ok: true, out: '' }),
      (e: Error) => ({ ok: false, out: e.message }),
    );
    step("FBRX snapshot (internal, running) while checkpoints exist", snapWithCp);
    if (snapWithCp.ok) step('go back to it', await hv.revertSnapshot(vm.id, 's1').then(() => ({ ok: true, out: '' }), (e: Error) => ({ ok: false, out: e.message })));

    // 4. The other order: checkpoints gone, a snapshot first, then a checkpoint.
    for (const cp of ['cp2', 'cp1']) step(`delete checkpoint ${cp}`, virsh('checkpoint-delete', name, cp));
    if (!snapWithCp.ok) step('FBRX snapshot with no checkpoints', await hv.createSnapshot(vm.id, 's1', '').then(() => ({ ok: true, out: '' }), (e: Error) => ({ ok: false, out: e.message })));
    step('checkpoint on a machine with an internal snapshot', virsh('checkpoint-create-as', name, 'cp3'));
    step('snapshots now', virsh('snapshot-list', name, '--name'));

    // 5. An external disk-only snapshot (what UEFI machines get, while off) with a checkpoint.
    step('turn it off', virsh('destroy', name));
    step('external disk-only snapshot while a checkpoint exists (off)', virsh('snapshot-create-as', name, 's2', '--disk-only', '--atomic'));
    step('checkpoint after an external snapshot', virsh('checkpoint-create-as', name, 'cp4'));

    expect(results.length).toBeGreaterThan(5);
  }, 300_000);
});
