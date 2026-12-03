import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Runner } from '../files/system';

/**
 * A cable straight between the two servers of a pair (from Sam's cutover spec, 2.7.0): plug one into a free port on
 * each and the two find it by themselves, with no addresses to type, then copy over it instead of the network.
 *
 * They agree over the network they already share. Each lists its free ports with a cable in (physical, in no bridge or
 * bond, with no IPv4 address and not set up in /etc/network/interfaces); the primary puts the pair's cable address on
 * one of its ports, asks the standby to put its own on one of its ports, and tries to reach it there; the first pair
 * of ports that answers is the cable. With one free port on each side (the usual case) that is the first try. The two
 * addresses are a /30 of the link-local range picked from the pair's id, so nothing else on a network uses them, and
 * they live only on that port (put back after a restart, taken off when the pair ends).
 */

/** A free port of this server. */
export interface CablePort {
  name: string;
  mac: string;
  /** A cable is in and the other end is on. */
  carrier: boolean;
  speedMbps: number | null;
}

export interface CablePorts {
  /** This server's free ports, brought up so that a cable in one shows. */
  free(): Promise<CablePort[]>;
  /** Puts the pair's cable address (with its size) on this port, and off every other. */
  assign(port: string, cidr: string): Promise<void>;
  /** Takes the pair's cable address off wherever it is. */
  clear(cidr: string): Promise<void>;
  /** Where to reach the partner's cable address from here (null: it cannot be reached that way now). */
  route(address: string): string | null;
}

/** The pair's two addresses on the cable: a /30 of 169.254.0.0/16 picked from the pair's id (the primary's first). */
export function cableAddresses(pairId: string): { primary: string; standby: string; prefix: number } {
  const h = createHash('sha256').update(pairId).digest();
  // 169.254.0.x and 169.254.255.x are reserved (RFC 3927); 169.254.169.x holds the cloud metadata address.
  let third = 1 + (h[0]! % 253);
  if (third === 169) third = 170;
  const base = 4 * (h[1]! % 64);
  return { primary: `169.254.${third}.${base + 1}`, standby: `169.254.${third}.${base + 2}`, prefix: 30 };
}

/** The ports /etc/network/interfaces (and its folder) sets up: never free. */
export function configuredPorts(files: string[]): Set<string> {
  const names = new Set<string>();
  for (const text of files)
    for (const line of text.split('\n')) {
      const m = /^\s*(?:auto|allow-[\w-]+|iface)\s+(.+)$/.exec(line);
      if (!m) continue;
      const words = m[1]!.trim().split(/\s+/);
      // iface NAME inet ...: only the name; auto and allow- lines can name several.
      for (const w of /^\s*iface\b/.test(line) ? words.slice(0, 1) : words) names.add(w.split(':')[0]!);
    }
  // The ports of a bridge or a bond set up there.
  for (const text of files) for (const m of text.matchAll(/^\s*(?:bridge[-_]ports|bond[-_]slaves)\s+(.+)$/gm)) for (const w of m[1]!.trim().split(/\s+/)) names.add(w);
  return names;
}

interface IpLink {
  ifname: string;
  link_type?: string;
  address?: string;
  flags?: string[];
  master?: string;
  linkinfo?: { info_kind?: string };
}

interface IpAddr {
  ifname: string;
  addr_info?: Array<{ family?: string; local: string; prefixlen: number }>;
}

/** The free ports of a Debian server, through iproute2. */
export class LinuxCablePorts implements CablePorts {
  constructor(
    private readonly o: {
      run: Runner;
      /** The interfaces files' text (tests: none). */
      interfacesFiles?: () => string[];
      /** Counts veth pairs as ports (the network-namespace test's cable is one). */
      veth?: boolean;
      log: (level: 'info' | 'warn' | 'error', msg: string) => void;
    },
  ) {}

  private async json<T>(args: string[]): Promise<T> {
    const r = await this.o.run('ip', args, { timeoutMs: 10_000 });
    if (r.code !== 0) throw new Error(`ip ${args.join(' ')}: ${r.err.trim() || `ended with ${r.code}`}`);
    return JSON.parse(r.out || '[]') as T;
  }

  private files(): string[] {
    if (this.o.interfacesFiles) return this.o.interfacesFiles();
    const read = (f: string) => {
      try {
        return readFileSync(f, 'utf8');
      } catch {
        return '';
      }
    };
    let more: string[] = [];
    try {
      more = readdirSync('/etc/network/interfaces.d').map((f) => read(join('/etc/network/interfaces.d', f)));
    } catch {
      /* none */
    }
    return [read('/etc/network/interfaces'), ...more];
  }

  async free(): Promise<CablePort[]> {
    const links = await this.json<IpLink[]>(['-j', '-d', 'link', 'show']);
    const addrs = await this.json<IpAddr[]>(['-j', '-4', 'addr', 'show']);
    const configured = configuredPorts(this.files());
    const out: CablePort[] = [];
    for (const l of links) {
      const name = l.ifname;
      if (name === 'lo' || l.link_type !== 'ether' || l.master || name.startsWith('fbrx') || /^(wl|ww)/.test(name)) continue;
      const kind = l.linkinfo?.info_kind;
      // Physical ports only: no bridge, bond, VLAN, macvlan, tunnel or virtual machine's tap.
      if (kind && !(this.o.veth && kind === 'veth')) continue;
      if (configured.has(name)) continue;
      // An address of its own (other than a link-local one, the pair's among them) means it is in use.
      if ((addrs.find((a) => a.ifname === name)?.addr_info ?? []).some((a) => !a.local.startsWith('169.254.'))) continue;
      if (!l.flags?.includes('UP')) await this.o.run('ip', ['link', 'set', 'dev', name, 'up'], { timeoutMs: 10_000 });
      const speed = Number.parseInt((await this.o.run('cat', [`/sys/class/net/${name}/speed`], { timeoutMs: 5000 })).out, 10);
      out.push({ name, mac: l.address ?? '', carrier: !!l.flags?.includes('LOWER_UP'), speedMbps: Number.isFinite(speed) && speed > 0 ? speed : null });
    }
    return out;
  }

  /** Where the address is now. */
  private async holders(ip: string): Promise<string[]> {
    const addrs = await this.json<IpAddr[]>(['-j', '-4', 'addr', 'show']);
    return addrs.filter((a) => (a.addr_info ?? []).some((x) => x.local === ip)).map((a) => a.ifname);
  }

  async assign(port: string, cidr: string): Promise<void> {
    if (!/^[A-Za-z0-9._-]{1,15}$/.test(port)) throw new Error('That is not a network port');
    const ip = cidr.split('/')[0]!;
    for (const other of await this.holders(ip)) if (other !== port) await this.o.run('ip', ['addr', 'del', cidr, 'dev', other], { timeoutMs: 10_000 });
    const r = await this.o.run('ip', ['addr', 'replace', cidr, 'dev', port], { timeoutMs: 10_000 });
    if (r.code !== 0) throw new Error(`The cable address did not go on ${port}: ${r.err.trim()}`);
    await this.o.run('ip', ['link', 'set', 'dev', port, 'up'], { timeoutMs: 10_000 });
  }

  async clear(cidr: string): Promise<void> {
    for (const port of await this.holders(cidr.split('/')[0]!)) await this.o.run('ip', ['addr', 'del', cidr, 'dev', port], { timeoutMs: 10_000 });
  }

  route(address: string): string {
    return address;
  }
}

/** For development and tests: the two servers' ports in memory, and which of them a pretend cable joins. */
export class CableWire {
  /** Joined ports, as server:port. */
  joined: Array<[string, string]> = [];
  /** The cable address on each server:port. */
  readonly assigned = new Map<string, string>();
  join(a: string, b: string) {
    this.joined.push([a, b]);
  }
}

export class SimulatedCablePorts implements CablePorts {
  constructor(private readonly o: { server: string; wire: CableWire; ports: CablePort[] }) {}

  async free(): Promise<CablePort[]> {
    return this.o.ports.map((p) => ({ ...p }));
  }

  async assign(port: string, cidr: string): Promise<void> {
    await this.clear(cidr);
    this.o.wire.assigned.set(`${this.o.server}:${port}`, cidr);
  }

  async clear(cidr: string): Promise<void> {
    for (const [k, v] of [...this.o.wire.assigned]) if (k.startsWith(`${this.o.server}:`) && v === cidr) this.o.wire.assigned.delete(k);
  }

  /** Reachable when the port holding the address is joined to one of this server's ports holding an address too. */
  route(address: string): string | null {
    const w = this.o.wire;
    const at = [...w.assigned].find(([k, v]) => v.split('/')[0] === address && !k.startsWith(`${this.o.server}:`))?.[0];
    if (!at) return null;
    const mine = [...w.assigned.keys()].filter((k) => k.startsWith(`${this.o.server}:`));
    return w.joined.some(([a, b]) => (a === at && mine.includes(b)) || (b === at && mine.includes(a))) ? '127.0.0.1' : null;
  }
}
