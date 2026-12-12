import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, type AddressInfo } from 'node:net';
import { createServer as createHttps } from 'node:https';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AI_NODE_NETWORK, DEFAULT_PROVIDERS, SERVER_NODE_SYSTEM_GB, type AiNodesView, type ServerAgent, type ServerAgentsView, type ServerResources } from '@fbrx/shared';
import { loadConfig } from '../src/config';
import { buildServer, type BuiltVirtual } from '../src/server';
import { SimulatedHypervisor } from '../src/drivers/simulated';
import { buildDomainXml, parseDomainXml } from '../src/drivers/xml';
import { ServerNodeImage, serverNodeImageUrl } from '../src/server-node-image';
import { NodeSetupServer, nodeMetaData, nodeSerial, nodeUserData } from '../src/ai-node-setup';
import { TimeService } from '../src/time/service';
import { SimulatedTimeDriver } from '../src/time/driver';
import { makeKernel, waitFor } from '../../../packages/core/test/helpers';
import type { Kernel } from '../../../packages/core/src/kernel';

const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'fbrx-ai-nodes-'));
  dirs.push(d);
  return d;
};
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

describe('An AI Node’s first start', () => {
  const n = { agentId: 'coder', secret: 's3cret-0123456789abcdef', token: 'fbrx_node_token', serverToken: 'fbrx_nodesrv_token', preset: 'supervised' as const, tls: { cert: '-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n', key: '-----BEGIN PRIVATE KEY-----\nBBBB\n-----END PRIVATE KEY-----\n' } };

  it('is told its agent, its two tokens, the server and its preset, with no local accounts', () => {
    expect(nodeSerial(n)).toBe(`ds=nocloud;s=http://${AI_NODE_NETWORK.gateway}:9445/n/coder/s3cret-0123456789abcdef/`);
    expect(nodeMetaData(n)).toBe('instance-id: fbrx-server-node-coder\nlocal-hostname: ai-node-coder\n');
    const u = nodeUserData(n);
    expect(u.startsWith('#cloud-config\n')).toBe(true);
    expect(u).toContain('ssh_pwauth: false');
    expect(u).toContain('users: []');
    // And where its apps reach their AI provider and the web: this server, on the same address.
    const g = AI_NODE_NETWORK.gateway;
    expect(u).toContain(`{"agent":"coder","token":"fbrx_node_token","serverToken":"fbrx_nodesrv_token","server":"http://${g}:9445","preset":"supervised","providers":"http://${g}:9446","proxy":"http://${g}:9447"}`);
    expect(u).toContain('  - path: /etc/fbrx-server-node/node.json');
    expect(u).toContain('  - [ /usr/local/sbin/fbrx-server-node-setup ]');
    // Its console's certificate and key, made by the server, which trusts that certificate alone for this node.
    expect(u).toContain("  - path: /var/lib/fbrx-virtual/tls/virtual.crt\n    permissions: '0644'\n    owner: root:root\n    content: |\n      -----BEGIN CERTIFICATE-----\n      AAAA\n      -----END CERTIFICATE-----\n");
    expect(u).toContain("  - path: /var/lib/fbrx-virtual/tls/virtual.key\n    permissions: '0600'\n    owner: root:root\n    content: |\n      -----BEGIN PRIVATE KEY-----\n      BBBB\n      -----END PRIVATE KEY-----\n");
    expect(u).toContain("permissions: '0600'");
  });

  it('is served on the nodes’ gateway to the node with its secret alone', async () => {
    const setup = new NodeSetupServer({ setup: (id) => (id === 'coder' ? n : null), host: '127.0.0.1', port: 0 });
    const port = await setup.listen();
    try {
      const get = (path: string) => fetch(`http://127.0.0.1:${port}${path}`);
      const ok = await get('/n/coder/s3cret-0123456789abcdef/user-data');
      expect(ok.status).toBe(200);
      expect(await ok.text()).toContain('fbrx_node_token');
      expect(await (await get('/n/coder/s3cret-0123456789abcdef/meta-data')).text()).toContain('ai-node-coder');
      expect((await get('/n/coder/wrong-secret-0123456789ab/user-data')).status).toBe(404);
      expect((await get('/n/other/s3cret-0123456789abcdef/user-data')).status).toBe(404);
      expect((await get('/n/coder/s3cret-0123456789abcdef/../../etc')).status).toBe(404);
    } finally {
      await setup.close();
    }
  });

  it('is a machine whose system disk is a layer over the node image, with a data disk and its setup in its serial number', () => {
    const xml = buildDomainXml({
      spec: { name: 'ai-node-coder', os: 'linux', cpus: 2, memoryMb: 4096, diskGb: 20, network: { kind: 'network', source: AI_NODE_NETWORK.name }, firmware: 'bios', baseImage: '/var/lib/fbrx-virtual/ai-nodes/fbrx-server-node-1.7.0-amd64.qcow2', smbiosSerial: nodeSerial(n), aiNode: 'coder' },
      domainType: 'kvm',
      diskPath: '/var/lib/fbrx-virtual/images/ai-node-coder.qcow2',
      dataDiskPath: '/var/lib/fbrx-virtual/images/ai-node-coder-data.qcow2',
      isoPath: null,
      tpmAvailable: false,
      createdAt: '2026-12-09T00:00:00.000Z',
    });
    expect(xml).toContain(`<sysinfo type='smbios'><system><entry name='serial'>ds=nocloud;s=http://${AI_NODE_NETWORK.gateway}:9445/n/coder/s3cret-0123456789abcdef/</entry></system></sysinfo>`);
    expect(xml).toContain("<smbios mode='sysinfo'/>");
    expect(xml).toContain(`<source network='${AI_NODE_NETWORK.name}'/>`);
    expect(xml).toContain("<filterref filter='clean-traffic'/>");
    expect(parseDomainXml(xml).aiNode).toBe('coder');
    expect(parseDomainXml(xml).disks.filter((d) => d.device === 'disk')).toEqual([
      { target: 'vda', device: 'disk', path: '/var/lib/fbrx-virtual/images/ai-node-coder.qcow2', bus: 'virtio', serial: null },
      { target: 'vdb', device: 'disk', path: '/var/lib/fbrx-virtual/images/ai-node-coder-data.qcow2', bus: 'virtio', serial: 'fbrx-data' },
    ]);
    expect(parseDomainXml(xml.replace(/\s*<fbrx:aiNode>coder<\/fbrx:aiNode>/, '')).aiNode).toBeNull();
  });
});

describe('The FBRX Server Node image', () => {
  it('comes from the release beside the server bundle, and is kept only when its checksum matches', async () => {
    const release = { version: '1.7.0', bundle: 'https://example.test/r/fbrx-server-1.7.0.tar.gz' };
    expect(serverNodeImageUrl(release)).toBe('https://example.test/r/fbrx-server-node-1.7.0-amd64.qcow2');
    expect(serverNodeImageUrl({ ...release, serverNode: 'https://example.test/x/node.qcow2' })).toBe('https://example.test/x/node.qcow2');
    const body = Buffer.from('a pretend qcow2');
    let sum = createHash('sha256').update(body).digest('hex');
    const fetchImpl = (async (url: string) => (url.endsWith('.sha256') ? new Response(`${sum}  fbrx-server-node-1.7.0-amd64.qcow2\n`) : new Response(body, { headers: { 'content-length': String(body.length) } }))) as unknown as typeof fetch;
    // A wrong checksum: not kept.
    sum = 'f'.repeat(64);
    const bad = new ServerNodeImage({ dir: tmp(), release: async () => release, fetchImpl });
    await expect(bad.ensure()).rejects.toThrow(/did not match its checksum/);
    expect(bad.status()).toMatchObject({ state: 'failed' });
    expect(bad.path()).toBeNull();
    sum = createHash('sha256').update(body).digest('hex');
    const dir = tmp();
    const good = new ServerNodeImage({ dir, release: async () => release, fetchImpl });
    expect(good.status().state).toBe('missing');
    expect(await good.ensure()).toBe(join(dir, 'fbrx-server-node-1.7.0-amd64.qcow2'));
    expect(good.status()).toMatchObject({ state: 'ready', version: '1.7.0' });
    // Kept across restarts.
    expect(new ServerNodeImage({ dir }).path()).toBe(join(dir, 'fbrx-server-node-1.7.0-amd64.qcow2'));
  });

  it('takes a newer release’s image, keeps the one before, and lets an older one go once no node uses it', async () => {
    let release = { version: '1.7.0', bundle: 'https://example.test/r/fbrx-server-1.7.0.tar.gz' };
    const fetchImpl = (async (url: string) => {
      const body = Buffer.from(`image ${url.replace(/\.sha256$/, '')}`);
      return url.endsWith('.sha256') ? new Response(`${createHash('sha256').update(body).digest('hex')}  x\n`) : new Response(body);
    }) as unknown as typeof fetch;
    const dir = tmp();
    const img = new ServerNodeImage({ dir, release: async () => release, fetchImpl });
    expect(await img.check()).toBe('1.7.0');
    expect([img.version(), img.previous()]).toEqual(['1.7.0', null]);
    // Nothing newer: nothing fetched again.
    expect(await img.check()).toBe('1.7.0');
    release = { version: '1.8.0', bundle: 'https://example.test/r/fbrx-server-1.8.0.tar.gz' };
    expect(await img.check()).toBe('1.8.0');
    expect(img.previous()).toEqual({ version: '1.7.0', path: join(dir, 'fbrx-server-node-1.7.0-amd64.qcow2') });
    expect(img.pathFor('1.8.0')).toBe(join(dir, 'fbrx-server-node-1.8.0-amd64.qcow2'));
    release = { version: '1.9.0', bundle: 'https://example.test/r/fbrx-server-1.9.0.tar.gz' };
    await img.check();
    expect([img.version(), img.previous()?.version]).toEqual(['1.9.0', '1.8.0']);
    // 1.7.0 is neither: it goes once no node's disk is a layer over it.
    const old = join(dir, 'fbrx-server-node-1.7.0-amd64.qcow2');
    img.prune((p) => p === old);
    expect(existsSync(old)).toBe(true);
    img.prune(() => false);
    expect(existsSync(old)).toBe(false);
    expect(img.pathFor('1.8.0')).not.toBeNull();
  });
});

describe('AI Nodes on FBRX Server', () => {
  let dir: string;
  let s: BuiltVirtual;
  let kernel: Kernel;
  let cleanupKernel: () => Promise<void>;
  let admin = '';
  const req = async (method: string, url: string, payload?: unknown) => {
    const r = await s.app.inject({ method: method as 'GET', url, headers: { authorization: `Bearer ${admin}` }, payload: payload as never });
    return { status: r.statusCode, body: r.body ? JSON.parse(r.body) : null };
  };
  const view = async () => (await req('GET', '/v1/ai-nodes')).body as AiNodesView;
  const agent = (o: Partial<ServerAgent> & { id: string; name: string }): ServerAgent =>
    ({ purpose: '', runs: { kind: 'fabrix', providerId: null, model: '' }, instructions: '', tools: 'all', on: true, access: { who: 'admins', people: [], groups: [], console: true, phones: false, computers: false }, node: null, ...o }) as ServerAgent;

  beforeAll(async () => {
    dir = tmp();
    const port = await new Promise<number>((resolve, reject) => {
      const probe = createServer();
      probe.once('error', reject);
      probe.listen(0, '127.0.0.1', () => {
        const p = (probe.address() as AddressInfo).port;
        probe.close(() => resolve(p));
      });
    });
    ({ kernel, cleanup: cleanupKernel } = await makeKernel({ localApiPort: port, server: true }));
    kernel.localApi.setConsoleToken('fbrx_console_one');
    writeFileSync(join(dir, 'console.token'), 'fbrx_console_one\n', { mode: 0o600 });
    // The node image already on this server (as FBRX_V_SERVER_NODE_IMAGE gives it).
    writeFileSync(join(dir, 'node.qcow2'), 'image');
    process.env.FBRX_V_SERVER_NODE_IMAGE = join(dir, 'node.qcow2');
    const config = loadConfig({ FBRX_V_DATA_DIR: dir, FBRX_V_DRIVER: 'simulated', FBRX_V_TLS: 'off', FBRX_V_LOG_LEVEL: 'silent', FBRX_V_SYS_ROOT: join(dir, 'no-sysfs'), FBRX_V_ADMIN_USER: 'sam', FBRX_V_ADMIN_PASSWORD: 'correct horse battery', FBRX_V_CORE_URL: `http://127.0.0.1:${port}/`, FBRX_V_CORE_TOKEN_FILE: join(dir, 'console.token') });
    s = await buildServer(config, { hypervisor: new SimulatedHypervisor({ dataDir: dir, isosDir: config.isosDir, seed: false }) });
    admin = (await s.app.inject({ method: 'POST', url: '/v1/auth/login', payload: { username: 'sam', password: 'correct horse battery' } })).json().token;
  });
  afterAll(async () => {
    delete process.env.FBRX_V_SERVER_NODE_IMAGE;
    await s?.close();
    await cleanupKernel?.();
  });

  it('starts a node the first time from the image, on its own network, as its preset says, and counts what it holds', async () => {
    const node = { cores: 1, memoryGb: 1, diskGb: 20, preset: 'supervised' as const };
    expect((await req('PUT', '/v1/agents/coder', agent({ id: 'coder', name: 'Coder', runs: { kind: 'claude-code', model: '' }, node }))).status).toBe(200);
    expect((await view()).nodes).toEqual([expect.objectContaining({ agentId: 'coder', state: 'not-made', vmId: null, preset: 'supervised', adminStarts: false })]);
    const events: unknown[] = [];
    vi.spyOn(s.ctx.alerts, 'event').mockImplementation((async (e: unknown) => void events.push(e)) as never);
    // A chat may start a Supervised node; the console's Start does too.
    await (await s.ctx.aiNodes.start('coder', { username: 'olly', admin: false, from: 'chat' })).done;
    const v = await view();
    expect(v.network).toEqual({ name: AI_NODE_NETWORK.name, ready: true });
    expect(v.image.state).toBe('ready');
    expect(v.nodes[0]).toMatchObject({ state: 'running', vmName: 'ai-node-coder', ip: expect.stringMatching(/^10\.88\.0\./), message: null });
    const vm = (await s.ctx.hv.listVms()).find((x) => x.aiNode === 'coder')!;
    expect(vm).toMatchObject({ name: 'ai-node-coder', cpus: 1, memoryMb: 1024, networks: [AI_NODE_NETWORK.name] });
    // Two disks: the system, a layer over the image, and the agent's data, the node's size.
    const disks = async () => (await s.ctx.hv.getVm((await s.ctx.hv.listVms()).find((x) => x.aiNode === 'coder')!.id)).disks.filter((d) => d.device === 'disk').map((d) => [d.target, d.sizeGb]);
    expect(await disks()).toEqual([['vda', SERVER_NODE_SYSTEM_GB], ['vdb', 20]]);
    expect(events).toEqual([expect.objectContaining({ rule: 'ai_node_started', subject: 'coder', title: "Coder's AI Node started", detail: expect.stringMatching(/^A chat started it\. Supervised/) })]);
    // Its first-start setup is there for it, with the token this server calls it with and the one it calls back with.
    const setup = s.ctx.aiNodes.setup('coder')!;
    expect(setup).toMatchObject({ agentId: 'coder', preset: 'supervised', token: expect.stringMatching(/^fbrx_node_/), serverToken: expect.stringMatching(/^fbrx_nodesrv_/) });
    expect(s.ctx.aiNodes.nodeFor(setup.serverToken)).toBe('coder');
    expect(s.ctx.aiNodes.nodeFor(setup.token)).toBeNull();
    const res = (await req('GET', '/v1/resources')).body as ServerResources;
    expect(res.holders.filter((h) => h.kind === 'node')).toEqual([expect.objectContaining({ name: 'Coder', running: true, cores: 1, memoryMb: 1024 })]);
    expect(res.held).toEqual({ cores: 1, memoryMb: 1024 });
    // Idle past its preset's time (Supervised: 30 minutes): it stops by itself.
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now + 31 * 60_000);
    await s.ctx.aiNodes.tick();
    vi.mocked(Date.now).mockRestore();
    expect((await view()).nodes[0]!.state).toBe('stopped');
    // The plain machine controls neither start it nor change it around its preset.
    const machine = (await s.ctx.hv.listVms()).find((x) => x.aiNode === 'coder')!;
    expect((await req('POST', `/v1/vms/${machine.id}/power`, { action: 'start' })).body.error.message).toMatch(/is an AI Node: start, change or rebuild it under Virtual machines → FBRX AI Nodes/);
    expect((await req('PATCH', `/v1/vms/${machine.id}`, { network: { kind: 'bridge', source: 'br0' } })).status).toBe(409);
    expect((await req('POST', `/v1/vms/${machine.id}/snapshots`, { name: 'before' })).status).toBe(409);
    expect((await req('DELETE', `/v1/vms/${machine.id}`)).status).toBe(409);
    // A new size reaches a stopped node at once, its data disk growing; Rebuild makes its system again and keeps the
    // agent's data for the next start.
    expect((await req('PUT', '/v1/agents/coder', agent({ id: 'coder', name: 'Coder', runs: { kind: 'claude-code', model: '' }, node: { ...node, cores: 2, diskGb: 30 } }))).status).toBe(200);
    expect((await s.ctx.hv.listVms()).find((x) => x.aiNode === 'coder')!.cpus).toBe(2);
    expect(await disks()).toEqual([['vda', SERVER_NODE_SYSTEM_GB], ['vdb', 30]]);
    expect((await req('POST', '/v1/ai-nodes/coder/rebuild')).status).toBe(200);
    expect((await view()).nodes[0]).toMatchObject({ state: 'not-made', vmId: null });
    const volumes = async () => (await s.ctx.hv.volumes('fbrx-images')).filter((x) => x.name.startsWith('ai-node-coder')).map((x) => [x.name, x.capacityGb, x.usedBy.length]);
    expect(await volumes()).toEqual([['ai-node-coder-data.qcow2', 30, 0]]);
    expect((await req('POST', '/v1/ai-nodes/coder/start')).status).toBe(200);
    await waitFor(async () => ((await view()).nodes[0]!.state === 'running' ? true : null));
    expect(await disks()).toEqual([['vda', SERVER_NODE_SYSTEM_GB], ['vdb', 30]]);
    // A Rebuild left unstarted: removing the agent's node still takes its data disk with it.
    expect((await req('POST', '/v1/ai-nodes/coder/rebuild')).status).toBe(200);
    expect((await req('PUT', '/v1/agents/coder', agent({ id: 'coder', name: 'Coder', node: null }))).status).toBe(200);
    expect((await s.ctx.hv.listVms()).some((x) => x.aiNode)).toBe(false);
    expect(await volumes()).toEqual([]);
    expect((await view()).nodes).toEqual([]);
    expect((await req('DELETE', '/v1/agents/coder')).status).toBe(200);
  });

  it('knows a node at its gateway by its address and token, with what its preset lets it reach and its app’s provider', async () => {
    const google = { id: 'gemini-api', type: 'openai-compatible' as const, name: 'Google Gemini', enabled: true, cloud: true, baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', apiKeySecret: 'GEMINI_KEY' };
    const claude = { id: 'claude-2', type: 'anthropic' as const, name: 'Claude, second account', enabled: true, cloud: true, apiKeySecret: 'ANTHROPIC_2' };
    kernel.settings.update({ ai: { providers: [...DEFAULT_PROVIDERS.map((p) => (p.id === 'anthropic' ? { ...p, enabled: true } : p)), google, claude] } });
    // Each provider says which apps it can sign in.
    const agentsView = (await req('GET', '/v1/agents')).body as ServerAgentsView;
    expect(Object.fromEntries(agentsView.providers.map((p) => [p.id, p.apps]))).toMatchObject({ anthropic: ['claude-code'], 'gemini-api': ['gemini'], 'claude-2': ['claude-code'] });
    const node = { cores: 1, memoryGb: 1, diskGb: 20, preset: 'supervised' as const };
    expect((await req('PUT', '/v1/agents/coder', agent({ id: 'coder', name: 'Coder', runs: { kind: 'claude-code', model: '' }, node }))).status).toBe(200);
    await (await s.ctx.aiNodes.start('coder', { username: 'sam', admin: true, from: 'console' })).done;
    // Its app is got ahead of its first chat (here, the simulated server's stand-in).
    expect(await waitFor(async () => (await view()).apps.find((a) => a.app === 'claude-code' && a.state === 'ready') ?? null)).toMatchObject({ version: '1.0.0', message: null });
    const ip = (await view()).nodes[0]!.ip!;
    const token = s.ctx.aiNodes.setup('coder')!.serverToken;
    // Supervised: its provider only; Claude Code signs in with the first Anthropic provider that is on.
    expect(await s.ctx.aiNodes.gatewayWho(ip, 'coder', token)).toEqual({ agentId: 'coder', internet: 'provider', providerId: 'anthropic', app: 'claude-code' });
    expect(await s.ctx.aiNodes.gatewayWho(`::ffff:${ip}`, 'coder', token)).toMatchObject({ agentId: 'coder' });
    expect((await view()).nodes[0]).toMatchObject({ runs: 'claude-code', provider: { id: 'anthropic', name: 'Anthropic Claude' } });
    // Not from its own address, not its token, not its agent: no node.
    expect(await s.ctx.aiNodes.gatewayWho('10.88.0.250', 'coder', token)).toBeNull();
    expect(await s.ctx.aiNodes.gatewayWho(ip, 'coder', s.ctx.aiNodes.setup('coder')!.token)).toBeNull();
    expect(await s.ctx.aiNodes.gatewayWho(ip, 'other', token)).toBeNull();
    // Trusted, on the provider chosen for it: any site; a preset's change counts at once.
    expect((await req('PUT', '/v1/agents/coder', agent({ id: 'coder', name: 'Coder', runs: { kind: 'claude-code', model: '', providerId: 'claude-2' }, node: { ...node, preset: 'trusted' } }))).status).toBe(200);
    expect(await s.ctx.aiNodes.gatewayWho(ip, 'coder', token)).toEqual({ agentId: 'coder', internet: 'any', providerId: 'claude-2', app: 'claude-code' });
    // A provider chosen that does not fit the app is not used: Gemini CLI takes Google's, and nothing fits Codex here.
    expect((await req('PUT', '/v1/agents/coder', agent({ id: 'coder', name: 'Coder', runs: { kind: 'gemini', model: '', providerId: 'anthropic' }, node: { ...node, preset: 'locked' } }))).status).toBe(200);
    // (The providers are looked up again after a minute.)
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 61_000);
    expect(await s.ctx.aiNodes.gatewayWho(ip, 'coder', token)).toEqual({ agentId: 'coder', internet: 'none', providerId: 'gemini-api', app: 'gemini' });
    vi.mocked(Date.now).mockRestore();
    expect((await req('PUT', '/v1/agents/coder', agent({ id: 'coder', name: 'Coder', runs: { kind: 'codex', model: '' }, node }))).status).toBe(200);
    expect(await s.ctx.aiNodes.gatewayWho(ip, 'coder', token)).toMatchObject({ providerId: null });
    // Stopped: nothing at its address is that node any more.
    await s.ctx.aiNodes.stop('coder', { username: 'sam' });
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 10_000);
    expect(await s.ctx.aiNodes.gatewayWho(ip, 'coder', token)).toBeNull();
    vi.mocked(Date.now).mockRestore();
    expect((await req('DELETE', '/v1/agents/coder')).status).toBe(200);
  });

  it('updates a node by making it again from a newer image when it is not in use, and goes back when one does not answer', async () => {
    const o = (s.ctx.aiNodes as unknown as { o: { image: ServerNodeImage; reach?: unknown; verifyMs?: number } }).o;
    const before = { image: o.image, reach: o.reach, verifyMs: o.verifyMs };
    let release = { version: '1.7.0', bundle: 'https://example.test/r/fbrx-server-1.7.0.tar.gz' };
    const fetchImpl = (async (url: string) => {
      const body = Buffer.from(`image ${url.replace(/\.sha256$/, '')}`);
      return url.endsWith('.sha256') ? new Response(`${createHash('sha256').update(body).digest('hex')}  x\n`) : new Response(body);
    }) as unknown as typeof fetch;
    o.image = new ServerNodeImage({ dir: tmp(), release: async () => release, fetchImpl });
    o.verifyMs = 300;
    const port = await new Promise<number>((resolve) => {
      const probe = createServer().listen(0, '127.0.0.1', () => {
        const p = (probe.address() as AddressInfo).port;
        probe.close(() => resolve(p));
      });
    });
    o.reach = () => ({ host: '127.0.0.1', port });
    const events: Array<{ rule: string }> = [];
    vi.spyOn(s.ctx.alerts, 'event').mockImplementation((async (e: { rule: string }) => void events.push(e)) as never);
    const node = async () => (await view()).nodes.find((n) => n.agentId === 'upd')!;
    const round = async (check = false) => {
      if (check) (s.ctx.aiNodes as unknown as { imageChecked: number }).imageChecked = 0;
      await s.ctx.aiNodes.tick();
    };
    // The node's FBRX answering, as its server reaches it (with the certificate it made for it).
    const live: { server: import('node:https').Server | null } = { server: null };
    const answer = async () => {
      const n = s.ctx.aiNodes.setup('upd')!;
      const answering = (live.server = createHttps({ cert: n.tls.cert, key: n.tls.key }, (req, res) => void res.writeHead(req.headers.authorization === `Bearer ${n.token}` ? 200 : 401, { 'content-type': 'application/json' }).end('{"version":"x","ready":true}')));
      await new Promise<void>((r) => answering.listen(port, '127.0.0.1', () => r()));
    };
    try {
      expect((await req('PUT', '/v1/agents/upd', agent({ id: 'upd', name: 'Upd', runs: { kind: 'claude-code', model: '' }, node: { cores: 1, memoryGb: 1, diskGb: 20, preset: 'supervised' } }))).status).toBe(200);
      await (await s.ctx.aiNodes.start('upd', { username: 'sam', admin: true, from: 'console' })).done;
      expect((await node()).update).toEqual({ version: '1.7.0', latest: '1.7.0', held: false, waiting: null, last: null });

      // A newer release: the server gets its image on its next look; a running node waits until it stops.
      release = { version: '1.8.0', bundle: 'https://example.test/r/fbrx-server-1.8.0.tar.gz' };
      await round(true);
      expect((await node())).toMatchObject({ state: 'running', update: { version: '1.7.0', latest: '1.8.0', waiting: 'stop' } });
      await s.ctx.aiNodes.stop('upd', { username: 'sam' });
      await round();
      expect(await node()).toMatchObject({ state: 'not-made', update: { version: null } });
      // Its next start takes the newest, which answers: updated, with the agent's data disk as it was.
      await answer();
      await (await s.ctx.aiNodes.start('upd', { username: 'sam', admin: true, from: 'console' })).done;
      await waitFor(async () => ((await node()).update.last?.result === 'updated' ? true : null));
      expect((await node()).update).toMatchObject({ version: '1.8.0', latest: '1.8.0', waiting: null, last: { from: '1.7.0', to: '1.8.0', result: 'updated', message: null } });
      expect(events.map((e) => e.rule)).toContain('ai_node_updated');

      // Back by hand, from the node's terminal: the version it had, which it keeps until a newer one than 1.8.0.
      expect(await s.ctx.aiNodes.rollback('upd')).toEqual({ from: '1.8.0', to: '1.7.0' });
      await waitFor(async () => ((await node()).update.version === '1.7.0' && (await node()).state === 'running' ? true : null), 15_000);
      expect((await node()).update).toMatchObject({ latest: '1.8.0', waiting: null, last: { from: '1.8.0', to: '1.7.0', result: 'rolled-back' } });
      await round();
      expect((await node()).update.version).toBe('1.7.0');
      await expect(s.ctx.aiNodes.rollback('upd')).rejects.toThrow('This server keeps no FBRX Server Node before 1.7.0');

      // Held: a newer release leaves it as it is.
      s.ctx.aiNodes.hold('upd', true, { username: 'sam' });
      release = { version: '1.9.0', bundle: 'https://example.test/r/fbrx-server-1.9.0.tar.gz' };
      await round(true);
      await s.ctx.aiNodes.stop('upd', { username: 'sam' });
      await round();
      expect((await node()).update).toMatchObject({ version: '1.7.0', latest: '1.9.0', held: true, waiting: null });

      // Let go, and 1.9.0 does not answer: back by itself to the version it had, and the administrators are told.
      s.ctx.aiNodes.hold('upd', false, { username: 'sam' });
      live.server?.close();
      await round();
      expect((await node()).state).toBe('not-made');
      await (await s.ctx.aiNodes.start('upd', { username: 'sam', admin: true, from: 'console' })).done;
      await waitFor(async () => ((await node()).update.last?.result === 'back' && (await node()).state === 'running' ? true : null), 20_000);
      expect((await node()).update).toMatchObject({ version: '1.7.0', latest: '1.9.0', waiting: null, last: { from: '1.7.0', to: '1.9.0', result: 'back', message: expect.stringMatching(/^FBRX Server Node 1\.9\.0 did not answer within/) } });
      expect(events.map((e) => e.rule)).toContain('ai_node_update_back');

      // A Locked node waits for an administrator's Install, which makes it again from the newest now.
      expect((await req('PUT', '/v1/agents/upd', agent({ id: 'upd', name: 'Upd', runs: { kind: 'claude-code', model: '' }, node: { cores: 1, memoryGb: 1, diskGb: 20, preset: 'locked' } }))).status).toBe(200);
      release = { version: '1.9.1', bundle: 'https://example.test/r/fbrx-server-1.9.1.tar.gz' };
      await round(true);
      expect((await node()).update).toMatchObject({ version: '1.7.0', latest: '1.9.1', waiting: 'install' });
      await answer();
      expect((await req('POST', '/v1/ai-nodes/upd/install')).status).toBe(200);
      await waitFor(async () => ((await node()).update.last?.to === '1.9.1' && (await node()).update.last?.result === 'updated' ? true : null), 15_000);
      expect((await node()).update).toMatchObject({ version: '1.9.1', waiting: null });
    } finally {
      live.server?.close();
      Object.assign(o, before);
      vi.mocked(s.ctx.alerts.event).mockRestore();
      await req('DELETE', '/v1/agents/upd');
    }
  }, 60_000);

  it('is backed up by FBRX Time as a node: its data every night, by hand, and put back in place', async () => {
    const time = new TimeService({ db: s.ctx.db, hv: s.ctx.hv, driver: new SimulatedTimeDriver({ delayMs: 0 }), dir: tmp(), shareFile: join(tmp(), 'none.env'), imagesDir: tmp(), log: () => undefined, nodes: s.ctx.aiNodes.timeNodes() });
    const settle = async () => {
      for (let i = 0; i < 200 && time.tasks().some((t) => t.state === 'queued' || t.state === 'running'); i++) await new Promise((r) => setTimeout(r, 20));
      return time.tasks();
    };
    try {
      expect((await req('PUT', '/v1/agents/bak', agent({ id: 'bak', name: 'Bak', runs: { kind: 'claude-code', model: '' }, node: { cores: 1, memoryGb: 1, diskGb: 20, preset: 'locked' } }))).status).toBe(200);
      // Not made yet: no data, nothing to back up; its schedule counts from now.
      expect(await time.nodeBackups()).toEqual([{ agentId: 'bak', agentName: 'Bak', hasData: false, time: '03:00', keep: 14, enabled: true, lastRunAt: null, lastOk: null, nextRunAt: expect.any(String), images: 0, newestAt: null }]);
      await expect(time.backupNode('bak')).resolves.toBeTruthy();
      expect((await settle())[0]).toMatchObject({ kind: 'backup', subject: "Bak's AI Node", state: 'failed', detail: "Bak's AI Node has no data yet: it is made at its first start" });
      await time.tick(new Date());
      // Made and running (a Locked node too: its data is kept until wiping after each task is built).
      await (await s.ctx.aiNodes.start('bak', { username: 'sam', admin: true, from: 'console' })).done;
      // Night comes: its data disk alone, with its agent's settings beside it.
      const night = new Date(Date.now() + 26 * 3600_000);
      night.setHours(3, 1, 0, 0);
      await time.tick(night);
      await settle();
      const first = time.images('bak');
      expect(first).toEqual([expect.objectContaining({ source: 'node', subject: 'bak', label: "Bak's AI Node", os: 'linux', disks: [expect.objectContaining({ target: 'vdb', file: 'vdb.qcow2' })], check: expect.objectContaining({ state: 'none' }) })]);
      expect(await time.nodeBackup('bak')).toMatchObject({ lastOk: true, hasData: true });
      // Not started to check it: it is data, not a machine.
      expect(() => time.check(first[0]!.id)).toThrow(/nothing to start/);
      // Stopped, by hand: copied as it is.
      await s.ctx.aiNodes.stop('bak', { username: 'sam' });
      await time.backupNode('bak');
      await settle();
      expect(time.images('bak')).toHaveLength(2);
      expect(time.images('bak')[0]).toMatchObject({ consistency: 'offline', note: 'Backed up by hand' });
      // Put back in place: its data now is kept first, and it starts again as it was (stopped here).
      time.restore(first[0]!.id, '');
      const tasks = await settle();
      expect(tasks[0]).toMatchObject({ kind: 'restore', state: 'done', detail: expect.stringMatching(/^Bak's AI Node: its data is back as it was on/) });
      expect(time.images('bak')).toHaveLength(3);
      expect(time.images('bak')[0]!.note).toMatch(/^Its data before the restore of the backup of/);
      expect((await view()).nodes.find((n) => n.agentId === 'bak')!.state).toBe('stopped');
      // Kept: the newest, as many as it is told.
      await time.setNodeBackup('bak', { keep: 1, time: '02:30' });
      expect(time.images('bak')).toHaveLength(1);
      expect(await time.nodeBackup('bak')).toMatchObject({ keep: 1, time: '02:30', images: 1 });
      // FBRX Time's machine backups leave AI Nodes alone.
      const vm = (await s.ctx.hv.listVms()).find((v) => v.aiNode === 'bak')!;
      await expect(time.backupVm(vm.id)).rejects.toThrow(/backed up as a node/);
      await expect(time.createJob({ vmId: vm.id, schedule: 'daily', time: '01:00', day: 0, verify: false, keep: 3 })).rejects.toThrow(/backed up as a node/);
      // The node's page, on a server without FBRX Time: no backups to show.
      expect((await req('GET', '/v1/ai-nodes/bak')).body.backups).toBeNull();
    } finally {
      time.stop();
      await req('DELETE', '/v1/agents/bak');
    }
  }, 30_000);

  it('starts a Locked node only from the console, by an administrator, and never one bigger than the server', async () => {
    expect((await req('PUT', '/v1/agents/vault', agent({ id: 'vault', name: 'Vault', node: { cores: 1, memoryGb: 1, diskGb: 20, preset: 'locked' } }))).status).toBe(200);
    expect((await view()).nodes[0]).toMatchObject({ agentId: 'vault', adminStarts: true });
    await expect(s.ctx.aiNodes.start('vault', { username: 'olly', admin: false, from: 'chat' })).rejects.toThrow(/Vault is Locked: an administrator starts its AI Node/);
    await expect(s.ctx.aiNodes.start('vault', { username: 'sam', admin: true, from: 'chat' })).rejects.toThrow(/an administrator starts its AI Node, from the console/);
    expect((await req('POST', '/v1/ai-nodes/vault/start')).status).toBe(200);
    await waitFor(async () => ((await view()).nodes[0]!.state === 'running' ? true : null));
    expect((await req('POST', '/v1/ai-nodes/vault/stop')).status).toBe(200);
    expect((await view()).nodes[0]!.state).toBe('stopped');
    // One that does not fit now is refused with what is free.
    const res = (await req('GET', '/v1/resources')).body as ServerResources;
    const tight = { ...res, free: { cores: 0, memoryMb: 512 } };
    const resources = (s.ctx.aiNodes as unknown as { o: { resources: () => Promise<ServerResources> } }).o;
    const real = resources.resources;
    resources.resources = async () => tight;
    try {
      expect((await req('POST', '/v1/ai-nodes/vault/start')).body.error.message).toMatch(/does not fit now: 0\.5 GB of memory is free now/);
    } finally {
      resources.resources = real;
    }
    expect((await req('DELETE', '/v1/agents/vault')).status).toBe(200);
    expect((await s.ctx.hv.listVms()).some((x) => x.aiNode)).toBe(false);
  });
});
