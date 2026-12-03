import type { HaStep } from '@fbrx/shared';
import { startOrderOf } from '../drivers/xml';
import type { TargetDisk, VmCopy, VmMirror, VmStore } from './vms';

export { startOrderOf, withStartOrder } from '../drivers/xml';

/**
 * The virtual machines' half of a takeover: the server that starts serving puts in place each machine whose copy is
 * newer than its own time serving (the other server's work), and starts the machines that were running there, in
 * their start order; the server that stops serving shuts its machines down and sends each as it was left.
 *
 * In a pair libvirt does not start machines when a server boots (both could start the same machine); FBRX does, on the
 * server that serves. A machine's "start with the server" is kept by FBRX meanwhile, and given back to libvirt when
 * the pair ends, on the server that was serving.
 */

/** The machines on this server, through libvirt. */
export interface VmHost {
  list(): Promise<Array<{ id: string; name: string; running: boolean; autostart: boolean; xml: string }>>;
  define(xml: string): Promise<void>;
  start(id: string): Promise<void>;
  /** Asks it to shut down; true once it is off. */
  shutdown(id: string, timeoutMs: number): Promise<boolean>;
  destroy(id: string): Promise<void>;
  setAutostart(id: string, on: boolean): Promise<void>;
}

const SERVED_KEY = 'ha.vms.served';
const WISH_KEY = 'ha.vms.autostart';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/'/g, '&apos;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * A copied machine's definition, its disks pointing at this server's copies: each a whole qcow2 file (a snapshot's
 * overlay on the other server is not here, so neither is its backing chain).
 */
export function copyDefinition(c: VmCopy, path: (d: TargetDisk) => string): string {
  return c.xml.replace(/<disk\b[^>]*>[\s\S]*?<\/disk>/g, (block) => {
    if (!/device=['"]disk['"]/.test(block.slice(0, block.indexOf('>') + 1))) return block;
    const target = /<target\b[^>]*\bdev=['"]([^'"]+)['"]/.exec(block)?.[1];
    const d = c.disks.find((x) => x.target === target);
    if (!d) return block;
    let out = block;
    // The chain under it first, innermost out.
    for (let before = ''; before !== out; ) {
      before = out;
      out = out.replace(/\s*<backingStore\b[^>]*\/>/g, '').replace(/\s*<backingStore\b(?:(?!<backingStore\b)[\s\S])*?<\/backingStore>/, '');
    }
    out = out.replace(/<disk\b([^>]*)\btype=['"][^'"]*['"]/, "<disk$1type='file'");
    out = out.replace(/<source\b[^>]*?(\/?)>/, (_m, close: string) => `<source file='${esc(path({ vm: c.id, target: d.target, rel: d.rel }))}'${close}>`);
    out = /<driver\b[^>]*\btype=/.test(out) ? out.replace(/(<driver\b[^>]*\btype=)['"][^'"]*['"]/, "$1'qcow2'") : out.replace(/<driver\b/, "<driver type='qcow2'");
    return out;
  });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const clock = (iso: string) => new Date(iso).toISOString().slice(11, 19);

export class VmRole {
  private timer: NodeJS.Timeout | null = null;
  private busy = false;

  constructor(
    private readonly o: {
      mirror: VmMirror;
      host: VmHost;
      /** Where this server keeps a copy. */
      path: (d: TargetDisk) => string;
      store: VmStore;
      paired: () => boolean;
      serving: () => boolean;
      /** This server is the pair's standby (decided: not starting, not switching). */
      standby: () => boolean;
      partner: () => string | null;
      log: (level: 'info' | 'warn' | 'error', msg: string) => void;
      /** How long a machine has to shut down before it is turned off. */
      shutdownMs?: number;
      now?: () => number;
    },
  ) {}

  private now() {
    return this.o.now?.() ?? Date.now();
  }

  /** Keeps libvirt from starting machines in a pair, notes this server serving; every few seconds. */
  start(everyMs = 5000): void {
    this.timer = setInterval(() => void this.tick(), everyMs);
    this.timer.unref?.();
    void this.tick();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private wishes(): Record<string, boolean> {
    return this.o.store.get<Record<string, boolean>>(WISH_KEY) ?? {};
  }

  /** "Start with the server" for a machine: FBRX's own while paired, libvirt's otherwise. */
  autostartOf(id: string, libvirt: boolean): boolean {
    if (!this.o.paired()) return libvirt;
    return this.wishes()[id.toLowerCase()] ?? libvirt;
  }

  /** Sets "start with the server": while paired FBRX keeps it (libvirt stays off); false when libvirt should. */
  setAutostart(id: string, on: boolean): boolean {
    if (!this.o.paired()) return false;
    this.o.store.put(WISH_KEY, { ...this.wishes(), [id.toLowerCase()]: on });
    return true;
  }

  async tick(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      if (this.o.serving() && this.o.paired()) this.o.store.put(SERVED_KEY, this.now());
      const wishes = this.wishes();
      if (this.o.paired()) {
        // libvirt never starts a machine at boot here: the server that serves does.
        for (const vm of await this.o.host.list()) {
          if (!vm.autostart) continue;
          // Turned on here (FBRX keeps it off in a pair): someone meant it.
          if (this.o.serving()) wishes[vm.id.toLowerCase()] = true;
          await this.o.host.setAutostart(vm.id, false);
        }
        this.o.store.put(WISH_KEY, wishes);
        // A standby runs none (the other server runs them): one left running here, after a restart that the other
        // server took over meanwhile, is shut down.
        if (this.o.standby()) {
          for (const vm of (await this.o.host.list()).filter((v) => v.running)) {
            this.o.log('warn', `High availability: ${vm.name} was running on the standby; shutting it down (the other server serves it)`);
            if (!(await this.o.host.shutdown(vm.id, this.o.shutdownMs ?? 120_000).catch(() => false))) await this.o.host.destroy(vm.id).catch(() => undefined);
          }
        }
      } else if (Object.keys(wishes).length) {
        // The pair ended on the server that was serving: libvirt starts them at boot again.
        const here = new Set((await this.o.host.list()).map((v) => v.id.toLowerCase()));
        for (const [id, on] of Object.entries(wishes)) if (on && here.has(id)) await this.o.host.setAutostart(id, true).catch(() => undefined);
        this.o.store.put(WISH_KEY, {});
      }
    } catch (e) {
      this.o.log('warn', `High availability: the virtual machines' start settings were not checked (${(e as Error).message})`);
    } finally {
      this.busy = false;
    }
  }

  /** This server starts serving: the other server's machines put in place, and started in their order. */
  async activate(reason: string): Promise<HaStep[]> {
    const steps: HaStep[] = [];
    const at = (text: string) => steps.push({ at: new Date(this.now()).toISOString(), text });
    const servedAt = this.o.store.get<number>(SERVED_KEY) ?? 0;
    try {
      await this.o.mirror.settle();
    } catch (e) {
      at(`Virtual machines: the copies could not be settled (${(e as Error).message})`);
    }
    let here = await this.o.host.list().catch(() => null);
    if (!here) {
      at('Virtual machines: libvirt did not answer, so none were started');
      return steps;
    }
    const wishes = this.wishes();
    const plan: Array<{ id: string; name: string; xml: string; why: string }> = [];
    /** Put in place from a copy: as they were on the other server (one that was off stays off). */
    const placed = new Set<string>();
    const byId = new Map(here.map((v) => [v.id.toLowerCase(), v]));
    // The copies newer than this server's own time serving are the other server's work.
    for (const c of Object.values(this.o.mirror.copies())) {
      if (!c.currentAt || Date.parse(c.currentAt) <= servedAt) continue;
      const local = byId.get(c.id.toLowerCase());
      if (local?.running) {
        at(`${c.name} is already running here: its copy was left as it is`);
        continue;
      }
      if (!c.disks.length || c.disks.some((d) => !d.complete)) {
        at(`${c.name} was not started: its copy is not whole yet`);
        continue;
      }
      try {
        await this.o.host.define(copyDefinition(c, this.o.path));
        await this.o.host.setAutostart(c.id, false);
        wishes[c.id.toLowerCase()] = c.autostart;
        placed.add(c.id.toLowerCase());
      } catch (e) {
        at(`${c.name} could not be put in place (${(e as Error).message})`);
        continue;
      }
      if (c.running) plan.push({ id: c.id, name: c.name, xml: c.xml, why: `its disks as of ${clock(c.currentAt)}` });
      else at(`${c.name} is in place (it was off)`);
    }
    this.o.store.put(WISH_KEY, wishes);
    // And this server's own that start with it (after a restart, libvirt left them off).
    here = (await this.o.host.list().catch(() => here)) ?? [];
    for (const v of here) if (!v.running && wishes[v.id.toLowerCase()] && !placed.has(v.id.toLowerCase())) plan.push({ id: v.id, name: v.name, xml: v.xml, why: 'it starts with the server' });
    const ordered = plan.map((p) => ({ ...p, ...startOrderOf(p.xml) })).sort((a, b) => (a.order ?? Infinity) - (b.order ?? Infinity) || a.name.localeCompare(b.name));
    for (const p of ordered) {
      try {
        await this.o.host.start(p.id);
        at(`Started ${p.name} (${p.why})`);
        if (p.delaySec) await sleep(p.delaySec * 1000);
      } catch (e) {
        at(`${p.name} did not start (${(e as Error).message})`);
      }
    }
    if (this.o.paired()) this.o.store.put(SERVED_KEY, this.now());
    if (ordered.length) this.o.log('info', `High availability: ${reason}; started ${ordered.length} virtual machine${ordered.length === 1 ? '' : 's'}`);
    return steps;
  }

  /** This server stops serving: its machines shut down, and the other server gets each as it was left. */
  async deactivate(reason: string, o: { starting?: boolean } = {}): Promise<HaStep[]> {
    // Just started: the machines keep running while the pair decides (most often this server goes on serving); if the
    // other server serves, they are shut down then (above).
    if (o.starting) return [];
    const steps: HaStep[] = [];
    const at = (text: string) => steps.push({ at: new Date(this.now()).toISOString(), text });
    const running = (await this.o.host.list().catch(() => [])).filter((v) => v.running);
    const limit = this.o.shutdownMs ?? 120_000;
    await Promise.all(
      running.map(async (v) => {
        const off = await this.o.host.shutdown(v.id, limit).catch(() => false);
        if (off) return at(`Shut down ${v.name}`);
        await this.o.host.destroy(v.id).catch(() => undefined);
        at(`${v.name} did not shut down in ${Math.round(limit / 1000)} s: turned off`);
      }),
    );
    // The other server serves them now: their "start with the server" goes with their copies.
    if (this.o.paired()) {
      this.o.store.put(SERVED_KEY, this.now());
      if (running.length || Object.keys(this.wishes()).length) {
        const partner = this.o.partner() ?? 'the other server';
        const ok = await this.o.mirror.finalPass(5 * 60_000).catch(() => false);
        at(ok ? `Sent ${partner} each virtual machine as it was left` : `Not every virtual machine's last state reached ${partner}: it starts each from its last whole copy`);
      }
      this.o.store.put(WISH_KEY, {});
    }
    if (running.length) this.o.log('info', `High availability: ${reason}; shut down ${running.length} virtual machine${running.length === 1 ? '' : 's'}`);
    return steps;
  }
}

/** The hypervisor as the console sees it in a pair: "start with the server" is the pair's (libvirt's own stays off). */
export function withPairAutostart<
  H extends {
    listVms(): Promise<Array<{ id: string; autostart: boolean }>>;
    getVm(id: string): Promise<{ id: string; autostart: boolean }>;
    updateVm(id: string, changes: { autostart?: boolean }, iso: string | null | undefined): Promise<{ id: string; autostart: boolean }>;
  },
>(hv: H, role: () => VmRole | null): H {
  const mark = <T extends { id: string; autostart: boolean }>(v: T): T => {
    const r = role();
    return r ? { ...v, autostart: r.autostartOf(v.id, v.autostart) } : v;
  };
  const wrapped: Record<string, unknown> = {
    listVms: async () => (await hv.listVms()).map(mark),
    getVm: async (id: string) => mark(await hv.getVm(id)),
    updateVm: async (id: string, changes: { autostart?: boolean }, iso: string | null | undefined) => {
      const r = role();
      if (r && changes.autostart !== undefined) {
        const vm = await hv.getVm(id);
        if (r.setAutostart(vm.id, changes.autostart)) {
          const { autostart: _kept, ...rest } = changes;
          return mark(await hv.updateVm(id, rest, iso));
        }
      }
      return mark(await hv.updateVm(id, changes, iso));
    },
  };
  return new Proxy(hv, {
    get(t, p, r) {
      if (typeof p === 'string' && p in wrapped) return wrapped[p];
      const v = Reflect.get(t, p, r);
      return typeof v === 'function' ? v.bind(t) : v;
    },
  });
}
