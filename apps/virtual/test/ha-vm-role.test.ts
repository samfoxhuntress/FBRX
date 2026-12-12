import { afterEach, describe, expect, it } from 'vitest';
import { copyDefinition, startOrderOf, VmRole, withPairAutostart, withStartOrder, type VmHost } from '../src/ha/vm-role';
import { MemoryVmDisks, VmMirror, type VmCopy, type VmStore } from '../src/ha/vms';

const memoryStore = (): VmStore & { data: Map<string, string> } => {
  const data = new Map<string, string>();
  return { data, get: <T>(k: string) => (data.has(k) ? (JSON.parse(data.get(k)!) as T) : null), put: (k, v) => void data.set(k, JSON.stringify(v)) };
};

const MB = 1024 * 1024;
const uuid = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const xmlOf = (n: number, name: string, extra = '') => `<domain type='kvm'><name>${name}</name><uuid>${uuid(n)}</uuid>${extra}<devices><disk type='file' device='disk'><driver name='qemu' type='qcow2'/><source file='/var/lib/fbrx/images/${name}.s1'/><backingStore type='file'><format type='qcow2'/><source file='/var/lib/fbrx/images/${name}.qcow2'/><backingStore/></backingStore><target dev='vda' bus='virtio'/></disk><disk type='file' device='cdrom'><source file='/isos/x.iso'/><target dev='sda' bus='sata'/></disk></devices></domain>`;

/** The machines libvirt has, in memory. */
class FakeHost implements VmHost {
  vms = new Map<string, { id: string; name: string; running: boolean; autostart: boolean; xml: string }>();
  started: string[] = [];
  async list() {
    return [...this.vms.values()].map((v) => ({ ...v }));
  }
  async define(xml: string) {
    const id = /<uuid>([^<]+)</.exec(xml)![1]!;
    const was = this.vms.get(id);
    this.vms.set(id, { id, name: /<name>([^<]+)</.exec(xml)![1]!, running: was?.running ?? false, autostart: was?.autostart ?? false, xml });
  }
  async start(id: string) {
    this.vms.get(id)!.running = true;
    this.started.push(this.vms.get(id)!.name);
  }
  async shutdown(id: string) {
    this.vms.get(id)!.running = false;
    return true;
  }
  async destroy(id: string) {
    this.vms.get(id)!.running = false;
  }
  async setAutostart(id: string, on: boolean) {
    this.vms.get(id)!.autostart = on;
  }
}

const roles: VmRole[] = [];
const mirrors: VmMirror[] = [];
afterEach(() => {
  for (const r of roles.splice(0)) r.stop();
  for (const m of mirrors.splice(0)) m.stop();
});

/** The standby, with copies already received. */
function standby(copies: VmCopy[], o: { servedAt?: number } = {}) {
  const store = memoryStore();
  store.put('ha.vms.copies', Object.fromEntries(copies.map((c) => [c.id, c])));
  if (o.servedAt) store.put('ha.vms.served', o.servedAt);
  const disks = new MemoryVmDisks();
  const mirror = new VmMirror({ source: null, target: disks, store, send: async () => ({}), log: () => undefined });
  const host = new FakeHost();
  const state = { paired: true, serving: false, standby: true };
  const role = new VmRole({ mirror, host, path: (d) => `/srv/images/${d.rel}`, store, paired: () => state.paired, serving: () => state.serving, standby: () => state.standby, partner: () => 'srv-1', log: () => undefined });
  roles.push(role);
  mirrors.push(mirror);
  return { role, host, store, state, mirror };
}

const copy = (n: number, name: string, o: Partial<VmCopy> & { extra?: string } = {}): VmCopy => ({
  id: uuid(n),
  name,
  xml: xmlOf(n, name, o.extra ?? ''),
  autostart: true,
  running: true,
  disks: [{ target: 'vda', rel: `${name}.qcow2`, size: 8 * MB, complete: true }],
  round: 'fbrx-ha-1',
  currentAt: new Date(Date.now() - 3000).toISOString(),
  applying: null,
  ...o,
});

describe('High availability: virtual machines on a takeover', () => {
  it('puts the other server’s machines in place and starts those that ran there, in their start order', async () => {
    const s = standby([
      copy(1, 'web', { extra: withStartOrder('<metadata/>', 2, 0).replace('<metadata/>', '') }),
      copy(2, 'db', { xml: withStartOrder(xmlOf(2, 'db'), 1, 0) }),
      copy(3, 'idle', { running: false }),
      copy(4, 'app'),
    ]);
    const steps = await s.role.activate('srv-1 fell silent');
    // db (1) first, then the ones with no place in the order by name.
    expect(s.host.started).toEqual(['db', 'app', 'web']);
    expect(s.host.vms.get(uuid(3))!.running).toBe(false);
    expect(steps.map((x) => x.text)).toEqual(expect.arrayContaining(['idle is in place (it was off)', expect.stringMatching(/^Started db \(its disks as of \d\d:\d\d:\d\d\)$/)]));
    // Each points at this server's copy, a whole file of its own (the snapshot's chain stays on the other server).
    const xml = s.host.vms.get(uuid(1))!.xml;
    expect(xml).toContain("<source file='/srv/images/web.qcow2'/>");
    expect(xml).not.toContain('backingStore');
    expect(xml).toContain("<source file='/isos/x.iso'/>");
    // libvirt does not start them at boot; FBRX keeps their "start with the server".
    expect(s.host.vms.get(uuid(1))!.autostart).toBe(false);
    expect(s.role.autostartOf(uuid(1), false)).toBe(true);
  });

  it('leaves copies older than its own time serving (a quick restart of the server that serves)', async () => {
    const s = standby([copy(1, 'web')], { servedAt: Date.now() });
    await s.host.define(xmlOf(1, 'web'));
    s.store.put('ha.vms.autostart', { [uuid(1)]: true });
    const steps = await s.role.activate('Started again');
    // Its own machine starts as it is; the copy is not put over it.
    expect(s.host.vms.get(uuid(1))!.xml).toBe(xmlOf(1, 'web'));
    expect(steps.map((x) => x.text)).toEqual(['Started web (it starts with the server)']);
  });

  it('does not start a machine whose copy is not whole yet', async () => {
    const s = standby([copy(1, 'web', { disks: [{ target: 'vda', rel: 'web.qcow2', size: 8 * MB, complete: false }] })]);
    const steps = await s.role.activate('srv-1 fell silent');
    expect(s.host.started).toEqual([]);
    expect(steps.map((x) => x.text)).toEqual(['web was not started: its copy is not whole yet']);
  });

  it('keeps the machines running when the console restarts, and shuts them down on a standby', async () => {
    const s = standby([]);
    await s.host.define(xmlOf(1, 'web'));
    await s.host.start(uuid(1));
    s.state.standby = false;
    expect(await s.role.deactivate('Starting: waiting to hear the partner', { starting: true })).toEqual([]);
    expect(s.host.vms.get(uuid(1))!.running).toBe(true);
    // The other server serves: none runs here.
    s.state.standby = true;
    await s.role.tick();
    expect(s.host.vms.get(uuid(1))!.running).toBe(false);
  });

  it('moves "start with the server" from libvirt to the pair, and back when the pair ends', async () => {
    const s = standby([]);
    await s.host.define(xmlOf(1, 'web'));
    await s.host.setAutostart(uuid(1), true);
    s.state.serving = true;
    s.state.standby = false;
    await s.role.tick();
    expect(s.host.vms.get(uuid(1))!.autostart).toBe(false);
    expect(s.role.autostartOf(uuid(1), false)).toBe(true);
    // The console shows and changes the pair's.
    const hv = withPairAutostart(
      {
        listVms: async () => [{ id: uuid(1), autostart: s.host.vms.get(uuid(1))!.autostart }],
        getVm: async (id: string) => ({ id, autostart: s.host.vms.get(id)!.autostart }),
        updateVm: async (id: string, c: { autostart?: boolean }, _iso: string | null | undefined) => {
          if (c.autostart !== undefined) await s.host.setAutostart(id, c.autostart);
          return { id, autostart: s.host.vms.get(id)!.autostart };
        },
      },
      () => s.role,
    );
    expect((await hv.listVms())[0]!.autostart).toBe(true);
    expect((await hv.updateVm(uuid(1), { autostart: false }, undefined)).autostart).toBe(false);
    expect(s.host.vms.get(uuid(1))!.autostart).toBe(false);
    await hv.updateVm(uuid(1), { autostart: true }, undefined);
    expect(s.host.vms.get(uuid(1))!.autostart).toBe(false);
    // Unpaired: libvirt starts it at boot again.
    s.state.paired = false;
    await s.role.tick();
    expect(s.host.vms.get(uuid(1))!.autostart).toBe(true);
  });

  it('shuts the machines down on a switchover and sends each as it was left', async () => {
    const src = new MemoryVmDisks();
    const dst = new MemoryVmDisks();
    const store = memoryStore();
    const standbyMirror = new VmMirror({ source: null, target: dst, store: memoryStore(), send: async () => ({}), log: () => undefined });
    const active = new VmMirror({ source: src, target: null, store, intervalMs: 600_000, send: async (p) => standbyMirror.receive(JSON.parse(JSON.stringify(p))), log: () => undefined });
    mirrors.push(active, standbyMirror);
    src.addVm({ id: uuid(1), name: 'web', running: true, disks: [{ target: 'vda', size: 8 * MB }] });
    // libvirt's view of the same machines.
    const host: VmHost = {
      list: async () => [...src.vms.values()].map((v) => ({ id: v.id, name: v.name, running: v.running, autostart: false, xml: v.xml })),
      define: async () => undefined,
      start: async () => undefined,
      shutdown: async (id) => {
        // The guest writes on its way down.
        src.write(id, 'vda', 3 * MB, Buffer.alloc(4096, 0x5a));
        src.vms.get(id)!.running = false;
        return true;
      },
      destroy: async () => undefined,
      setAutostart: async () => undefined,
    };
    const role = new VmRole({ mirror: active, host, path: (d) => d.rel ?? '', store, paired: () => true, serving: () => false, standby: () => false, partner: () => 'srv-2', log: () => undefined });
    roles.push(role);
    active.setActive(true);
    src.write(uuid(1), 'vda', 0, Buffer.alloc(MB, 1));
    expect(await active.flush(5000)).toBe(true);
    // The pair's switchover: this server is no longer the active one, then its roles stop.
    active.setActive(false);
    const steps = await role.deactivate('Switching over to srv-2');
    expect(steps.map((x) => x.text)).toEqual(['Shut down web', 'Sent srv-2 each virtual machine as it was left']);
    expect(dst.copies.get('web-vda.qcow2')!.equals(src.vms.get(uuid(1))!.data.get('vda')!)).toBe(true);
    expect(standbyMirror.copies()[uuid(1)]!.running).toBe(false);
  });

  it('reads and writes the start order in a definition', () => {
    const x = withStartOrder(xmlOf(1, 'web'), 3, 20);
    expect(startOrderOf(x)).toEqual({ order: 3, delaySec: 20 });
    expect(startOrderOf(withStartOrder(x, 1, 0))).toEqual({ order: 1, delaySec: 0 });
    expect(startOrderOf(withStartOrder(x, null, 0))).toEqual({ order: null, delaySec: 0 });
    expect(copyDefinition(copy(1, 'web'), () => '/a,b/web.qcow2')).toContain("<driver name='qemu' type='qcow2'/><source file='/a,b/web.qcow2'/>");
  });
});
