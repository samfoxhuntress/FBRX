import { networkInterfaces, type NetworkInterfaceInfo } from 'node:os';
import { haMac } from '@fbrx/gate';
import { isIPv4, networkOf, parseCidr } from '@fbrx/shared';
import type { Runner } from '../files/system';

/**
 * The pair's own address: one address that is always on the server that serves, so computers reach the file shares
 * (and FBRX Command) at it whichever server that is. As FBRX Gate does with each network's gateway address, it lives on
 * a small link of its own (a macvlan on the port that is in its network) with a virtual MAC address from VRRP's range,
 * there only on the active server: devices' ARP caches stay right when it moves, and the link announces itself when it
 * comes up so switches learn where it is. The port then answers ARP only for its own addresses, so it never answers
 * for the pair's address with its own MAC.
 */
export const PAIR_LINK = 'fbrxpair';

/** Its slot among the pair's virtual MAC addresses, clear of the gate's (0 the internet port, then one per network). */
const MAC_SLOT = 200;

/** The pair's virtual MAC address for its address. */
export const pairMac = (vrid: number) => haMac(vrid, MAC_SLOT);

type Interfaces = NodeJS.Dict<NetworkInterfaceInfo[]>;

/** The links FBRX makes itself (the gateway links, this one): never a port to put the address on, nor this server's. */
const ours = (name: string) => name.startsWith('fbrx');

/**
 * Where the pair's address goes on this server (the port with an address of its own in the same network), or what is
 * wrong with it. `taken` holds addresses it must not be: the partner's, the gate's gateway addresses.
 */
export function placePairAddress(address: string, ifaces: Interfaces, taken: string[] = []): { port: string | null; problem: string | null } {
  const c = parseCidr(address);
  const ip = address.split('/')[0]!;
  if (!c || c.family !== 4 || !isIPv4(ip) || !address.includes('/')) return { port: null, problem: `${address} is not an IPv4 address with its size (like 192.168.1.20/24)` };
  if (c.prefix < 8 || c.prefix > 30) return { port: null, problem: `${address}: give its network's size, from /8 to /30 (most networks are /24)` };
  const net = networkOf(address);
  if (`${ip}/${c.prefix}` === net) return { port: null, problem: `${ip} is the network itself (${net}): give the pair an address in it` };
  if (taken.includes(ip)) return { port: null, problem: `${ip} is in use by the pair already (the other server, or a gateway address): give the pair an address of its own` };
  let port: string | null = null;
  for (const [name, list] of Object.entries(ifaces)) {
    if (ours(name)) continue;
    for (const a of list ?? []) {
      if (a.family !== 'IPv4' || a.internal || !a.cidr) continue;
      if (a.address === ip) return { port: null, problem: `${ip} is this server's own address (on ${name}): give the pair another one in ${net}` };
      if (!port && networkOf(a.cidr) === net) port = name;
    }
  }
  if (!port) return { port: null, problem: `No port of this server has an address in ${net}: give the pair an address in a network this server is on` };
  return { port, problem: null };
}

/** The commands that put the address on this server (after the old link, if any, is gone). */
export function pairAddressUp(port: string, address: string, mac: string): string[][] {
  // With slashes, sysctl takes a VLAN's name (eth0.10) as one part.
  const conf = (dev: string, key: string, value: string) => ['sysctl', '-w', `net/ipv4/conf/${dev}/${key}=${value}`];
  return [
    ['ip', 'link', 'add', 'link', port, 'name', PAIR_LINK, 'address', mac, 'type', 'macvlan', 'mode', 'bridge'],
    conf(port, 'arp_ignore', '1'),
    conf(port, 'arp_announce', '2'),
    // Announce the address as the link comes up (a gratuitous ARP), so switches and devices learn where it is now.
    conf(PAIR_LINK, 'arp_notify', '1'),
    // No route of its own: this server's own address on the port keeps carrying what it sends into the network (and
    // answers go out there; Debian's loose reverse-path check lets the requests in on this link, as for the gate's).
    ['ip', 'addr', 'replace', address, 'dev', PAIR_LINK, 'noprefixroute'],
    ['ip', 'link', 'set', 'dev', PAIR_LINK, 'up'],
  ];
}

export interface PairAddressOptions {
  /** Runs commands on this system; null pretends (development, demos, tests). */
  run: Runner | null;
  interfaces?: () => Interfaces;
  log: (level: 'info' | 'warn' | 'error', msg: string) => void;
}

/** Puts the pair's address on this server (the active one) or takes it off. */
export class PairAddress {
  /** The address on this server now, and its port. */
  private on: { address: string; port: string } | null = null;

  constructor(private readonly o: PairAddressOptions) {}

  private ifaces(): Interfaces {
    return (this.o.interfaces ?? networkInterfaces)();
  }

  status(address: string, taken: string[] = []): { address: string; here: boolean; port: string | null; problem: string | null } {
    const here = this.on?.address === address;
    const place = placePairAddress(address, this.ifaces(), taken);
    return { address, here, port: here ? this.on!.port : place.port, problem: here ? null : place.problem };
  }

  /** On this server (it serves): the steps, for the takeover's account. */
  async up(address: string, mac: string, taken: string[] = []): Promise<string[]> {
    const ip = address.split('/')[0];
    if (this.on?.address === address) return [`The pair's address ${ip} is here already`];
    if (this.on) await this.down();
    const { port, problem } = placePairAddress(address, this.ifaces(), taken);
    if (!port) return [`The pair's address ${ip} is not here: ${problem}`];
    if (this.o.run) {
      await this.o.run('ip', ['link', 'del', 'dev', PAIR_LINK]);
      for (const cmd of pairAddressUp(port, address, mac)) {
        const r = await this.o.run(cmd[0]!, cmd.slice(1));
        if (r.code !== 0) {
          await this.o.run('ip', ['link', 'del', 'dev', PAIR_LINK]);
          const why = (r.err || r.out).trim().slice(0, 200) || `failed (${r.code})`;
          this.o.log('warn', `High availability: the pair's address ${ip} did not come up on ${port}: ${cmd.join(' ')}: ${why}`);
          return [`The pair's address ${ip} did not come up on ${port} (${why})`];
        }
      }
    }
    this.on = { address, port };
    return [`The pair's address ${ip} moved here (on ${port}) and was announced`];
  }

  /** Off this server (it no longer serves, the pair ended, or the address changed). */
  async down(): Promise<string[]> {
    // Even when this process did not put it there (it restarted): the standby must never answer for it.
    if (this.o.run) await this.o.run('ip', ['link', 'del', 'dev', PAIR_LINK]);
    const was = this.on;
    this.on = null;
    return was ? [`The pair's address ${was.address.split('/')[0]} is off here`] : [];
  }
}
