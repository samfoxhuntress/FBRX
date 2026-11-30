import { execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LinuxCablePorts } from '../src/ha/cable';
import { run } from '../src/files/system';

/**
 * The pair's cable, inside Linux network namespaces: two servers (A and B) joined by a cable (a veth pair), each also
 * on a network through a port with an address of its own, and A with a free port whose cable leads nowhere. Each sees
 * the cable's port as free with a cable in, never its network port; with the pair's addresses on the two ends they
 * reach each other, and an address moved to another port takes the way with it. Needs root and iproute2 (CI runs it
 * with sudo; it is skipped elsewhere).
 */
const can = process.platform === 'linux' && process.getuid?.() === 0 && spawnSync('ip', ['-V']).error === undefined;

const id = process.pid % 100000;
const NS = { a: `cba${id}`, b: `cbb${id}` };
const ip = (...a: string[]) => execFileSync('ip', a, { encoding: 'utf8' });
const inNs = (ns: string, ...a: string[]) => spawnSync('ip', ['netns', 'exec', ns, ...a], { encoding: 'utf8', timeout: 20_000 });
const ports = (ns: string, files: string[] = []) => new LinuxCablePorts({ run: (cmd, args, o) => run('ip', ['netns', 'exec', ns, cmd, ...args], o), interfacesFiles: () => files, veth: true, log: () => undefined });
// B answers on a port of its own; A asks it there (as the two consoles do over the cable).
const ASK = `const s = require('net').connect({ host: process.argv[1], port: 9466 }); let g = ''; s.on('data', (x) => (g += x)); s.on('end', () => { process.stdout.write(g); process.exit(0); }); s.on('error', () => process.exit(0)); setTimeout(() => process.exit(0), 1500);`;
const reaches = (ns: string, to: string) => inNs(ns, process.execPath, '-e', ASK, to).stdout === 'b';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe.runIf(can)('the pair’s cable (network namespaces)', () => {
  let answer: ChildProcess | null = null;
  beforeAll(() => {
    for (const ns of Object.values(NS)) ip('netns', 'add', ns);
    // The cable between the two.
    ip('link', 'add', `ca${id}`, 'type', 'veth', 'peer', 'name', `cb${id}`);
    ip('link', 'set', `ca${id}`, 'netns', NS.a, 'name', 'cable0');
    ip('link', 'set', `cb${id}`, 'netns', NS.b, 'name', 'cable1');
    // Each one's network port (an address of its own), here a cable of their own between them.
    ip('link', 'add', `na${id}`, 'type', 'veth', 'peer', 'name', `nb${id}`);
    ip('link', 'set', `na${id}`, 'netns', NS.a, 'name', 'net0');
    ip('link', 'set', `nb${id}`, 'netns', NS.b, 'name', 'net0');
    inNs(NS.a, 'ip', 'addr', 'add', '192.168.77.1/24', 'dev', 'net0');
    inNs(NS.b, 'ip', 'addr', 'add', '192.168.77.2/24', 'dev', 'net0');
    for (const ns of Object.values(NS)) inNs(ns, 'ip', 'link', 'set', 'net0', 'up');
    // A free port of A's whose cable leads nowhere (its other end stays down).
    ip('link', 'add', `da${id}`, 'type', 'veth', 'peer', 'name', `db${id}`);
    ip('link', 'set', `da${id}`, 'netns', NS.a, 'name', 'spare0');
    answer = spawn('ip', ['netns', 'exec', NS.b, process.execPath, '-e', "require('net').createServer((s) => s.end('b')).listen(9466, '0.0.0.0')"], { stdio: 'ignore' });
  });

  afterAll(() => {
    answer?.kill();
    for (const ns of Object.values(NS)) spawnSync('ip', ['netns', 'del', ns]);
    spawnSync('ip', ['link', 'del', `db${id}`]);
  });

  it('finds the cable’s port, and the two reach each other over it', async () => {
    const a = ports(NS.a, ['auto net0\niface net0 inet static\n  address 192.168.77.1/24\n']);
    const b = ports(NS.b);
    // The first look brings the free ports up; the cable shows once both ends are.
    await a.free();
    await b.free();
    await sleep(1500);
    const free = await a.free();
    expect(free.map((p) => p.name).sort()).toEqual(['cable0', 'spare0']);
    expect(free.find((p) => p.name === 'cable0')).toMatchObject({ carrier: true, speedMbps: 10_000 });
    expect(free.find((p) => p.name === 'spare0')!.carrier).toBe(false);
    // B's network port has an address of its own: not free either.
    expect((await b.free()).map((p) => p.name)).toEqual(['cable1']);

    await a.assign('cable0', '169.254.40.1/30');
    await b.assign('cable1', '169.254.40.2/30');
    expect(reaches(NS.a, '169.254.40.2')).toBe(true);
    // The address moved to the port leading nowhere: the way goes with it.
    await a.assign('spare0', '169.254.40.1/30');
    expect(inNs(NS.a, 'ip', '-4', 'addr', 'show', 'dev', 'cable0').stdout).not.toMatch(/169\.254\.40\.1/);
    expect(reaches(NS.a, '169.254.40.2')).toBe(false);
    await a.assign('cable0', '169.254.40.1/30');
    expect(reaches(NS.a, '169.254.40.2')).toBe(true);
    // Still free with the pair's own address on it.
    expect((await a.free()).map((p) => p.name)).toContain('cable0');
    await a.clear('169.254.40.1/30');
    expect(inNs(NS.a, 'ip', '-4', 'addr', 'show').stdout).not.toMatch(/169\.254\.40\.1/);
  });
});
