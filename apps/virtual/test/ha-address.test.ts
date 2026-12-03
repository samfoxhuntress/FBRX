import type { NetworkInterfaceInfo } from 'node:os';
import { describe, expect, it } from 'vitest';
import { PAIR_LINK, PairAddress, pairAddressUp, pairMac, placePairAddress } from '../src/ha/address';

const v4 = (address: string, cidr: string): NetworkInterfaceInfo => ({ address, cidr, family: 'IPv4', internal: false, netmask: '255.255.255.0', mac: '52:54:00:12:34:56' });
const IFACES = {
  lo: [{ address: '127.0.0.1', cidr: '127.0.0.1/8', family: 'IPv4', internal: true, netmask: '255.0.0.0', mac: '00:00:00:00:00:00' } as NetworkInterfaceInfo],
  enp1s0: [v4('192.168.1.10', '192.168.1.10/24')],
  'enp2s0.20': [v4('10.20.0.10', '10.20.0.10/24')],
  // A gateway link of the gate (it holds an address in the network too): never the port.
  fbrxv0: [v4('10.20.0.1', '10.20.0.1/24')],
};

describe("High availability: the pair's own address", () => {
  it('goes on the port that is in its network, and is refused where it would clash', () => {
    expect(placePairAddress('192.168.1.20/24', IFACES)).toEqual({ port: 'enp1s0', problem: null });
    expect(placePairAddress('10.20.0.20/24', IFACES)).toEqual({ port: 'enp2s0.20', problem: null });
    expect(placePairAddress('192.168.1.20', IFACES).problem).toMatch(/with its size/);
    expect(placePairAddress('192.168.1.10/24', IFACES).problem).toMatch(/this server's own address/);
    expect(placePairAddress('192.168.1.0/24', IFACES).problem).toMatch(/the network itself/);
    expect(placePairAddress('172.16.0.5/24', IFACES).problem).toMatch(/No port of this server/);
    expect(placePairAddress('192.168.1.11/24', IFACES, ['192.168.1.11']).problem).toMatch(/in use by the pair/);
    expect(placePairAddress('fd00::5/64', IFACES).problem).toMatch(/IPv4/);
  });

  it('has a link of its own with a virtual MAC from VRRP’s range, announced, and no route of its own', () => {
    const mac = pairMac(7);
    expect(mac).toMatch(/^00:00:5e:00:01:[0-9a-f]{2}$/);
    // Clear of the gate's own (the internet port and the first networks).
    expect([0, 1, 2, 3, 4].map((slot) => `00:00:5e:00:01:${(((7 + slot - 1) % 255) + 1).toString(16).padStart(2, '0')}`)).not.toContain(mac);
    const plan = pairAddressUp('enp2s0.20', '10.20.0.20/24', mac);
    expect(plan[0]).toEqual(['ip', 'link', 'add', 'link', 'enp2s0.20', 'name', PAIR_LINK, 'address', mac, 'type', 'macvlan', 'mode', 'bridge']);
    expect(plan).toContainEqual(['sysctl', '-w', 'net/ipv4/conf/enp2s0.20/arp_ignore=1']);
    expect(plan).toContainEqual(['sysctl', '-w', `net/ipv4/conf/${PAIR_LINK}/arp_notify=1`]);
    expect(plan).toContainEqual(['ip', 'addr', 'replace', '10.20.0.20/24', 'dev', PAIR_LINK, 'noprefixroute']);
    expect(plan.at(-1)).toEqual(['ip', 'link', 'set', 'dev', PAIR_LINK, 'up']);
  });

  it('comes up on the server that serves and goes when it stops, or when the address changes', async () => {
    const ran: string[] = [];
    let fail: string | null = null;
    const a = new PairAddress({
      run: async (cmd, args) => {
        const line = [cmd, ...args].join(' ');
        ran.push(line);
        return fail && line.includes(fail) ? { code: 2, out: '', err: 'RTNETLINK answers: Operation not supported' } : { code: 0, out: '', err: '' };
      },
      interfaces: () => IFACES,
      log: () => undefined,
    });
    expect(await a.up('192.168.1.20/24', pairMac(7))).toEqual(["The pair's address 192.168.1.20 moved here (on enp1s0) and was announced"]);
    expect(ran[0]).toBe(`ip link del dev ${PAIR_LINK}`);
    expect(ran).toContain(`ip addr replace 192.168.1.20/24 dev ${PAIR_LINK} noprefixroute`);
    expect(a.status('192.168.1.20/24')).toEqual({ address: '192.168.1.20/24', here: true, port: 'enp1s0', problem: null });
    ran.length = 0;
    // A new address: the old one goes first.
    await a.up('192.168.1.21/24', pairMac(7));
    expect(ran[0]).toBe(`ip link del dev ${PAIR_LINK}`);
    expect(ran).toContain(`ip addr replace 192.168.1.21/24 dev ${PAIR_LINK} noprefixroute`);
    expect(await a.down()).toEqual(["The pair's address 192.168.1.21 is off here"]);
    expect(a.status('192.168.1.21/24').here).toBe(false);
    // One that cannot come up says why, and leaves nothing half made.
    ran.length = 0;
    fail = 'type macvlan';
    expect((await a.up('192.168.1.20/24', pairMac(7)))[0]).toMatch(/did not come up on enp1s0 \(RTNETLINK answers: Operation not supported\)/);
    expect(ran.at(-1)).toBe(`ip link del dev ${PAIR_LINK}`);
    expect(a.status('192.168.1.20/24').here).toBe(false);
    // Nowhere to go: nothing is run.
    ran.length = 0;
    expect((await a.up('172.16.0.5/24', pairMac(7)))[0]).toMatch(/is not here: No port of this server/);
    expect(ran.filter((l) => !l.startsWith('ip link del'))).toEqual([]);
  });
});
