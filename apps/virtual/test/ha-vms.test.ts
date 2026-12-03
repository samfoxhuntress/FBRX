import { afterEach, describe, expect, it } from 'vitest';
import type { VmCopySchedule } from '@fbrx/shared';
import { MemoryVmDisks, VM_BLOCK, VmMirror, holes, nextCopyAt, overlap, withCopyHolds, type VmStore } from '../src/ha/vms';

const mirrors: VmMirror[] = [];
afterEach(() => {
  for (const m of mirrors.splice(0)) m.stop();
});

const memoryStore = (): VmStore & { data: Map<string, string> } => {
  const data = new Map<string, string>();
  return { data, get: <T>(k: string) => (data.has(k) ? (JSON.parse(data.get(k)!) as T) : null), put: (k, v) => void (v === null ? data.delete(k) : data.set(k, JSON.stringify(v))) };
};

const ID = '0f8fad5b-d9cb-469f-a165-70867728950e';
const MB = 1024 * 1024;

/** Two servers: the active one sends straight into the standby's mirror (as over the pair's link). */
function pair(o: { standbyRole?: boolean; schedule?: VmCopySchedule } = {}) {
  const src = new MemoryVmDisks();
  const dst = new MemoryVmDisks();
  const standbyStore = memoryStore();
  const log: string[] = [];
  let standby = new VmMirror({ source: null, target: o.standbyRole === false ? null : dst, store: standbyStore, send: async () => ({}), log: (_l, m) => log.push(m) });
  const sent: Array<{ kind: string; bytes: number }> = [];
  let downAfter: number | null = null;
  const active = new VmMirror({
    source: src,
    target: null,
    store: memoryStore(),
    intervalMs: 60_000,
    log: (_l, m) => log.push(m),
    schedule: o.schedule ? () => o.schedule! : undefined,
    send: async (p) => {
      const op = JSON.parse(JSON.stringify(p)) as { kind: string; data?: string };
      if (downAfter !== null && downAfter-- <= 0) throw new Error('the standby is away');
      sent.push({ kind: op.kind, bytes: op.data ? Buffer.from(op.data, 'base64').length : 0 });
      return standby.receive(op);
    },
  });
  mirrors.push(active, standby);
  return {
    src,
    dst,
    active,
    standby: () => standby,
    /** The standby starts again (on its saved records). */
    restartStandby: () => {
      standby = new VmMirror({ source: null, target: dst, store: standbyStore, send: async () => ({}), log: (_l, m) => log.push(m) });
      return standby;
    },
    sent,
    log,
    wrote: () => sent.filter((s) => s.kind === 'w').reduce((n, s) => n + s.bytes, 0),
    downAfter: (n: number | null) => void (downAfter = n),
    copy: (target = 'vda') => dst.copies.get(`web-${target}.qcow2`),
    disk: (target = 'vda') => src.vms.get(ID)!.data.get(target)!,
  };
}

const pattern = (n: number, byte: number) => Buffer.alloc(n, byte);

describe('High availability: virtual machines copied to the standby', () => {
  it('copies a running machine whole first, then only what changed, a few seconds behind', async () => {
    const p = pair();
    p.src.addVm({ id: ID, name: 'web', running: true, disks: [{ target: 'vda', size: 64 * MB }] });
    p.src.write(ID, 'vda', 0, pattern(3 * MB, 1));
    p.src.write(ID, 'vda', 40 * MB, pattern(4096, 2));
    p.active.setActive(true);
    expect(await p.active.flush(5000)).toBe(true);
    expect(p.copy()!.equals(p.disk())).toBe(true);
    // Only the areas holding data went (64 KiB areas: 3 MiB and one area of 64 KiB).
    expect(p.wrote()).toBe(3 * MB + 64 * 1024);
    expect(p.active.view()).toMatchObject({ name: 'vms', state: 'caught-up', behind: 0 });
    // Its definition is on the standby too, with the checkpoint it matches.
    const c = p.standby().copies()[ID]!;
    expect(c).toMatchObject({ name: 'web', running: true, applying: null });
    expect(c.round).toMatch(/^fbrx-ha-\d+$/);
    expect(c.disks).toEqual([{ target: 'vda', rel: 'web-vda.qcow2', size: 64 * MB, complete: true }]);

    // A change: only it goes, and the older checkpoint is gone (one is kept, to go on from).
    const before = p.wrote();
    p.src.write(ID, 'vda', 10 * MB + 5, Buffer.from('hello'));
    expect(await p.active.flush(5000)).toBe(true);
    expect(p.wrote() - before).toBe(64 * 1024);
    expect(p.copy()!.equals(p.disk())).toBe(true);
    expect(await p.src.checkpoints({ id: ID } as never)).toHaveLength(1);
    expect(p.standby().copies()[ID]!.round).toBe((await p.src.checkpoints({ id: ID } as never))[0]);
    // The standby says how current its copy is.
    expect(p.standby().view().currentAt).toBe(c.currentAt === p.standby().copies()[ID]!.currentAt ? c.currentAt : p.standby().copies()[ID]!.currentAt);
  });

  it('keeps the standby’s copy as it was when a round is cut off, and goes on from where it was', async () => {
    const p = pair();
    p.src.addVm({ id: ID, name: 'web', running: true, disks: [{ target: 'vda', size: 32 * MB }] });
    p.src.write(ID, 'vda', 0, pattern(MB, 7));
    p.active.setActive(true);
    expect(await p.active.flush(5000)).toBe(true);
    const good = Buffer.from(p.copy()!);

    // Two changes far apart; the link drops after the first is sent.
    p.src.write(ID, 'vda', 4 * MB, pattern(64 * 1024, 8));
    p.src.write(ID, 'vda', 20 * MB, pattern(64 * 1024, 9));
    p.downAfter(3);
    expect(await p.active.flush(600)).toBe(false);
    // Half a round is never applied: the copy is the machine as it was at the end of the last whole round.
    expect(p.copy()!.equals(good)).toBe(true);
    expect(p.active.caughtUp()).toBe(false);

    // Back: what changed since the checkpoint the standby has goes, both changes (the checkpoint made for the round
    // that failed is gone on from too).
    p.downAfter(null);
    const before = p.wrote();
    expect(await p.active.flush(5000)).toBe(true);
    expect(p.wrote() - before).toBe(2 * 64 * 1024);
    expect(p.copy()!.equals(p.disk())).toBe(true);
    // The stage of the round cut off went with the next round.
    expect(p.dst.stages.size).toBe(0);
  });

  it('applies a round again when the standby stopped while applying it', async () => {
    const p = pair();
    p.src.addVm({ id: ID, name: 'web', running: true, disks: [{ target: 'vda', size: 16 * MB }] });
    p.src.write(ID, 'vda', 0, pattern(MB, 1));
    p.active.setActive(true);
    expect(await p.active.flush(5000)).toBe(true);
    p.src.write(ID, 'vda', 8 * MB, pattern(64 * 1024, 5));
    // The standby stops just after noting it is applying the round.
    const apply = p.dst.apply.bind(p.dst);
    let once = true;
    p.dst.apply = async (d) => {
      if (once) {
        once = false;
        throw new Error('the server stopped');
      }
      return apply(d);
    };
    expect(await p.active.flush(50)).toBe(false);
    expect(p.standby().copies()[ID]!.applying).not.toBeNull();
    // Started again: the round is applied (the stage was whole), and the copy is the machine at the end of it.
    const again = p.restartStandby();
    await again.recover();
    expect(again.copies()[ID]!.applying).toBeNull();
    expect(p.copy()!.equals(p.disk())).toBe(true);
    expect(p.dst.stages.size).toBe(0);
  });

  it('finishes applying a round before the next one, when applying it failed', async () => {
    const p = pair();
    p.src.addVm({ id: ID, name: 'web', running: true, disks: [{ target: 'vda', size: 16 * MB }] });
    p.active.setActive(true);
    expect(await p.active.flush(5000)).toBe(true);
    p.src.write(ID, 'vda', 2 * MB, pattern(64 * 1024, 5));
    const apply = p.dst.apply.bind(p.dst);
    let once = true;
    p.dst.apply = async (d) => {
      if (once) {
        once = false;
        throw new Error('the drive was busy');
      }
      return apply(d);
    };
    expect(await p.active.flush(5000)).toBe(true);
    expect(p.standby().copies()[ID]!.applying).toBeNull();
    expect(p.copy()!.equals(p.disk())).toBe(true);
  });

  it('copies a stopped machine as it was left, once, and again only when its disks change', async () => {
    const p = pair();
    p.src.addVm({ id: ID, name: 'web', running: false, disks: [{ target: 'vda', size: 8 * MB }] });
    p.src.write(ID, 'vda', MB, pattern(MB, 3));
    p.active.setActive(true);
    expect(await p.active.flush(5000)).toBe(true);
    expect(p.copy()!.equals(p.disk())).toBe(true);
    const before = p.sent.length;
    expect(await p.active.flush(5000)).toBe(true);
    // Nothing more went but the question of what the standby has.
    expect(p.sent.slice(before).map((s) => s.kind)).toEqual(['state']);
    // Started, written to, stopped: copied again.
    p.src.vms.get(ID)!.running = true;
    expect(await p.active.flush(5000)).toBe(true);
    p.src.write(ID, 'vda', 6 * MB, pattern(4096, 4));
    p.src.vms.get(ID)!.running = false;
    expect(await p.active.flush(5000)).toBe(true);
    expect(p.copy()!.equals(p.disk())).toBe(true);
    expect(p.standby().copies()[ID]!.running).toBe(false);
  });

  it('compares a stopped machine whole when what changed since its checkpoint cannot be read', async () => {
    const p = pair();
    p.src.addVm({ id: ID, name: 'web', running: true, disks: [{ target: 'vda', size: 8 * MB }] });
    p.src.write(ID, 'vda', 0, pattern(MB, 1));
    p.active.setActive(true);
    expect(await p.active.flush(5000)).toBe(true);
    p.src.vms.get(ID)!.running = false;
    p.src.write(ID, 'vda', 5 * MB, pattern(4096, 6));
    p.src.failOfflineSince = true;
    expect(await p.active.flush(5000)).toBe(true);
    expect(p.copy()!.equals(p.disk())).toBe(true);
    expect(p.log.some((m) => /could not be read .*comparing its disks whole/.test(m))).toBe(true);
  });

  it('compares the whole disk after the checkpoints were dropped (going back to a snapshot), and sends only what differs', async () => {
    const p = pair();
    p.src.addVm({ id: ID, name: 'web', running: true, disks: [{ target: 'vda', size: 32 * MB }] });
    p.src.write(ID, 'vda', 0, pattern(8 * MB, 1));
    p.active.setActive(true);
    expect(await p.active.flush(5000)).toBe(true);
    // Going back to a snapshot: FBRX's checkpoints go first, then the disk changes underneath (no bitmap sees it).
    await p.active.hold(
      ID,
      async () => {
        p.disk().fill(6, 2 * MB, 2 * MB + 100);
        p.disk().fill(0, 7 * MB, 8 * MB);
      },
      { dropCheckpoints: true },
    );
    expect(await p.src.checkpoints({ id: ID } as never)).toEqual([]);
    const before = p.wrote();
    expect(await p.active.flush(5000)).toBe(true);
    // One block of 1 MiB differed with data; the one now empty was cleared, not sent.
    expect(p.wrote() - before).toBe(VM_BLOCK);
    expect(p.copy()!.equals(p.disk())).toBe(true);
  });

  it('starts over with the whole disk when a checkpoint cannot be gone on from (after a crash)', async () => {
    const p = pair();
    p.src.addVm({ id: ID, name: 'web', running: true, disks: [{ target: 'vda', size: 16 * MB }] });
    p.src.write(ID, 'vda', 0, pattern(2 * MB, 1));
    p.active.setActive(true);
    expect(await p.active.flush(5000)).toBe(true);
    p.src.write(ID, 'vda', 5 * MB, pattern(64 * 1024, 2));
    p.src.failSince = true;
    expect(await p.active.flush(50)).toBe(false);
    expect(p.active.view().state).not.toBe('caught-up');
    expect(await p.active.flush(5000)).toBe(true);
    expect(p.copy()!.equals(p.disk())).toBe(true);
  });

  it('grows the copy with the disk, and drops the copy of a machine deleted on the active server', async () => {
    const p = pair();
    p.src.addVm({ id: ID, name: 'web', running: true, disks: [{ target: 'vda', size: 8 * MB }] });
    p.src.write(ID, 'vda', 0, pattern(MB, 1));
    p.active.setActive(true);
    expect(await p.active.flush(5000)).toBe(true);
    // Grown to 12 MiB, written at the end: still only the change goes.
    const vm = p.src.vms.get(ID)!;
    const grown = Buffer.alloc(12 * MB);
    vm.data.get('vda')!.copy(grown);
    vm.data.set('vda', grown);
    vm.disks[0]!.size = 12 * MB;
    p.src.write(ID, 'vda', 11 * MB, pattern(4096, 9));
    const before = p.wrote();
    expect(await p.active.flush(5000)).toBe(true);
    expect(p.wrote() - before).toBe(64 * 1024);
    expect(p.copy()!.length).toBe(12 * MB);
    expect(p.copy()!.equals(p.disk())).toBe(true);
    // Deleted here: its copy goes from the standby.
    p.src.vms.delete(ID);
    expect(await p.active.flush(5000)).toBe(true);
    expect(p.copy()).toBeUndefined();
    expect(p.standby().copies()[ID]).toBeUndefined();
  });

  it('says on the page which machine cannot be copied, and why', async () => {
    const p = pair();
    p.src.addVm({ id: ID, name: 'web', running: true, disks: [{ target: 'vda', size: 8 * MB }] });
    p.src.vms.get(ID)!.disks[0]!.format = 'raw';
    p.active.setActive(true);
    expect(await p.active.flush(300)).toBe(false);
    expect(p.active.view()).toMatchObject({ state: 'copying', behind: 1, problems: ['web: only qcow2 disks can be copied while running (vda is not)'] });
  });

  it('shows the machines as not copied while the standby has no virtual machine role', async () => {
    const p = pair({ standbyRole: false });
    p.src.addVm({ id: ID, name: 'web', running: true, disks: [{ target: 'vda', size: 8 * MB }] });
    p.active.setActive(true);
    await p.active.flush(300);
    expect(p.active.view().state).toBe('absent');
    expect(p.active.caughtUp()).toBe(true);
  });

  it('holds a machine’s copy for FBRX’s own snapshots, dropping the checkpoints where QEMU cannot keep them', async () => {
    const p = pair();
    p.src.addVm({ id: ID, name: 'web', running: true, disks: [{ target: 'vda', size: 8 * MB }] });
    p.active.setActive(true);
    expect(await p.active.flush(5000)).toBe(true);
    const calls: string[] = [];
    let firmware = 'bios';
    const hv = {
      getVm: async (id: string) => ({ id: id === 'web' ? ID : id, firmware }),
      createSnapshot: async (id: string, name: string) => void calls.push(`create ${id} ${name} (${(await p.src.checkpoints({ id: ID } as never)).length} checkpoints)`),
      revertSnapshot: async (id: string, name: string) => void calls.push(`revert ${id} ${name} (${(await p.src.checkpoints({ id: ID } as never)).length} checkpoints)`),
      power: async () => void calls.push('power'),
    };
    const held = withCopyHolds(hv, () => p.active);
    // Taking a snapshot of a running BIOS machine keeps them; going back to one drops them first.
    await held.createSnapshot('web', 's1');
    await held.revertSnapshot('web', 's1');
    // A UEFI machine's snapshots are taken while off, beside its disk: they go first there too.
    firmware = 'uefi';
    await p.active.flush(5000);
    await held.createSnapshot('web', 's2');
    await held.power();
    expect(calls).toEqual(['create web s1 (1 checkpoints)', 'revert web s1 (0 checkpoints)', 'create web s2 (0 checkpoints)', 'power']);
  });

  it('sends a machine’s UEFI settings and TPM state with it, again only when they change', async () => {
    const src = new MemoryVmDisks();
    const dst = new MemoryVmDisks();
    const files = new Map<string, Buffer>([['/nvram/web_VARS.fd', Buffer.from('vars-1')], ['/swtpm/web/tpm2-00.permall', Buffer.from('tpm-1')]]);
    const got: Array<[string, string]> = [];
    (dst as unknown as { writeFile: (c: { name: string }, which: string, data: Buffer) => Promise<void> }).writeFile = async (c, which, data) => void got.push([which, data.toString()]);
    const standby = new VmMirror({ source: null, target: dst, store: memoryStore(), send: async () => ({}), log: () => undefined });
    const active = new VmMirror({ source: src, target: null, store: memoryStore(), intervalMs: 60_000, send: async (p) => standby.receive(JSON.parse(JSON.stringify(p))), log: () => undefined, readFile: async (path) => ({ data: files.get(path)!, stamp: files.get(path)!.toString() }) });
    mirrors.push(active, standby);
    src.addVm({ id: ID, name: 'web', running: true, disks: [{ target: 'vda', size: 8 * MB }] });
    const list = src.list.bind(src);
    src.list = async () => (await list()).map((v) => ({ ...v, files: [{ which: 'nvram' as const, path: '/nvram/web_VARS.fd' }, { which: 'tpm' as const, path: '/swtpm/web/tpm2-00.permall' }] }));
    active.setActive(true);
    expect(await active.flush(5000)).toBe(true);
    expect(got).toEqual([['nvram', 'vars-1'], ['tpm', 'tpm-1']]);
    expect(await active.flush(5000)).toBe(true);
    expect(got).toHaveLength(2);
    files.set('/swtpm/web/tpm2-00.permall', Buffer.from('tpm-2'));
    expect(await active.flush(5000)).toBe(true);
    expect(got.at(-1)).toEqual(['tpm', 'tpm-2']);
  });

  it('copies running machines on a schedule, and everything at once for a switchover', async () => {
    const p = pair({ schedule: { mode: 'every', everyMin: 60, times: [], days: [] } });
    p.src.addVm({ id: ID, name: 'web', running: true, disks: [{ target: 'vda', size: 8 * MB }] });
    p.src.write(ID, 'vda', 0, pattern(MB, 1));
    const tick = () => (p.active as unknown as { tick(): Promise<void> }).tick();
    p.active.setActive(true);
    await tick();
    // The first round goes at once: the standby needs a copy.
    expect(p.copy()!.equals(p.disk())).toBe(true);
    // A change waits for the next round, and the copy is not "behind" meanwhile.
    p.src.write(ID, 'vda', 2 * MB, Buffer.from('later'));
    await tick();
    expect(p.copy()!.equals(p.disk())).toBe(false);
    expect(p.active.view()).toMatchObject({ state: 'caught-up', behind: 0, note: expect.stringMatching(/^Running machines are copied every hour; the next round (on \w+ )?at \d\d:\d\d\.$/) });
    expect(p.active.caughtUp()).toBe(true);
    // A switchover sends it now, whatever the schedule.
    expect(await p.active.flush(5000)).toBe(true);
    expect(p.copy()!.equals(p.disk())).toBe(true);
    p.src.write(ID, 'vda', 3 * MB, Buffer.from('again'));
    await tick();
    expect(p.copy()!.equals(p.disk())).toBe(false);
    // Its hour is up: the next pass copies it.
    (p.active as unknown as { sent(): Record<string, { at?: number }> }).sent()[ID]!.at = Date.now() - 61 * 60_000;
    await tick();
    expect(p.copy()!.equals(p.disk())).toBe(true);
    // A machine that is off goes as it was left, whatever the schedule.
    p.src.write(ID, 'vda', 4 * MB, Buffer.from('shut down'));
    p.src.vms.get(ID)!.running = false;
    await tick();
    expect(p.copy()!.equals(p.disk())).toBe(true);
  });

  it('works out when a scheduled round is due', () => {
    const at = (d: number, h: number, m = 0) => new Date(2026, 10, d, h, m).getTime();
    const every: VmCopySchedule = { mode: 'every', everyMin: 15, times: [], days: [] };
    expect(nextCopyAt({ ...every, mode: 'continuous' }, at(30, 9))).toBeNull();
    expect(nextCopyAt(every, null, at(30, 9))).toBe(at(30, 9));
    expect(nextCopyAt(every, at(30, 9))).toBe(at(30, 9, 15));
    // 30 November 2026 is a Monday: at 02:00 and 13:00 on weekdays.
    const times: VmCopySchedule = { mode: 'times', everyMin: 15, times: ['13:00', '02:00'], days: [1, 2, 3, 4, 5] };
    expect(nextCopyAt(times, at(30, 9))).toBe(at(30, 13));
    // At 13:00 itself: the next is Tuesday 1 December at 02:00.
    expect(nextCopyAt(times, at(30, 13))).toBe(new Date(2026, 11, 1, 2).getTime());
    // Friday after 13:00: next Monday at 02:00.
    expect(nextCopyAt(times, new Date(2026, 11, 4, 14).getTime())).toBe(new Date(2026, 11, 7, 2).getTime());
  });

  it('works out the areas to clear', () => {
    expect(holes([{ start: 10, length: 5 }, { start: 0, length: 2 }], 20)).toEqual([{ start: 2, length: 8 }, { start: 15, length: 5 }]);
    expect(overlap([{ start: 0, length: 10 }, { start: 20, length: 10 }], [{ start: 5, length: 20 }])).toEqual([{ start: 5, length: 5 }, { start: 20, length: 5 }]);
  });
});
