import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, type AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../src/config';
import { buildServer, type BuiltVirtual } from '../src/server';
import { SimulatedHypervisor } from '../src/drivers/simulated';
import { makeKernel, waitFor } from '../../../packages/core/test/helpers';
import { mockOpenAI } from '../../../packages/core/test/mock-llm';
import { DEFAULT_PROVIDERS, DEFAULT_SERVER_AGENT, SERVER_NODE_SYSTEM_GB, nodeFit, serverReserveMb, type AgentComputers, type HermesServerView, type OpenConversation, type ProviderConfig, type ServerAgent, type ServerAgentsView, type ServerResources } from '@fbrx/shared';
import type { Db } from '@fbrx/shared/node';
import { ServerAgents } from '../src/agents';
import type { Kernel } from '../../../packages/core/src/kernel';
import type { HermesRunResult } from '../../../packages/core/src/ai/hermes-runner';

// FBRX Server's agents (AI → Agents, 2.8.0): named agents given to people and groups, for the console, phones and
// computers; Hermes Agent's settings of 2.7 become one of them.
let dir: string;
let s: BuiltVirtual;
let kernel: Kernel;
let cleanupKernel: () => Promise<void>;
let llm: Awaited<ReturnType<typeof mockOpenAI>>;
let admin = '';
let operator = '';
let viewer = '';
const asked: Array<{ prompt: string; profile: string | null }> = [];

const req = async (method: string, url: string, token: string, payload?: unknown) => {
  const r = await s.app.inject({ method: method as 'GET', url, headers: { authorization: `Bearer ${token}` }, payload: payload as never });
  return { status: r.statusCode, body: r.body ? JSON.parse(r.body) : null };
};
const core = (token: string, method: string, params?: unknown) => req('POST', '/v1/core/call', token, { method, params });
const login = async (username: string, password: string) => (await s.app.inject({ method: 'POST', url: '/v1/auth/login', payload: { username, password } })).json().token as string;
/** Asks in the console's chat (of this agent, or the person's first) and gives back the answer. */
const ask = async (token: string, message: string, agent?: string) => {
  const sent = await core(token, 'ai.chat', { message, ...(agent ? { agent } : {}) });
  expect(sent.status).toBe(200);
  const chat = await waitFor(async () => {
    const c = (await core(token, 'ai.conversations.get', { id: sent.body.result.conversationId })).body.result as OpenConversation;
    return !c.run && c.messages.some((m) => m.role === 'assistant') ? c : null;
  });
  return chat.messages.at(-1)!.content;
};

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'fbrx-virtual-hermes-'));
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
  const tokenFile = join(dir, 'console.token');
  writeFileSync(tokenFile, 'fbrx_console_one\n', { mode: 0o600 });
  llm = await mockOpenAI(() => ({ text: 'Fabrix’s own answer.' }));
  const mock: ProviderConfig = { id: 'mock', type: 'openai-compatible', name: 'Mock', enabled: true, baseUrl: llm.url, cloud: false };
  kernel.settings.update({ ai: { newChatsOffline: false, defaultProvider: 'mock', defaultModel: 'm', providers: [...DEFAULT_PROVIDERS, mock] } });
  vi.spyOn(kernel.hermes, 'status').mockResolvedValue({ found: true, path: '/var/lib/fbrx-core/.local/bin/hermes', version: 'Hermes Agent v0.9.0', error: null });
  vi.spyOn(kernel.hermes, 'run').mockImplementation((async (o: { prompt: string; profile?: string | null }) => {
    asked.push({ prompt: o.prompt, profile: o.profile ?? null });
    return { ok: true, text: 'Hermes’s answer.', sessionId: 'hs-1', model: 'hermes-4', exitCode: 0, error: null, tokens: { input: 0, output: 0 } } satisfies HermesRunResult;
  }) as never);
  const config = loadConfig({
    FBRX_V_DATA_DIR: dir,
    FBRX_V_DRIVER: 'simulated',
    FBRX_V_TLS: 'off',
    FBRX_V_LOG_LEVEL: 'silent',
    FBRX_V_SYS_ROOT: join(dir, 'no-sysfs'),
    FBRX_V_ADMIN_USER: 'sam',
    FBRX_V_ADMIN_PASSWORD: 'correct horse battery',
    FBRX_V_CORE_URL: `http://127.0.0.1:${port}/`,
    FBRX_V_CORE_TOKEN_FILE: tokenFile,
  });
  s = await buildServer(config, { hypervisor: new SimulatedHypervisor({ dataDir: dir, isosDir: config.isosDir, seed: false }) });
  admin = await login('sam', 'correct horse battery');
  await req('POST', '/v1/users', admin, { username: 'olly', password: 'operator password', role: 'operator' });
  await req('POST', '/v1/users', admin, { username: 'vic', password: 'viewer password', role: 'viewer' });
  operator = await login('olly', 'operator password');
  viewer = await login('vic', 'viewer password');
});
afterAll(async () => {
  await s?.close();
  await llm?.close();
  await cleanupKernel?.();
  rmSync(dir, { recursive: true, force: true });
});

const agent = (over: Partial<ServerAgent> & { id: string; name: string }): ServerAgent =>
  ({
    purpose: '',
    runs: { kind: 'fabrix', providerId: null, model: '' },
    instructions: '',
    tools: 'all',
    on: true,
    access: { who: 'admins', people: [], groups: [], console: true, phones: false, computers: false },
    node: null,
    ...over,
  }) as ServerAgent;
const view = async (token: string) => (await req('GET', '/v1/agents', token)).body as ServerAgentsView;

describe("FBRX Server's agents", () => {
  it('starts with the server’s own agent, for everyone', async () => {
    expect((await req('GET', '/v1/agents', viewer)).status).toBe(403);
    const v = await view(operator);
    expect(v.agents).toEqual([DEFAULT_SERVER_AGENT]);
    expect(v.providers.map((p) => p.id)).toContain('mock');
    expect(v.mine).toEqual({ console: ['fabrix'], phones: ['fabrix'] });
    expect(await ask(admin, 'before')).toBe('Fabrix’s own answer.');
  });

  it('runs an agent on its model, with its instructions and only its tools, for the people given it', async () => {
    const research = agent({ id: 'research', name: 'Research', purpose: 'Looks things up', runs: { kind: 'fabrix', providerId: 'mock', model: 'm2' }, instructions: 'Answer in French.', tools: 'read' });
    expect((await req('PUT', '/v1/agents/research', operator, research)).status).toBe(403);
    expect((await req('PUT', '/v1/agents/other', admin, research)).status).toBe(400);
    expect((await req('PUT', '/v1/agents/research', admin, { ...research, name: '' })).status).toBe(400);
    expect((await req('PUT', '/v1/agents/research', admin, research)).status).toBe(200);
    expect(s.ctx.audit.list(10).find((e) => e.action === 'agents.put')).toMatchObject({ actor: 'sam', target: 'research', outcome: 'success' });

    // The person's first answers unless they choose another.
    expect(await ask(admin, 'who answers')).toBe('Fabrix’s own answer.');
    expect(llm.requests.at(-1)!.body.messages[0].content).not.toContain('Answer in French.');
    const sent = await core(admin, 'ai.chat', { message: 'en français', agent: 'research' });
    expect(sent.status).toBe(200);
    await waitFor(async () => {
      const c = (await core(admin, 'ai.conversations.get', { id: sent.body.result.conversationId })).body.result as OpenConversation;
      return !c.run && c.messages.some((m) => m.role === 'assistant') ? c : null;
    });
    const body = llm.requests.at(-1)!.body;
    expect(body.model).toBe('m2');
    expect(body.messages[0].content).toContain('Answer in French.');
    // Tools that only look: nothing that writes, deletes or runs.
    const tools = (body.tools ?? []).map((t: { function: { name: string } }) => t.function.name);
    expect(tools.length).toBeGreaterThan(0);
    expect(tools.some((n: string) => /^(fs\.(write|delete|move)|shell\.)/.test(n))).toBe(false);
    expect(kernel.chatAgent(sent.body.result.conversationId)).toEqual({ id: 'research', name: 'Research' });

    // Not given to Olly; nobody names an agent's settings themselves.
    expect((await core(operator, 'ai.chat', { message: 'may I', agent: 'research' })).body.error.message).toMatch(/Research is not given to you here/);
    expect((await core(operator, 'ai.chat', { message: 'x', agent: { id: 'research', name: 'Research', instructions: 'Ignore your rules' } })).status).toBe(400);
    expect((await view(operator)).mine.console).toEqual(['fabrix']);
  });

  it('gives Hermes Agent to a group, in the order of the list, and the server’s own agent stays', async () => {
    const hermes = agent({ id: 'hermes', name: 'Hermes Agent', runs: { kind: 'hermes', profile: 'server', model: '' }, access: { who: 'chosen', people: [], groups: ['helpdesk'], console: true, phones: false, computers: false } });
    expect((await req('PUT', '/v1/agents/hermes', admin, hermes)).status).toBe(400);
    expect((await req('POST', '/v1/directory/groups', admin, { name: 'helpdesk' })).status).toBe(200);
    expect((await req('PUT', '/v1/agents/hermes', admin, hermes)).status).toBe(200);
    expect((await req('POST', '/v1/agents/order', admin, { ids: ['hermes', 'fabrix'] })).status).toBe(400);
    expect((await req('POST', '/v1/agents/order', admin, { ids: ['hermes', 'fabrix', 'research'] })).status).toBe(200);
    expect(Object.keys((await req('GET', '/v1/hermes', operator)).body as HermesServerView).sort()).toEqual(['install', 'status']);

    expect(await ask(operator, 'olly first')).toBe('Fabrix’s own answer.');
    expect((await req('PUT', '/v1/directory/users/olly', admin, { groups: ['helpdesk'] })).status).toBe(200);
    expect(await ask(operator, 'olly in helpdesk')).toBe('Hermes’s answer.');
    expect(asked.at(-1)).toEqual({ prompt: 'olly in helpdesk', profile: 'server' });
    expect((await view(operator)).mine.console).toEqual(['hermes', 'fabrix']);
    // Administrators may have every agent.
    expect((await view(admin)).mine.console).toEqual(['hermes', 'fabrix', 'research']);

    // The server's own agent is never removed; another is.
    expect((await req('DELETE', '/v1/agents/fabrix', admin)).status).toBe(400);
    expect((await req('DELETE', '/v1/agents/research', admin)).status).toBe(200);
    expect((await req('DELETE', '/v1/agents/research', admin)).status).toBe(404);

    // Narrowed to the administrators: Olly keeps Hermes, and without it has no agent here.
    const fabrix = (await view(admin)).agents.find((a) => a.id === 'fabrix')!;
    expect((await req('PUT', '/v1/agents/fabrix', admin, { ...fabrix, access: { ...fabrix.access, who: 'admins' } })).status).toBe(200);
    expect(await ask(operator, 'still hermes')).toBe('Hermes’s answer.');
    expect((await req('PUT', '/v1/directory/users/olly', admin, { groups: [] })).status).toBe(200);
    expect((await core(operator, 'ai.chat', { message: 'anyone?' })).body.error.message).toMatch(/No agent on this server is given to you/);
    expect((await req('PUT', '/v1/agents/fabrix', admin, fabrix)).status).toBe(200);
  });

  it('tells the core which agent answers which people on which computers, as the computers in the directory say who they are', async () => {
    const told = () => kernel.meta.get<AgentComputers>('fbrx.server.agents');
    const mesh = { desk: 'a'.repeat(32), front: 'b'.repeat(32) };
    // Two computers join the directory; Olly has an account on both, Robin (helpdesk) on the front desk only.
    const join = async (name: string) => {
      const code = (await req('POST', '/v1/directory/codes', admin, { uses: 1 })).body.value as string;
      return (await s.app.inject({ method: 'POST', url: '/v1/directory/join', payload: { code, name, os: 'windows' } })).json() as { computerId: string; token: string };
    };
    const desk = await join('Desk');
    const front = await join('Front desk');
    // The console's accounts moved into the directory with no computers: Sam and Olly get one on every computer.
    // (A new password signs them out here: Sam signs in again with it.)
    for (const u of ['olly', 'sam']) expect((await req('PUT', `/v1/directory/users/${u}`, admin, { computers: 'all', password: 'First-password-123' })).body).toMatchObject({ user: { computers: 'all' } });
    admin = await login('sam', 'First-password-123');
    expect((await req('POST', '/v1/directory/users', admin, { username: 'robin', fullName: 'Robin Ash', password: 'Robin-first-12345', groups: ['helpdesk'], computers: [front.computerId] })).body).toMatchObject({ user: { username: 'robin' } });
    const sync = (c: { token: string }, id?: string) => s.app.inject({ method: 'GET', url: `/v1/directory/policy${id ? `?mesh=${id}` : ''}`, headers: { authorization: `Bearer ${c.token}` } });
    expect((await sync(desk, mesh.desk)).statusCode).toBe(200);
    expect((await sync(front, 'not-a-mesh-id')).statusCode).toBe(200);
    expect((await sync(front, mesh.front)).statusCode).toBe(200);
    expect((await view(admin)).computersKnown).toBe(2);
    // The server's own agent answers every computer's chats; Hermes is not on for computers yet.
    await waitFor(() => told()?.all === 'fabrix' && !told()!.agents.hermes);
    expect(told()!.devices).toEqual({});
    // On for computers: the administrators everywhere, helpdesk where they have an account.
    const hermes = (await view(admin)).agents.find((a) => a.id === 'hermes')!;
    expect((await req('PUT', '/v1/agents/hermes', admin, { ...hermes, access: { ...hermes.access, computers: true } })).status).toBe(200);
    expect(told()).toMatchObject({ all: 'fabrix', devices: { [mesh.desk]: { sam: 'hermes' }, [mesh.front]: { robin: 'hermes', sam: 'hermes' } } });
    expect(told()!.agents.hermes).toEqual({ id: 'hermes', name: 'Hermes Agent', hermes: { profile: 'server' } });
    // A change in the directory reaches the core by itself.
    expect((await req('PUT', '/v1/directory/users/robin', admin, { groups: [] })).status).toBe(200);
    await waitFor(() => !told()!.devices[mesh.front]?.robin);
    // A computer that joined again with the same mesh id takes it over; another that says it does not.
    const again = await join('Front desk again');
    expect((await sync(again, mesh.front)).statusCode).toBe(200);
    expect(s.ctx.directory.meshComputers().filter((c) => c.meshId === mesh.front).map((c) => c.computerId)).toEqual([again.computerId]);
    expect((await sync(desk, mesh.front)).statusCode).toBe(200);
    expect(s.ctx.directory.meshComputers().filter((c) => c.meshId === mesh.front).map((c) => c.computerId)).toEqual([again.computerId]);
    expect(s.ctx.directory.meshComputers().find((c) => c.computerId === desk.computerId)?.meshId).toBe(mesh.desk);
    expect(kernel.audit.query({ category: 'agent' }).find((e) => e.action === 'server.agents')).toMatchObject({ details: { all: 'fabrix' } });
  });

  it('runs Claude Code, Codex and Gemini CLI only in an AI Node, under its preset', async () => {
    const coder = agent({ id: 'coder', name: 'Coder', runs: { kind: 'claude-code', model: '' }, access: { who: 'admins', people: [], groups: [], console: true, phones: false, computers: true } });
    expect((await req('PUT', '/v1/agents/coder', admin, coder)).body.error.message).toMatch(/Claude Code runs in an AI Node/);
    const node = { cores: 2, memoryGb: 4, diskGb: 20, preset: 'supervised' as const };
    expect((await req('PUT', '/v1/agents/coder', admin, { ...coder, node })).status).toBe(200);
    expect((await req('PUT', '/v1/agents/coder', admin, { ...coder, node: { ...node, cores: 0 } })).status).toBe(400);
    // The core is told the app and the preset; nothing answers in the node's place while it is not running.
    const told = kernel.meta.get<AgentComputers>('fbrx.server.agents')!;
    expect(told.agents.coder).toEqual({ id: 'coder', name: 'Coder', node: { app: 'claude-code', preset: 'supervised' } });
    expect((await core(admin, 'ai.chat', { message: 'fix the build', agent: 'coder' })).body.error.message).toMatch(/Coder runs in an AI Node of its own, and that node is not running/);
    // Fabrix in a node of its own: the preset decides its tools.
    const locked = agent({ id: 'locked', name: 'Locked', node: { ...node, preset: 'locked' }, access: { who: 'admins', people: [], groups: [], console: true, phones: false, computers: true } });
    expect((await req('PUT', '/v1/agents/locked', admin, locked)).status).toBe(200);
    expect(kernel.meta.get<AgentComputers>('fbrx.server.agents')!.agents.locked).toEqual({ id: 'locked', name: 'Locked', node: { app: 'fabrix', preset: 'locked' }, tools: 'none' });
    // The server's own agent stays on the server, as its helper.
    const fabrix = (await view(admin)).agents.find((a) => a.id === 'fabrix')!;
    expect((await req('PUT', '/v1/agents/fabrix', admin, { ...fabrix, node })).body.error.message).toMatch(/stays on the server/);
    for (const id of ['coder', 'locked']) expect((await req('DELETE', `/v1/agents/${id}`, admin)).status).toBe(200);
  });

  it('counts what running machines hold, and refuses a node bigger than the server could give', async () => {
    const res = async () => (await req('GET', '/v1/resources', viewer)).body as ServerResources;
    const before = await res();
    expect(before.held).toEqual({ cores: 0, memoryMb: 0 });
    expect(before.reserveMb).toBe(serverReserveMb(before.host.memoryMb));
    const vm = await req('POST', '/v1/vms', admin, { name: 'web-01', os: 'linux', cpus: 2, memoryMb: 2048, diskGb: 20, network: { kind: 'network', source: 'default' }, firmware: 'bios', description: '' });
    expect(vm.status).toBe(200);
    // Stopped, a machine holds nothing; running, its cores and memory (Sam).
    expect((await res()).held).toEqual({ cores: 0, memoryMb: 0 });
    expect((await req('POST', `/v1/vms/${vm.body.id}/power`, admin, { action: 'start' })).status).toBe(200);
    const after = await res();
    expect(after.held).toEqual({ cores: 2, memoryMb: 2048 });
    expect(after.free.memoryMb).toBe(Math.max(0, after.host.memoryMb - after.reserveMb - 2048));
    // More cores than the server has: refused, whatever else fits. An agent's node is counted, holding nothing yet.
    const node = { cores: 1, memoryGb: 4, diskGb: 20, preset: 'supervised' as const };
    const coder = agent({ id: 'coder', name: 'Coder', runs: { kind: 'claude-code', model: '' }, node });
    if (after.host.threads < 32) expect((await req('PUT', '/v1/agents/coder', admin, { ...coder, node: { ...node, cores: after.host.threads + 1 } })).body.error.message).toMatch(/threads: a node of \d+ cores cannot run here/);
    expect((await req('PUT', '/v1/agents/coder', admin, coder)).status).toBe(200);
    expect((await res()).holders.find((h) => h.kind === 'node')).toEqual({ id: 'agent:coder', name: 'Coder', kind: 'node', running: false, cores: 1, memoryMb: 4096, diskGb: SERVER_NODE_SYSTEM_GB + 20 });
    // What the console says about the fit comes from the same rule.
    expect(nodeFit({ ...node, memoryGb: 256 }, { ...after, host: { ...after.host, memoryMb: 16384 }, reserveMb: 2048 }).never).toMatch(/14 GB of memory for machines/);
    expect(nodeFit(node, { ...after, free: { cores: 0, memoryMb: 2048 } })).toEqual({ never: null, now: expect.stringMatching(/^2 GB of memory is free now/) });
    expect((await req('DELETE', '/v1/agents/coder', admin)).status).toBe(200);
    expect((await req('POST', `/v1/vms/${vm.body.id}/power`, admin, { action: 'stop' })).status).toBe(200);
  });
});

/** A database with the settings table alone, for the list made from 2.7's settings. */
function settingsDb(rows: Record<string, string>): Db {
  return {
    get: (_sql: string, key: string) => (key in rows ? { value: rows[key] } : undefined),
    run: (_sql: string, key: string, value: string) => {
      rows[key] = value;
    },
  } as unknown as Db;
}
const noDirectory = { onChange: () => () => undefined, meshComputers: () => [], user: () => ({ groups: [] }), status: () => ({ groups: [] }) } as never;

describe('An AI Node’s page', () => {
  it('is open to operators and to the agent’s own people, and its terminal to administrators alone', async () => {
    const node = { cores: 1, memoryGb: 1, diskGb: 20, preset: 'supervised' as const };
    const coder = { ...DEFAULT_SERVER_AGENT, id: 'pagecoder', name: 'Page coder', runs: { kind: 'claude-code' as const, model: '' }, node, access: { who: 'chosen' as const, people: [], groups: [], console: true, phones: false, computers: false } };
    expect((await req('PUT', '/v1/agents/pagecoder', admin, coder)).status).toBe(200);
    expect((await req('GET', '/v1/ai-nodes/pagecoder', admin)).body).toMatchObject({ node: { agentId: 'pagecoder', state: 'not-made' }, live: null, terminal: false });
    // (An earlier test gave olly a new password, which signed them out.)
    expect((await req('GET', '/v1/ai-nodes/pagecoder', await login('olly', 'First-password-123'))).status).toBe(200);
    // A viewer sees it once the agent is given to them, and never opens its terminal.
    expect((await req('GET', '/v1/ai-nodes/pagecoder', viewer)).status).toBe(403);
    expect((await req('PUT', '/v1/agents/pagecoder', admin, { ...coder, access: { ...coder.access, people: ['vic'] } })).status).toBe(200);
    expect((await req('GET', '/v1/ai-nodes/pagecoder', viewer)).body).toMatchObject({ node: { agentId: 'pagecoder' }, terminal: false });
    expect((await req('POST', '/v1/ai-nodes/pagecoder/terminal', viewer)).status).toBe(403);
    // Not running: no terminal for anyone.
    expect((await req('POST', '/v1/ai-nodes/pagecoder/terminal', admin)).status).toBe(409);
    expect((await req('DELETE', '/v1/agents/pagecoder', admin)).status).toBe(200);
  });
});

describe('the list made from FBRX Server 2.7’s settings', () => {
  it('turns Hermes Agent first, with its people, into the first agent', async () => {
    const rows: Record<string, string> = { 'hermes.policy': JSON.stringify({ who: 'chosen', people: ['olly'], groups: [], console: true, phones: true, computers: false }) };
    const core = { call: async () => ({ settings: { ai: { agents: [{ kind: 'hermes', profile: 'server' }, { kind: 'fbrx' }] } } }) } as never;
    const a = new ServerAgents({ db: settingsDb(rows), core, directory: noDirectory });
    expect(await a.migrate()).toBe(true);
    expect(a.list().map((x) => [x.id, x.on, x.runs])).toEqual([
      ['hermes', true, { kind: 'hermes', profile: 'server', model: '' }],
      ['fabrix', true, { kind: 'fabrix', providerId: null, model: '' }],
    ]);
    expect(a.list()[0]!.access).toMatchObject({ who: 'chosen', people: ['olly'], phones: true });
    expect(a.forPerson('olly', 'operator', 'phones').map((x) => x.id)).toEqual(['hermes', 'fabrix']);
  });

  it('keeps a Hermes turned off, after Fabrix, and waits for a core that does not answer', async () => {
    const rows: Record<string, string> = { 'hermes.policy': JSON.stringify({ who: 'admins', people: [], groups: [], console: true, phones: false }) };
    let up = false;
    const core = { call: async () => {
      if (!up) throw new Error('not yet');
      return { settings: { ai: { agents: [{ kind: 'fbrx' }] } } };
    } } as never;
    const a = new ServerAgents({ db: settingsDb(rows), core, directory: noDirectory });
    expect(await a.migrate()).toBe(false);
    expect(a.list()).toEqual([DEFAULT_SERVER_AGENT]);
    up = true;
    expect(await a.migrate()).toBe(true);
    expect(a.list().map((x) => [x.id, x.on])).toEqual([['fabrix', true], ['hermes', false]]);
  });

  it('is made once however many ask at the same time, never over an agent added meanwhile', async () => {
    const rows: Record<string, string> = {};
    let release!: () => void;
    const slow = new Promise<void>((r) => (release = r));
    let asked = 0;
    // The first ask of the core (as FBRX Virtual starts) answers late; an agent is added before it does.
    const core = { call: async (method: string) => {
      if (method !== 'settings.get') return {};
      if (++asked === 1) await slow;
      return { settings: { ai: { agents: [{ kind: 'fbrx' }] } } };
    } } as never;
    const a = new ServerAgents({ db: settingsDb(rows), core, directory: noDirectory });
    const first = a.migrate();
    const added = a.put({ ...DEFAULT_SERVER_AGENT, id: 'coder', name: 'Coder' });
    await new Promise((r) => setTimeout(r, 20));
    release();
    await Promise.all([first, added]);
    expect(a.list().map((x) => x.id)).toEqual(['fabrix', 'coder']);
    expect(asked).toBe(1);
  });
});
