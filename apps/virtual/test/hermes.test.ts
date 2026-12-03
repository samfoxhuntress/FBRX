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
import { DEFAULT_PROVIDERS, type HermesServerView, type OpenConversation, type ProviderConfig } from '@fbrx/shared';
import type { Kernel } from '../../../packages/core/src/kernel';
import type { HermesRunResult } from '../../../packages/core/src/ai/hermes-runner';

// Hermes Agent on FBRX Server: the console turns it on, says whose chats it answers, and passes that on to the core.
let dir: string;
let s: BuiltVirtual;
let kernel: Kernel;
let cleanupKernel: () => Promise<void>;
let llm: Awaited<ReturnType<typeof mockOpenAI>>;
let admin = '';
let operator = '';
let viewer = '';
const asked: string[] = [];

const req = async (method: string, url: string, token: string, payload?: unknown) => {
  const r = await s.app.inject({ method: method as 'GET', url, headers: { authorization: `Bearer ${token}` }, payload: payload as never });
  return { status: r.statusCode, body: r.body ? JSON.parse(r.body) : null };
};
const core = (token: string, method: string, params?: unknown) => req('POST', '/v1/core/call', token, { method, params });
const login = async (username: string, password: string) => (await s.app.inject({ method: 'POST', url: '/v1/auth/login', payload: { username, password } })).json().token as string;
/** Asks in the console's chat and gives back the answer. */
const ask = async (token: string, message: string) => {
  const sent = await core(token, 'ai.chat', { message });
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
  vi.spyOn(kernel.hermes, 'run').mockImplementation((async (o: { prompt: string }) => {
    asked.push(o.prompt);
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

describe('Hermes Agent on FBRX Server', () => {
  it('is off until an administrator turns it on, and shows whether the AI role has it', async () => {
    expect((await req('GET', '/v1/hermes', viewer)).status).toBe(403);
    const v = (await req('GET', '/v1/hermes', operator)).body as HermesServerView;
    expect(v).toMatchObject({ on: false, status: { found: true, version: 'Hermes Agent v0.9.0' }, policy: { who: 'admins', console: true, phones: false }, install: 'sudo -u fbrx-hermes -H bash', mine: { console: false } });
    expect(await ask(admin, 'before')).toBe('Fabrix’s own answer.');
    expect((await req('PUT', '/v1/hermes', operator, { on: true })).status).toBe(403);
    expect((await req('PUT', '/v1/hermes', admin, { on: true, first: true, profile: 'server' })).status).toBe(200);
    expect(kernel.settings.get().ai.agents).toEqual([{ kind: 'hermes', profile: 'server' }, { kind: 'fbrx' }]);
    expect(s.ctx.audit.list(10).find((e) => e.action === 'hermes.update')).toMatchObject({ actor: 'sam', target: 'first', outcome: 'success' });
    expect((await req('PUT', '/v1/hermes', admin, { profile: 'not a profile!' })).status).toBe(400);
  });

  it('answers the administrators’ chats, then the people and groups chosen', async () => {
    expect(await ask(admin, 'from sam')).toBe('Hermes’s answer.');
    expect(await ask(operator, 'from olly')).toBe('Fabrix’s own answer.');
    expect(asked).toEqual(['from sam']);
    expect(((await req('GET', '/v1/hermes', operator)).body as HermesServerView).mine.console).toBe(false);

    // A group: Olly's.
    expect((await req('POST', '/v1/directory/groups', admin, { name: 'helpdesk' })).status).toBe(200);
    expect((await req('PUT', '/v1/hermes', admin, { policy: { who: 'chosen', people: [], groups: ['nobody'], console: true, phones: false } })).status).toBe(400);
    expect((await req('PUT', '/v1/hermes', admin, { policy: { who: 'chosen', people: [], groups: ['helpdesk'], console: true, phones: false } })).status).toBe(200);
    expect(await ask(operator, 'still not olly')).toBe('Fabrix’s own answer.');
    expect((await req('PUT', '/v1/directory/users/olly', admin, { groups: ['helpdesk'] })).status).toBe(200);
    expect(await ask(operator, 'olly in helpdesk')).toBe('Hermes’s answer.');
    expect(((await req('GET', '/v1/hermes', operator)).body as HermesServerView).mine.console).toBe(true);

    // By name, and the console's chats off altogether.
    expect((await req('PUT', '/v1/hermes', admin, { policy: { who: 'chosen', people: ['olly'], groups: [], console: true, phones: false } })).status).toBe(200);
    expect(await ask(operator, 'olly by name')).toBe('Hermes’s answer.');
    expect((await req('PUT', '/v1/hermes', admin, { policy: { who: 'everyone', people: [], groups: [], console: false, phones: true } })).status).toBe(200);
    expect(await ask(admin, 'console off')).toBe('Fabrix’s own answer.');
    expect(s.ctx.hermes.allows('olly', 'operator', 'phones')).toBe(true);
    expect(s.ctx.hermes.allows('olly', 'operator', 'console')).toBe(false);
  });

  it('tells the core which people on which computers it answers, as the computers in the directory say who they are', async () => {
    const told = () => kernel.meta.get<{ all: boolean; devices: Record<string, string[]> }>('fbrx.hermes.computers');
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
    // Not on for computers yet: the core is told nobody.
    expect((await req('PUT', '/v1/hermes', admin, { policy: { who: 'chosen', people: [], groups: ['helpdesk'], console: true, phones: false, computers: false } })).status).toBe(200);
    expect(told()).toEqual({ all: false, devices: {} });
    expect(((await req('GET', '/v1/hermes', admin)).body as HermesServerView).computersKnown).toBe(2);
    // On for computers: the administrators everywhere, helpdesk where they have an account.
    expect((await req('PUT', '/v1/hermes', admin, { policy: { who: 'chosen', people: [], groups: ['helpdesk'], console: true, phones: false, computers: true } })).status).toBe(200);
    expect(told()).toEqual({ all: false, devices: { [mesh.desk]: ['olly', 'sam'], [mesh.front]: ['olly', 'robin', 'sam'] } });
    // A change in the directory reaches the core by itself.
    expect((await req('PUT', '/v1/directory/users/robin', admin, { groups: [] })).status).toBe(200);
    await waitFor(() => !told()!.devices[mesh.front]!.includes('robin'));
    // A computer that joined again with the same mesh id takes it over.
    const again = await join('Front desk again');
    expect((await sync(again, mesh.front)).statusCode).toBe(200);
    expect(s.ctx.directory.meshComputers().filter((c) => c.meshId === mesh.front).map((c) => c.computerId)).toEqual([again.computerId]);
    // Another computer that says the same mesh id (one that joined before it last synced) does not take it over.
    expect((await sync(desk, mesh.front)).statusCode).toBe(200);
    expect(s.ctx.directory.meshComputers().filter((c) => c.meshId === mesh.front).map((c) => c.computerId)).toEqual([again.computerId]);
    expect(s.ctx.directory.meshComputers().find((c) => c.computerId === desk.computerId)?.meshId).toBe(mesh.desk);
    // Everyone: every computer that may chat here.
    expect((await req('PUT', '/v1/hermes', admin, { policy: { who: 'everyone', people: [], groups: [], console: true, phones: false, computers: true } })).status).toBe(200);
    expect(told()).toEqual({ all: true, devices: {} });
    expect(kernel.audit.query({ category: 'agent' }).find((e) => e.action === 'hermes.computers')).toMatchObject({ details: { all: true } });
  });

  it('puts Hermes second or turns it off, and who it answers stays for next time', async () => {
    // Second in line: Fabrix's own agent answers first.
    const v = (await req('PUT', '/v1/hermes', admin, { first: false })).body as HermesServerView;
    expect(v).toMatchObject({ on: true, first: false, profile: 'server' });
    expect(kernel.settings.get().ai.agents).toEqual([{ kind: 'fbrx' }, { kind: 'hermes', profile: 'server' }]);
    expect((await req('PUT', '/v1/hermes', admin, { on: false })).status).toBe(200);
    expect(kernel.settings.get().ai.agents).toEqual([{ kind: 'fbrx' }]);
    // Who it answers stays for next time, and goes to the standby with the server's settings.
    expect(s.ctx.hermes.policy().who).toBe('everyone');
    expect((await req('PUT', '/v1/hermes', admin, { computers: true })).status).toBe(400);
  });
});
