import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createHttps, type Server } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, type AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { WebSocket, WebSocketServer } from 'ws';
import { createSelfSignedCertificate } from '@fbrx/shared/node';
import type { AiNodeDetail, NodeChatRequest, ServerAgent } from '@fbrx/shared';
import { loadConfig } from '../src/config';
import { buildServer, type BuiltVirtual } from '../src/server';
import { SimulatedHypervisor } from '../src/drivers/simulated';
import { NodeRelayConnection, type NodeRelayEvent } from '../../../packages/core/src/ai/node-relay';
import { makeKernel, waitFor } from '../../../packages/core/test/helpers';

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const p = (probe.address() as AddressInfo).port;
      probe.close(() => resolve(p));
    });
  });

/**
 * A node's console as the server reaches it: its health (not ready for its first `installing` asks, while it installs
 * its app), and a chat answered in lines.
 */
function pretendNode(port: number, tls: { cert: string; key: string }, token: string, asked: NodeChatRequest[], fail?: string, installing = 0): Promise<Server> {
  let healthAsks = 0;
  const server = createHttps({ cert: tls.cert, key: tls.key }, (req, res) => {
    if (req.headers.authorization !== `Bearer ${token}`) return void res.writeHead(401).end();
    if (req.url === '/v1/node/health') {
      const ready = ++healthAsks > installing;
      return void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ agent: 'coder', version: '2.8.0', ready, doing: ready ? null : 'installing Claude Code 2.1.341' }));
    }
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const ask = JSON.parse(body) as NodeChatRequest;
      asked.push(ask);
      res.writeHead(200, { 'content-type': 'application/x-ndjson' });
      if (fail) return void res.end(`${JSON.stringify({ result: { ok: false, text: '', sessionId: 'node-chat-1', model: null, error: fail, tokens: { input: 0, output: 0 } } })}\n`);
      res.write(`${JSON.stringify({ event: { kind: 'tool', id: 't1', name: 'claude-code.Bash', input: { command: 'npm test' } } })}\n`);
      res.write(`${JSON.stringify({ event: { kind: 'tool-done', id: 't1', name: 'claude-code.Bash', output: 'ok', failed: false, durationMs: 5 } })}\n`);
      res.write(`${JSON.stringify({ event: { kind: 'text', text: `Done: ${ask.prompt}` } })}\n`);
      res.end(`${JSON.stringify({ result: { ok: true, text: `Done: ${ask.prompt}`, sessionId: 'node-chat-1', model: 'Claude Code · opus', error: null, tokens: { input: 2, output: 3 } } })}\n`);
    });
  });
  // Its terminal: only its server's token opens it; it greets whoever the server says is there, then echoes.
  new WebSocketServer({ server, path: '/v1/node/terminal' }).on('connection', (ws, req) => {
    if (req.headers.authorization !== `Bearer ${token}`) return ws.close(4401, 'Only this node’s server may open its terminal');
    const q = new URL(req.url ?? '', 'https://node').searchParams;
    ws.send(Buffer.from(`hello ${req.headers['x-fbrx-actor']} ${q.get('cols')}x${q.get('rows')}`), { binary: true });
    ws.on('message', (d: Buffer, binary: boolean) => ws.send(Buffer.concat([Buffer.from('echo:'), d]), { binary }));
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve(server)));
}

// FBRX Server runs on Linux: the relay's socket is a Unix one.
describe.skipIf(process.platform === 'win32')('Chats with agents in AI Nodes, through FBRX Virtual', () => {
  let dir: string;
  let s: BuiltVirtual;
  let cleanupKernel: () => Promise<void>;
  let admin = '';
  let nodePort = 0;
  const servers: Server[] = [];
  const req = async (method: string, url: string, payload?: unknown) => {
    const r = await s.app.inject({ method: method as 'GET', url, headers: { authorization: `Bearer ${admin}` }, payload: payload as never });
    return { status: r.statusCode, body: r.body ? JSON.parse(r.body) : null };
  };
  const agent = (o: Partial<ServerAgent> & { id: string; name: string }): ServerAgent =>
    ({ purpose: '', runs: { kind: 'fabrix', providerId: null, model: '' }, instructions: '', tools: 'all', on: true, access: { who: 'admins', people: [], groups: [], console: true, phones: false, computers: false }, node: null, ...o }) as ServerAgent;
  const relay = () => new NodeRelayConnection({ socketPath: join(dir, 'relay.sock') });
  const ask = (prompt: string, sessionId: string | null = null, agentId = 'coder') => {
    const events: NodeRelayEvent[] = [];
    return relay()
      .run({ agent: agentId, conversationId: 'conv_1', prompt, sessionId, actor: 'console:olly' }, { onEvent: (e) => events.push(e) })
      .then((r) => ({ r, events }));
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'fbrx-ai-node-relay-'));
    const port = await freePort();
    nodePort = await freePort();
    ({ cleanup: cleanupKernel } = await makeKernel({ localApiPort: port, server: true }).then((k) => {
      k.kernel.localApi.setConsoleToken('fbrx_console_one');
      return k;
    }));
    writeFileSync(join(dir, 'console.token'), 'fbrx_console_one\n', { mode: 0o600 });
    writeFileSync(join(dir, 'node.qcow2'), 'image');
    process.env.FBRX_V_SERVER_NODE_IMAGE = join(dir, 'node.qcow2');
    const config = loadConfig({ FBRX_V_DATA_DIR: dir, FBRX_V_DRIVER: 'simulated', FBRX_V_TLS: 'off', FBRX_V_LOG_LEVEL: 'silent', FBRX_V_SYS_ROOT: join(dir, 'no-sysfs'), FBRX_V_ADMIN_USER: 'sam', FBRX_V_ADMIN_PASSWORD: 'correct horse battery', FBRX_V_CORE_URL: `http://127.0.0.1:${port}/`, FBRX_V_CORE_TOKEN_FILE: join(dir, 'console.token'), FBRX_V_NODE_RELAY_SOCKET: join(dir, 'relay.sock') });
    s = await buildServer(config, { hypervisor: new SimulatedHypervisor({ dataDir: dir, isosDir: config.isosDir, seed: false }) });
    // The nodes' consoles answer on this computer in the test.
    const o = (s.ctx.aiNodes as unknown as { o: { reach: unknown; readyWaitMs: number } }).o;
    o.reach = () => ({ host: '127.0.0.1', port: nodePort });
    o.readyWaitMs = 4_000;
    admin = (await s.app.inject({ method: 'POST', url: '/v1/auth/login', payload: { username: 'sam', password: 'correct horse battery' } })).json().token;
  });
  afterAll(async () => {
    delete process.env.FBRX_V_SERVER_NODE_IMAGE;
    for (const x of servers) x.close();
    await s?.close();
    await cleanupKernel?.();
    rmSync(dir, { recursive: true, force: true });
  });

  it('starts a Supervised node for a chat, waits for its FBRX, and passes the answer back as it comes', async () => {
    expect((await req('PUT', '/v1/agents/coder', agent({ id: 'coder', name: 'Coder', runs: { kind: 'claude-code', model: 'opus' }, node: { cores: 1, memoryGb: 1, diskGb: 20, preset: 'supervised' } }))).status).toBe(200);
    const asked: NodeChatRequest[] = [];
    // The node's console comes up once the node is made, with the certificate its server made for it.
    // It installs its app from this server first, and says so to the person waiting.
    void waitFor(() => s.ctx.aiNodes.setup('coder')).then(async (n) => servers.push(await pretendNode(nodePort, n.tls, n.token, asked, undefined, 2)));
    const { r, events } = await ask('fix the build');
    expect(r).toMatchObject({ ok: true, text: 'Done: fix the build', sessionId: 'node-chat-1', model: 'Claude Code · opus' });
    expect(events.map((e) => (e.kind === 'status' ? e.text : e.kind))).toEqual(["Coder's AI Node is starting", "Coder's AI Node is getting ready", "Coder's AI Node is installing Claude Code 2.1.341", 'tool', 'tool-done', 'text']);
    // The node runs the agent as this server's settings say (never as the asker says).
    expect(asked).toEqual([{ agent: { id: 'coder', name: 'Coder', model: 'opus', node: { app: 'claude-code', preset: 'supervised' } }, prompt: 'fix the build', sessionId: null }]);
    expect((await req('GET', '/v1/ai-nodes')).body.nodes[0]).toMatchObject({ state: 'running', lastUsedAt: expect.any(String) });
    // Running already: straight to it, in the node's chat.
    const again = await ask('and the tests', 'node-chat-1');
    expect(again.events.map((e) => e.kind)).toEqual(['tool', 'tool-done', 'text']);
    expect(asked[1]).toMatchObject({ prompt: 'and the tests', sessionId: 'node-chat-1' });
  });

  it('shows the node’s page, and relays its terminal to an administrator, with who they are', async () => {
    const page = (await req('GET', '/v1/ai-nodes/coder')).body as AiNodeDetail;
    expect(page).toMatchObject({ node: { agentId: 'coder', state: 'running' }, live: { version: '2.8.0', doing: null }, terminal: true });
    const t = (await req('POST', '/v1/ai-nodes/coder/terminal')).body as { ticket: string; path: string };
    expect(t.path).toBe('/v1/ai-nodes/coder/terminal/ws');
    // As the console's browser opens it.
    await s.app.listen({ port: 0, host: '127.0.0.1' });
    const base = `ws://127.0.0.1:${(s.app.server.address() as AddressInfo).port}`;
    const open = (path: string) => new WebSocket(`${base}${path}`);
    const ws = open(`${t.path}?ticket=${encodeURIComponent(t.ticket)}&cols=100&rows=30`);
    const got: string[] = [];
    const next = () => new Promise<string>((resolve) => ws.once('message', (d: Buffer) => resolve(d.toString())));
    got.push(await next());
    ws.send(Buffer.from('ls /'), { binary: true });
    got.push(await next());
    expect(got).toEqual(['hello sam 100x30', 'echo:ls /']);
    ws.close();
    // A ticket is good once, for that node alone.
    const again = open(`${t.path}?ticket=${encodeURIComponent(t.ticket)}`);
    const closed = await new Promise<number>((resolve) => again.once('close', (code: number) => resolve(code)));
    expect(closed).toBe(4401);
    expect(s.ctx.audit.list(20).find((e) => e.action === 'ai-node.terminal')).toMatchObject({ actor: 'sam', target: 'coder', outcome: 'success' });
  });

  it('never lets a machine that is not the node answer for it', async () => {
    for (const x of servers.splice(0)) await new Promise((r) => x.close(r));
    // Another machine on the node's address, with the node's token but a certificate of its own.
    const n = s.ctx.aiNodes.setup('coder')!;
    const other = createSelfSignedCertificate({ commonName: 'ai-node-coder' });
    servers.push(await pretendNode(nodePort, { cert: other.certPem, key: other.keyPem }, n.token, []));
    const { r } = await ask('hello');
    expect(r).toMatchObject({ ok: false, error: "Coder's AI Node started, but its FBRX did not answer" });
  });

  it('tells the agent’s people plainly when its AI provider has no credit left, and the administrators what it said', async () => {
    for (const x of servers.splice(0)) await new Promise((r) => x.close(r));
    const n = s.ctx.aiNodes.setup('coder')!;
    servers.push(await pretendNode(nodePort, n.tls, n.token, [], 'Claude Code: Your credit balance is too low to access the Anthropic API.'));
    const alerts: unknown[] = [];
    const spy = vi.spyOn(s.ctx.alerts, 'event').mockImplementation((async (e: unknown) => void alerts.push(e)) as never);
    expect((await ask('fix it')).r).toMatchObject({ ok: false, error: "Coder's AI provider has run out of credit. Your administrator has been told." });
    expect(alerts).toEqual([expect.objectContaining({ rule: 'ai_node_provider_credit', subject: 'coder', title: "Coder's AI provider has run out of credit", detail: expect.stringContaining('Your credit balance is too low') })]);
    // Once an hour is enough.
    await ask('fix it again');
    expect(alerts).toHaveLength(1);
    spy.mockRestore();
  });

  it('has a Locked node wait for an administrator, and tells them', async () => {
    expect((await req('PUT', '/v1/agents/vault', agent({ id: 'vault', name: 'Vault', node: { cores: 1, memoryGb: 1, diskGb: 20, preset: 'locked' } }))).status).toBe(200);
    const alerts: unknown[] = [];
    vi.spyOn(s.ctx.alerts, 'event').mockImplementation((async (e: unknown) => void alerts.push(e)) as never);
    const { r } = await ask('what did we spend', null, 'vault');
    expect(r).toMatchObject({ ok: false, error: 'Vault is waiting for an administrator to start its AI Node' });
    expect(alerts).toEqual([expect.objectContaining({ rule: 'ai_node_start_request', subject: 'vault', title: "Vault's AI Node was asked for" })]);
    expect((await req('GET', '/v1/ai-nodes')).body.nodes.find((x: { agentId: string }) => x.agentId === 'vault').state).toBe('not-made');
    // An agent that has no node is not passed on.
    expect((await ask('hi', null, 'fabrix')).r).toMatchObject({ ok: false, error: 'fabrix does not run in an AI Node' });
  });
});
