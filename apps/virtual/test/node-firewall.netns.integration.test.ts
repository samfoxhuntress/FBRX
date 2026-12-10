import { execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AI_NODE_NETWORK } from '@fbrx/shared';
import { applyNodeFirewall, nodeFirewallScript } from '../src/node-firewall';
import type { NftRunner } from '../src/mesh-mark';

/**
 * What the AI Nodes reach of their server, inside Linux network namespaces: a server with the nodes' bridge and two
 * nodes on it, their bridge ports kept apart as libvirt keeps them (port isolated). Before the table, a node reaches
 * every port the server listens on; after it, only the setup, the gateway and the proxy, while the server still reaches
 * the node's console. Needs root, iproute2 and nftables (CI runs it with sudo; it is skipped elsewhere).
 */
const can = process.platform === 'linux' && process.getuid?.() === 0 && spawnSync('ip', ['-V']).error === undefined && spawnSync('nft', ['-v']).error === undefined;

const id = process.pid % 100000;
const NS = { server: `fws${id}`, one: `fw1${id}`, two: `fw2${id}` };
const ip = (...a: string[]) => execFileSync('ip', a, { encoding: 'utf8' });
const inNs = (ns: string, ...a: string[]) => spawnSync('ip', ['netns', 'exec', ns, ...a], { encoding: 'utf8', timeout: 20_000 });
const ASK = `const s = require('net').connect({ host: process.argv[1], port: Number(process.argv[2]) }); let g = ''; s.on('data', (x) => (g += x)); s.on('end', () => { process.stdout.write(g); process.exit(0); }); s.on('error', () => process.exit(0)); setTimeout(() => process.exit(0), 1500);`;
const reaches = (ns: string, host: string, port: number) => inNs(ns, process.execPath, '-e', ASK, host, String(port)).stdout === 'ok';
const nftInServer: NftRunner = async (args) => {
  const r = spawnSync('ip', ['netns', 'exec', NS.server, 'nft', ...args], { encoding: 'utf8' });
  return { code: r.status ?? 1, out: r.stdout, err: r.stderr };
};

describe.runIf(can)('what the AI Nodes reach of their server (network namespaces)', () => {
  const listeners: ChildProcess[] = [];
  const listen = (ns: string, ports: number[]) => listeners.push(spawn('ip', ['netns', 'exec', ns, process.execPath, '-e', `for (const p of ${JSON.stringify(ports)}) require('net').createServer((s) => s.end('ok')).listen(p, '0.0.0.0')`], { stdio: 'ignore' }));

  beforeAll(async () => {
    for (const ns of Object.values(NS)) ip('netns', 'add', ns);
    const br = AI_NODE_NETWORK.bridge;
    inNs(NS.server, 'ip', 'link', 'add', br, 'type', 'bridge');
    inNs(NS.server, 'ip', 'addr', 'add', `${AI_NODE_NETWORK.gateway}/24`, 'dev', br);
    inNs(NS.server, 'ip', 'link', 'set', br, 'up');
    for (const [ns, n, addr] of [[NS.one, 1, '10.88.0.10'], [NS.two, 2, '10.88.0.11']] as const) {
      ip('link', 'add', `fwn${n}${id}`, 'type', 'veth', 'peer', 'name', `fwp${n}${id}`);
      ip('link', 'set', `fwn${n}${id}`, 'netns', ns, 'name', 'eth0');
      ip('link', 'set', `fwp${n}${id}`, 'netns', NS.server, 'name', `port${n}`);
      inNs(NS.server, 'ip', 'link', 'set', `port${n}`, 'master', br);
      // What libvirt's <port isolated='yes'/> does to each of the network's ports.
      inNs(NS.server, 'bridge', 'link', 'set', 'dev', `port${n}`, 'isolated', 'on');
      inNs(NS.server, 'ip', 'link', 'set', `port${n}`, 'up');
      inNs(ns, 'ip', 'addr', 'add', `${addr}/24`, 'dev', 'eth0');
      inNs(ns, 'ip', 'link', 'set', 'eth0', 'up');
    }
    // The server: its nodes' setup, gateway and proxy, its console, and SSH; the nodes: their consoles.
    listen(NS.server, [9445, 9446, 9447, 9443, 22]);
    listen(NS.one, [9443]);
    listen(NS.two, [9443, 9446]);
    await new Promise((r) => setTimeout(r, 1500));
  });

  afterAll(() => {
    for (const l of listeners) l.kill();
    for (const ns of Object.values(NS)) spawnSync('ip', ['netns', 'del', ns]);
  });

  it('lets a node reach its setup, its gateway and the proxy on the server, and nothing else', async () => {
    const g = AI_NODE_NETWORK.gateway;
    // Without the table, the server's console and SSH answer a node.
    expect(reaches(NS.one, g, 9443)).toBe(true);
    expect(reaches(NS.one, g, 22)).toBe(true);
    await applyNodeFirewall(nftInServer);
    for (const port of [9445, 9446, 9447]) expect(reaches(NS.one, g, port), `port ${port}`).toBe(true);
    for (const port of [9443, 22]) expect(reaches(NS.one, g, port), `port ${port}`).toBe(false);
    // The server still reaches the node's console (its answers come back in).
    expect(reaches(NS.server, '10.88.0.10', 9443)).toBe(true);
    // A node never reaches another.
    expect(reaches(NS.one, '10.88.0.11', 9446)).toBe(false);
    expect(reaches(NS.two, '10.88.0.10', 9443)).toBe(false);
    // Put in place again (after a restart of FBRX Virtual): one table, as it was.
    await applyNodeFirewall(nftInServer);
    const listed = inNs(NS.server, 'nft', 'list', 'tables').stdout;
    expect(listed.match(/fbrx_ai_nodes/g)).toHaveLength(1);
    expect(reaches(NS.one, g, 9446)).toBe(true);
    expect(reaches(NS.one, g, 9443)).toBe(false);
    expect(nodeFirewallScript()).toContain(`iifname "${AI_NODE_NETWORK.bridge}" drop`);
  });
});
