import { mkdtempSync, writeFileSync } from 'node:fs';
import { request, type IncomingMessage } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connect, createServer, type AddressInfo, type Server, type Socket } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { NodeGateway, closedAddress, type GatewayNode } from '../src/node-gateway';
import { nodeFirewallScript } from '../src/node-firewall';

const TOKEN = `fbrx_nodesrv_${'s'.repeat(43)}`;

describe('closedAddress', () => {
  it('closes private networks, this server, link-local and multicast, and opens the internet', () => {
    for (const ip of ['10.88.0.1', '127.0.0.1', '192.168.1.20', '172.20.0.5', '169.254.169.254', '100.64.1.1', '0.0.0.0', '224.0.0.1', '::1', '::', 'fd00::1', 'fe80::1', '::ffff:10.0.0.1', 'not-an-ip']) expect(closedAddress(ip), ip).toBe(true);
    for (const ip of ['93.184.216.34', '1.1.1.1', '2606:4700::1111', '::ffff:8.8.8.8']) expect(closedAddress(ip), ip).toBe(false);
  });
});

describe('The AI Nodes’ firewall on their server', () => {
  it('replaces its table as a whole, and lets the nodes’ bridge reach three ports of the gateway only', () => {
    const t = nodeFirewallScript('fbrx-ai0', '10.88.0.1');
    expect(t.startsWith('table inet fbrx_ai_nodes {}\ndelete table inet fbrx_ai_nodes\ntable inet fbrx_ai_nodes {\n')).toBe(true);
    expect(t).toContain('    iifname "fbrx-ai0" ip daddr 10.88.0.1 tcp dport { 9445, 9446, 9447 } accept\n    iifname "fbrx-ai0" drop\n');
    expect(t).toContain('    iifname "fbrx-ai0" drop\n    oifname "fbrx-ai0" drop\n');
  });
});

describe('The AI Nodes gateway', () => {
  const nodes: Record<string, GatewayNode> = {
    coder: { agentId: 'coder', internet: 'provider', providerId: 'anthropic-main', app: 'claude-code' },
    web: { agentId: 'web', internet: 'any', providerId: 'openai-main', app: 'codex' },
    bare: { agentId: 'bare', internet: 'none', providerId: null, app: null },
  };
  // Claude Code is kept here; Codex is still being fetched.
  const pkgDir = mkdtempSync(join(tmpdir(), 'fbrx-gw-apps-'));
  writeFileSync(join(pkgDir, 'claude-code.tar.gz'), 'packed app');
  const who = vi.fn((ip: string, agentId: string, token: string) => (/127\.0\.0\.1$/.test(ip) && token === TOKEN ? (nodes[agentId] ?? null) : null));
  const forward = vi.fn((providerId: string, path: string, req: IncomingMessage, res: import('node:http').ServerResponse) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ providerId, path, body }));
    });
  });
  const audit = vi.fn();
  let upstream: Server;
  let upstreamPort = 0;
  let gw: NodeGateway;
  let ports: { providerPort: number; proxyPort: number };

  beforeAll(async () => {
    // A site on the internet, as far as the gateway knows: names resolve to a public address, dialled here instead.
    upstream = createServer((s) => {
      s.once('data', (d) => {
        const text = d.toString();
        if (text.startsWith('GET ')) s.end(`HTTP/1.1 200 OK\r\ncontent-type: text/plain\r\nconnection: close\r\n\r\nsite saw ${JSON.stringify(text.split('\r\n')[0])} ${/proxy-authorization/i.test(text) ? 'with' : 'without'} the proxy login`);
        else s.end(`echo:${text}`);
      });
    });
    await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', () => r()));
    upstreamPort = (upstream.address() as AddressInfo).port;
    gw = new NodeGateway({
      host: '127.0.0.1',
      providerPort: 0,
      proxyPort: 0,
      who,
      forward,
      audit,
      rollback: async (agentId) => (agentId === 'coder' ? { from: '2.8.1', to: '2.8.0' } : Promise.reject(new Error('This server keeps no FBRX Server Node before 2.8.0'))),
      app: (a) => (a === 'claude-code' ? { kept: { version: '2.1.0', sha256: 'ab'.repeat(32), size: 10, path: join(pkgDir, 'claude-code.tar.gz') }, message: null } : { kept: null, message: null }),
      resolve: async (h) => ({ 'site.example': ['93.184.216.34'], 'office.example': ['93.184.216.34', '10.0.0.5'], 'local.example': ['127.0.0.1'] })[h] ?? [],
      dial: () => connect(upstreamPort, '127.0.0.1'),
    });
    ports = await gw.listen();
  });

  afterAll(async () => {
    await gw.close();
    await new Promise((r) => upstream.close(() => r(null)));
  });

  const ask = (port: number, o: { method?: string; path: string; headers?: Record<string, string>; body?: string }) =>
    new Promise<{ status: number; body: string; headers: IncomingMessage['headers'] }>((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port, method: o.method ?? 'GET', path: o.path, headers: o.headers ?? {} }, (res) => {
        let body = '';
        res.on('data', (c) => (body += c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body, headers: res.headers }));
      });
      req.on('error', reject);
      req.end(o.body);
    });
  const login = (agent: string, token = TOKEN) => `Basic ${Buffer.from(`${agent}:${token}`).toString('base64')}`;

  it("passes a node's app request on to its own provider, by the token in any of the apps' key headers", async () => {
    for (const headers of [{ 'x-api-key': TOKEN }, { authorization: `Bearer ${TOKEN}` }, { 'x-goog-api-key': TOKEN }] as Array<Record<string, string>>) {
      const r = await ask(ports.providerPort, { method: 'POST', path: '/p/coder/v1/messages?beta=true', headers, body: '{"model":"m"}' });
      expect(r.status).toBe(200);
      expect(JSON.parse(r.body)).toEqual({ providerId: 'anthropic-main', path: '/v1/messages?beta=true', body: '{"model":"m"}' });
    }
    // Google's ?key= is the token too, and is not passed on.
    const g = await ask(ports.providerPort, { method: 'POST', path: `/p/coder/v1beta/models/x:generateContent?key=${TOKEN}&alt=sse` });
    expect(JSON.parse(g.body).path).toBe('/v1beta/models/x:generateContent?alt=sse');
    expect(who).toHaveBeenCalledWith(expect.stringMatching(/127\.0\.0\.1$/), 'coder', TOKEN);
  });

  it('gives a node its own agent’s app, as this server keeps it, and nothing else', async () => {
    const meta = await ask(ports.providerPort, { path: '/a/coder', headers: { 'x-api-key': TOKEN } });
    expect([meta.status, JSON.parse(meta.body)]).toEqual([200, { app: 'claude-code', version: '2.1.0', sha256: 'ab'.repeat(32), size: 10 }]);
    const pkg = await ask(ports.providerPort, { path: '/a/coder/package', headers: { authorization: `Bearer ${TOKEN}` } });
    expect([pkg.status, pkg.body, pkg.headers['x-fbrx-app-version']]).toEqual([200, 'packed app', '2.1.0']);
    expect(audit).toHaveBeenCalledWith('coder', 'ai-node.app', { app: 'claude-code', version: '2.1.0' });
    // Still being fetched: the node is told to wait.
    const later = await ask(ports.providerPort, { path: '/a/web', headers: { 'x-api-key': TOKEN } });
    expect([later.status, JSON.parse(later.body).message]).toEqual([503, 'This server is getting Codex from its maker']);
    // An agent that runs no app; no token; not a GET.
    expect(JSON.parse((await ask(ports.providerPort, { path: '/a/bare', headers: { 'x-api-key': TOKEN } })).body)).toEqual({ app: null });
    expect((await ask(ports.providerPort, { path: '/a/coder/package' })).status).toBe(401);
    expect((await ask(ports.providerPort, { method: 'POST', path: '/a/coder', headers: { 'x-api-key': TOKEN } })).status).toBe(401);
    expect((await ask(ports.providerPort, { path: '/a/coder/../x', headers: { 'x-api-key': TOKEN } })).status).toBe(401);
  });

  it('takes a node’s ask to go back to the FBRX Server Node before, from that node alone', async () => {
    const ok = await ask(ports.providerPort, { method: 'POST', path: '/a/coder/rollback', headers: { 'x-api-key': TOKEN } });
    expect([ok.status, JSON.parse(ok.body)]).toEqual([202, { from: '2.8.1', to: '2.8.0' }]);
    const no = await ask(ports.providerPort, { method: 'POST', path: '/a/web/rollback', headers: { 'x-api-key': TOKEN } });
    expect([no.status, JSON.parse(no.body).error.message]).toEqual([409, 'This server keeps no FBRX Server Node before 2.8.0']);
    expect((await ask(ports.providerPort, { method: 'POST', path: '/a/coder/rollback', headers: { 'x-api-key': 'fbrx_nodesrv_wrong' } })).status).toBe(401);
    expect((await ask(ports.providerPort, { path: '/a/coder/rollback', headers: { 'x-api-key': TOKEN } })).status).toBe(401);
  });

  it('turns away a wrong token, an unknown agent, and an agent with no provider', async () => {
    const before = forward.mock.calls.length;
    expect((await ask(ports.providerPort, { path: '/p/coder/v1/models', headers: { 'x-api-key': 'fbrx_nodesrv_wrong' } })).status).toBe(401);
    expect((await ask(ports.providerPort, { path: '/p/coder/v1/models' })).status).toBe(401);
    expect((await ask(ports.providerPort, { path: '/p/nobody/v1/models', headers: { 'x-api-key': TOKEN } })).status).toBe(401);
    expect((await ask(ports.providerPort, { path: '/elsewhere', headers: { 'x-api-key': TOKEN } })).status).toBe(401);
    const bare = await ask(ports.providerPort, { path: '/p/bare/v1/models', headers: { 'x-api-key': TOKEN } });
    expect(bare.status).toBe(401);
    expect(JSON.parse(bare.body).error.message).toMatch(/no AI provider/);
    expect(forward.mock.calls.length).toBe(before);
  });

  it('lets only a node whose preset allows any site use the web proxy', async () => {
    expect((await ask(ports.proxyPort, { path: 'http://site.example/' })).status).toBe(407);
    expect((await ask(ports.proxyPort, { path: 'http://site.example/', headers: { 'proxy-authorization': login('web', 'wrong') } })).status).toBe(407);
    expect((await ask(ports.proxyPort, { path: 'http://site.example/', headers: { 'proxy-authorization': login('coder') } })).status).toBe(407);
    const r = await ask(ports.proxyPort, { path: 'http://site.example/page?q=1', headers: { 'proxy-authorization': login('web') } });
    expect(r.status).toBe(200);
    expect(r.body).toBe('site saw "GET /page?q=1 HTTP/1.1" without the proxy login');
    expect(audit).toHaveBeenCalledWith('web', 'ai-node.web', { host: 'site.example', port: 80 });
  });

  it('keeps the office network and this server closed through the proxy, even behind a public name', async () => {
    for (const path of ['http://10.88.0.1:9443/', 'http://127.0.0.1/', 'http://office.example/', 'http://local.example/', 'http://nowhere.example/', 'http://[::1]/']) {
      expect((await ask(ports.proxyPort, { path, headers: { 'proxy-authorization': login('web') } })).status, path).toBe(403);
    }
  });

  const tunnel = (target: string, auth?: string) =>
    new Promise<{ status: number; sock: Socket | null }>((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port: ports.proxyPort, method: 'CONNECT', path: target, headers: auth ? { 'proxy-authorization': auth } : {} });
      req.on('connect', (res, sock) => resolve({ status: res.statusCode ?? 0, sock: res.statusCode === 200 ? sock : (sock.destroy(), null) }));
      req.on('response', (res) => resolve({ status: res.statusCode ?? 0, sock: null }));
      req.on('error', reject);
      req.end();
    });

  it('tunnels HTTPS for a node allowed any site, to open addresses only', async () => {
    expect((await tunnel('site.example:443')).status).toBe(407);
    expect((await tunnel('site.example:443', login('coder'))).status).toBe(407);
    expect((await tunnel('10.0.0.5:443', login('web'))).status).toBe(403);
    expect((await tunnel('office.example:443', login('web'))).status).toBe(403);
    expect((await tunnel('[::1]:443', login('web'))).status).toBe(403);
    const t = await tunnel('site.example:443', login('web'));
    expect(t.status).toBe(200);
    const said = await new Promise<string>((resolve) => {
      let got = '';
      t.sock!.on('data', (d) => (got += d));
      t.sock!.on('end', () => resolve(got));
      t.sock!.write('hello');
    });
    expect(said).toBe('echo:hello');
    expect(audit).toHaveBeenCalledWith('web', 'ai-node.web', { host: 'site.example', port: 443 });
  });
});
