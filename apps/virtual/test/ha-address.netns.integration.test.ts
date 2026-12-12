import { execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { NetworkInterfaceInfo } from 'node:os';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PAIR_LINK, PairAddress, pairMac } from '../src/ha/address';
import { run } from '../src/files/system';

/**
 * The pair's address, inside Linux network namespaces: two servers (A and B, each with an address of its own) and a
 * client on one switch. The client reaches a service at the pair's address on A; the address moves to B (as on a
 * takeover) and the client reaches it there at once, its ARP cache still right and the switch told where the address
 * is now. Reverse-path checks are loose, as on Debian. Needs root and iproute2 (CI runs it with sudo; it is skipped
 * elsewhere).
 */
const can = process.platform === 'linux' && process.getuid?.() === 0 && spawnSync('ip', ['-V']).error === undefined;

const id = process.pid % 100000;
const NS = { sw: `pas${id}`, a: `paa${id}`, b: `pab${id}`, client: `pac${id}` };
const ip = (...a: string[]) => execFileSync('ip', a, { encoding: 'utf8' });
const inNs = (ns: string, cmd: string, ...a: string[]) => execFileSync('ip', ['netns', 'exec', ns, cmd, ...a], { encoding: 'utf8', timeout: 20_000 });
const ADDRESS = '192.168.88.20/24';
const MAC = pairMac(42);

// Each server answers with its name; the client asks once and prints the answer (or the error).
const TOOL = `
import net from 'node:net';
const [mode, a, b, name] = process.argv.slice(2);
if (mode === 'serve') net.createServer((s) => s.end(name)).listen(Number(b), a);
if (mode === 'ask') {
  const s = net.connect({ host: a, port: Number(b) });
  let got = '';
  s.on('data', (x) => (got += x));
  s.on('end', () => { process.stdout.write(got); process.exit(0); });
  s.on('error', (e) => { process.stdout.write('error ' + e.code); process.exit(0); });
  setTimeout(() => { process.stdout.write('timeout'); process.exit(0); }, 1500);
}
`;

/** What node's networkInterfaces() would say inside a namespace. */
function interfacesIn(ns: string): NodeJS.Dict<NetworkInterfaceInfo[]> {
  const list = JSON.parse(inNs(ns, 'ip', '-j', '-4', 'addr', 'show')) as Array<{ ifname: string; addr_info: Array<{ local: string; prefixlen: number }> }>;
  return Object.fromEntries(list.map((l) => [l.ifname, l.addr_info.map((a) => ({ address: a.local, cidr: `${a.local}/${a.prefixlen}`, family: 'IPv4', internal: l.ifname === 'lo', netmask: '', mac: '' }) as NetworkInterfaceInfo)]));
}

describe.runIf(can)("The pair's address (network namespaces)", () => {
  let dir = '';
  let tool = '';
  const procs: ChildProcess[] = [];
  const server = (ns: string) => new PairAddress({ run: (cmd, args, o) => run('ip', ['netns', 'exec', ns, cmd, ...args], o), interfaces: () => interfacesIn(ns), log: () => undefined });
  const ask = () => inNs(NS.client, process.execPath, tool, 'ask', '192.168.88.20', '9445');

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'fbrx-pair-address-'));
    tool = join(dir, 'tool.mjs');
    writeFileSync(tool, TOOL);
    for (const ns of Object.values(NS)) ip('netns', 'add', ns);
    inNs(NS.sw, 'ip', 'link', 'add', 'br0', 'type', 'bridge');
    inNs(NS.sw, 'ip', 'link', 'set', 'br0', 'up');
    const cable = (ns: string, port: string) => {
      ip('link', 'add', port, 'netns', NS.sw, 'type', 'veth', 'peer', 'name', 'eth0', 'netns', ns);
      inNs(NS.sw, 'ip', 'link', 'set', port, 'master', 'br0');
      inNs(NS.sw, 'ip', 'link', 'set', port, 'up');
    };
    cable(NS.a, 'pa');
    cable(NS.b, 'pb');
    cable(NS.client, 'pc');
    const own = { [NS.a]: '192.168.88.2/24', [NS.b]: '192.168.88.3/24', [NS.client]: '192.168.88.50/24' };
    for (const [ns, addr] of Object.entries(own)) {
      inNs(ns, 'ip', 'link', 'set', 'lo', 'up');
      // As Debian has it (systemd's defaults): loose reverse-path checks.
      inNs(ns, 'sysctl', '-q', '-w', 'net.ipv4.conf.all.rp_filter=2', 'net.ipv4.conf.default.rp_filter=2');
      inNs(ns, 'ip', 'addr', 'add', addr, 'dev', 'eth0');
      inNs(ns, 'ip', 'link', 'set', 'eth0', 'up');
    }
    for (const [ns, name] of [[NS.a, 'server-a'], [NS.b, 'server-b']] as const) procs.push(spawn('ip', ['netns', 'exec', ns, process.execPath, tool, 'serve', '0.0.0.0', '9445', name], { stdio: 'ignore' }));
    await new Promise((r) => setTimeout(r, 800));
  });

  afterAll(() => {
    for (const p of procs) p.kill();
    for (const ns of Object.values(NS)) spawnSync('ip', ['netns', 'del', ns]);
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it('is reached on the server that serves, and on the other one at once when it moves', async () => {
    const a = server(NS.a);
    const b = server(NS.b);
    // Nobody has it yet.
    expect(ask()).toMatch(/timeout|error/);
    expect(await a.up(ADDRESS, MAC)).toEqual(["The pair's address 192.168.88.20 moved here (on eth0) and was announced"]);
    expect(ask()).toBe('server-a');
    // The client learnt the pair's MAC address, not server A's own.
    expect(inNs(NS.client, 'ip', 'neigh', 'show', '192.168.88.20')).toContain(MAC);
    // Server A's own port does not answer for the pair's address.
    expect(inNs(NS.a, 'sysctl', '-n', 'net.ipv4.conf.eth0.arp_ignore').trim()).toBe('1');

    // A takeover: off A, on B. The client's ARP cache is still right (the same MAC), and B's announcement tells the
    // switch where that MAC is now.
    await a.down();
    expect(inNs(NS.a, 'ip', '-o', 'link', 'show').includes(PAIR_LINK)).toBe(false);
    expect(ask()).toMatch(/timeout|error/);
    expect((await b.up(ADDRESS, MAC))[0]).toMatch(/moved here \(on eth0\)/);
    expect(ask()).toBe('server-b');
    expect(inNs(NS.client, 'ip', 'neigh', 'show', '192.168.88.20')).toContain(MAC);

    // And back, as on a hand back.
    await b.down();
    await a.up(ADDRESS, MAC);
    expect(ask()).toBe('server-a');
    // What server A sends into the network still comes from its own address.
    expect(inNs(NS.a, 'ip', 'route', 'get', '192.168.88.50')).toContain('src 192.168.88.2');
    await a.down();
  }, 30_000);
});
