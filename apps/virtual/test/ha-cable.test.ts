import { createSocket } from 'node:dgram';
import { createServer } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { HaStatus } from '@fbrx/shared';
import { loadConfig } from '../src/config';
import { buildServer, type BuiltVirtual } from '../src/server';
import { CableWire, SimulatedCablePorts, cableAddresses, configuredPorts, type CablePort } from '../src/ha/cable';

const freeTcp = () =>
  new Promise<number>((r) => {
    const s = createServer().listen(0, '127.0.0.1', () => {
      const p = (s.address() as { port: number }).port;
      s.close(() => r(p));
    });
  });
const freeUdp = () =>
  new Promise<number>((r) => {
    const s = createSocket('udp4').bind(0, '127.0.0.1', () => {
      const p = s.address().port;
      s.close(() => r(p));
    });
  });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface Node {
  s: BuiltVirtual;
  port: number;
  dir: string;
  ports: CablePort[];
  call: <T = any>(method: string, url: string, body?: unknown) => Promise<{ status: number; body: T }>;
}

/** Two free ports on each server; the pretend cable joins the second of A's and the first of B's. */
const wire = new CableWire();

async function node(name: string, portNames: string[]): Promise<Node> {
  const dir = mkdtempSync(join(tmpdir(), `fbrx-ha-cable-${name}-`));
  const port = await freeTcp();
  const config = loadConfig({
    FBRX_V_DATA_DIR: dir,
    FBRX_V_ROLES: 'directory',
    FBRX_V_LOG_LEVEL: 'silent',
    FBRX_V_PORT: String(port),
    FBRX_V_HOST: '127.0.0.1',
    FBRX_V_HA_PORT: String(await freeUdp()),
    FBRX_V_HA_BIND: '127.0.0.1',
    FBRX_V_HA_BEAT_MS: '50',
    FBRX_V_SYS_ROOT: join(dir, 'no-sysfs'),
    FBRX_V_ADMIN_USER: 'sam',
    FBRX_V_ADMIN_PASSWORD: 'correct horse battery',
    FBRX_V_CORE_TOKEN_FILE: join(dir, 'none.token'),
  });
  const ports: CablePort[] = portNames.map((n) => ({ name: n, mac: '02:00:00:00:00:01', carrier: true, speedMbps: 10_000 }));
  const s = await buildServer(config, { haCable: new SimulatedCablePorts({ server: name, wire, ports }) });
  await s.app.listen({ port, host: '127.0.0.1' });
  const login = async () => (await s.app.inject({ method: 'POST', url: '/v1/auth/login', payload: { username: 'sam', password: 'correct horse battery' } })).json().token as string;
  let token = await login();
  const call = async (method: string, url: string, body?: unknown, again = true): Promise<{ status: number; body: any }> => {
    const r = await s.app.inject({ method: method as 'GET', url, headers: { authorization: `Bearer ${token}` }, payload: body as never });
    if (r.statusCode === 401 && again) {
      token = await login();
      return call(method, url, body, false);
    }
    return { status: r.statusCode, body: r.body ? JSON.parse(r.body) : null };
  };
  return { s, port, dir, ports, call };
}

describe('a cable straight between the two servers of a pair', () => {
  let A: Node;
  let B: Node;
  const st = (n: Node) => n.s.ctx.ha.currentState();
  const cable = (n: Node) => n.s.ctx.ha.status().cable!;
  const waitFor = async (what: string, ok: () => boolean, ms = 15_000) => {
    const end = Date.now() + ms;
    while (!ok()) {
      if (Date.now() > end) throw new Error(`Timed out waiting for ${what} (A ${JSON.stringify(cable(A))}, B ${JSON.stringify(cable(B))})`);
      await sleep(25);
    }
  };

  beforeAll(async () => {
    A = await node('a', ['eth1', 'eth2']);
    B = await node('b', ['eno1', 'eno2']);
    wire.join('a:eth2', 'b:eno1');
    const code = (await B.call('POST', '/v1/ha/code')).body as { code: string; fingerprint: string };
    expect((await A.call('POST', '/v1/ha/pair', { address: `127.0.0.1:${B.port}`, fingerprint: code.fingerprint, code: code.code })).status).toBe(200);
    expect((await A.call('PUT', '/v1/ha/settings', { takeoverMs: 600 })).status).toBe(200);
  });
  afterAll(async () => {
    for (const n of [A, B]) {
      await n?.s.close();
      if (n) rmSync(n.dir, { recursive: true, force: true });
    }
  });

  it('is found by itself, trying the free ports until the two reach each other', async () => {
    await waitFor('the cable', () => cable(A).state === 'found' && cable(B).state === 'found');
    const a = cableAddresses(A.s.ctx.ha.pairNet()!.pairId);
    expect(cable(A)).toMatchObject({ port: 'eth2', partnerPort: 'eno1', address: a.primary, speedMbps: 10_000 });
    expect(cable(B)).toMatchObject({ port: 'eno1', partnerPort: 'eth2', address: a.standby });
    // The addresses are on those ports only.
    expect([...wire.assigned]).toEqual(expect.arrayContaining([['a:eth2', `${a.primary}/30`], ['b:eno1', `${a.standby}/30`]]));
    expect(wire.assigned.size).toBe(2);
    // The heartbeat goes over it too, and the copies go over it.
    await waitFor('the cable heard', () => A.s.ctx.ha.status().paths.some((p) => p.name === 'link' && p.up) && cable(A).up);
    expect(cable(A).copies).toBe('cable');
    await A.s.ctx.ha.toPartner('nothing', {}).catch(() => undefined);
    expect(A.s.ctx.ha.pathsUsed.stream).toBe('cable');
    // The gate's state sync goes over it as well.
    expect(A.s.ctx.ha.pairNet()).toMatchObject({ myLink: a.primary, partnerLink: a.standby });
    expect(st(A)).toBe('active');
  });

  it('copies over the network while the cable is down, or waits for it when told to', async () => {
    A.s.ctx.ha.testDrop({ send: ['link'], receive: ['link'] });
    await waitFor('the cable silent', () => !cable(A).up);
    expect(cable(A).copies).toBe('network');
    await A.s.ctx.ha.toPartner('nothing', {}).catch(() => undefined);
    expect(A.s.ctx.ha.pathsUsed.stream).toBe('network');
    expect((await A.call('PUT', '/v1/ha/settings', { copyPath: 'cable-only' })).status).toBe(200);
    expect(B.s.ctx.ha.status().settings.copyPath).toBe('cable-only');
    expect(cable(A).copies).toBe('waiting');
    await expect(A.s.ctx.ha.toPartner('nothing', {})).rejects.toThrow(/the cable between .* is down: copying waits for it/);
    A.s.ctx.ha.testDrop({});
    await waitFor('the cable heard again', () => cable(A).up);
    expect(cable(A).copies).toBe('cable');
    expect((await A.call('PUT', '/v1/ha/settings', { copyPath: 'cable-first' })).status).toBe(200);
  });

  it('looks again when the cable moves to other ports', async () => {
    wire.joined = [['a:eth1', 'b:eno2']];
    await waitFor('the cable on the other ports', () => cable(A).port === 'eth1' && cable(B).port === 'eno2' && cable(A).up, 30_000);
    expect(wire.assigned.size).toBe(2);
    expect(wire.assigned.get('a:eth1')).toBeTruthy();
  }, 40_000);

  it('puts its address only on a free port of its own when the partner asks', async () => {
    // As the partner would ask: a port this server does not have free (its network port, say) is refused.
    const ask = (port: string) => (B.s.ctx.ha as unknown as { cableStep: (m: object) => Promise<unknown> }).cableStep({ step: 'try', port, address: `${cableAddresses(B.s.ctx.ha.pairNet()!.pairId).standby}/30` });
    await expect(ask('eth0')).rejects.toThrow(/not a free port/);
    await expect(ask(cable(B).port!)).resolves.toEqual({ ok: true });
  });

  it('takes its addresses off when turned off, and when the pair ends', async () => {
    expect((await B.call('PUT', '/v1/ha/settings', { cable: 'off' })).status).toBe(200);
    expect(cable(A).state).toBe('off');
    expect(cable(B).state).toBe('off');
    expect(wire.assigned.size).toBe(0);
    await sleep(800);
    expect(A.s.ctx.ha.status().paths.map((p) => p.name)).toEqual(['network']);
    expect((await A.call('PUT', '/v1/ha/settings', { cable: 'auto' })).status).toBe(200);
    await waitFor('the cable again', () => cable(A).state === 'found');
    expect((await A.call('DELETE', '/v1/ha')).status).toBe(200);
    await waitFor('the addresses gone', () => wire.assigned.size === 0, 5000);
  });

  it('knows the ports the interfaces file sets up', () => {
    const set = configuredPorts([
      'auto lo\niface lo inet loopback\n\nallow-hotplug eno1\niface eno1 inet dhcp\n\nauto br0\niface br0 inet static\n  bridge_ports eno3 eno4\n',
      'iface eno5.10 inet manual\n',
    ]);
    expect([...set].sort()).toEqual(['br0', 'eno1', 'eno3', 'eno4', 'eno5.10', 'lo']);
  });
});
