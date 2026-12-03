import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, type AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { DEFAULT_PROVIDERS, type FabrixWebStatus, type FabrixWebThread } from '@fbrx/shared';
import { loadConfig } from '../src/config';
import { buildServer, type BuiltVirtual } from '../src/server';
import { SimulatedApplier } from '@fbrx/gate/node';
import { deviceName } from '../src/fabrix-web/service';
import { makeKernel, waitFor } from '../../../packages/core/test/helpers';
import { mockOpenAI, type MockLlm } from '../../../packages/core/test/mock-llm';
import type { Kernel } from '../../../packages/core/src/kernel';

// Fabrix on your network: the server's Fabrix page for phones, with the directory's people signing in, each with
// their own chats, and the AI doing for each what they may do in the console.
let dir: string;
let s: BuiltVirtual;
let kernel: Kernel;
let cleanupKernel: () => Promise<void>;
let llm: MockLlm;
let page: FastifyInstance;
let admin = '';

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const p = (probe.address() as AddressInfo).port;
      probe.close(() => resolve(p));
    });
  });
const req = async (method: string, url: string, token: string | null, payload?: unknown) => {
  const r = await s.app.inject({ method: method as 'GET', url, headers: token ? { authorization: `Bearer ${token}` } : {}, payload: payload as never });
  return { status: r.statusCode, body: r.body ? JSON.parse(r.body) : null };
};
/** A phone: its cookie, kept between calls. */
const phone = () => {
  let jar = '';
  const call = async (method: string, url: string, payload?: unknown, headers: Record<string, string> = {}) => {
    const r = await page.inject({ method: method as 'GET', url, headers: { ...(jar ? { cookie: jar } : {}), 'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Version/18.0 Mobile/15E148 Safari/604.1', ...headers }, payload: payload as never });
    const set = r.headers['set-cookie'];
    if (set) jar = String(Array.isArray(set) ? set[0] : set).split(';')[0];
    return { status: r.statusCode, body: r.body ? JSON.parse(r.body) : null, cookie: set ? String(set) : null };
  };
  return { call, signIn: (username: string, password: string) => call('POST', '/api/sign-in', { username, password }) };
};
/** Sends a message from a phone and waits for the answer. */
const ask = async (p: ReturnType<typeof phone>, message: string, conversationId?: string) => {
  const sent = await p.call('POST', '/api/chats', { message, ...(conversationId ? { conversationId } : {}) });
  expect(sent.status).toBe(200);
  const id = sent.body.conversationId as string;
  const thread = await waitFor(async () => {
    const t = (await p.call('GET', `/api/chats/${id}`)).body as FabrixWebThread;
    return !t.run && t.messages.some((m) => m.role === 'assistant') ? t : null;
  });
  return { id, thread, request: llm.requests.filter((r) => r.path?.includes('/chat/completions')).at(-1)!.body };
};

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'fbrx-fabrix-web-'));
  const port = await freePort();
  ({ kernel, cleanup: cleanupKernel } = await makeKernel({ localApiPort: port }));
  kernel.localApi.setConsoleToken('fbrx_console_web');
  const tokenFile = join(dir, 'console.token');
  writeFileSync(tokenFile, 'fbrx_console_web\n', { mode: 0o600 });
  llm = await mockOpenAI(() => ({ text: 'Here is what I know.' }));
  kernel.settings.update({ ai: { defaultProvider: 'mock', defaultModel: 'm', providers: [...DEFAULT_PROVIDERS, { id: 'mock', type: 'openai-compatible', name: 'Mock', enabled: true, baseUrl: `${llm.url}/v1`, cloud: false }] } });
  s = await buildServer(
    loadConfig({
      FBRX_V_DATA_DIR: dir,
      FBRX_V_ROLES: 'virtual',
      FBRX_V_DRIVER: 'simulated',
      FBRX_V_TLS: 'off',
      FBRX_V_LOG_LEVEL: 'silent',
      FBRX_V_SYS_ROOT: join(dir, 'no-sysfs'),
      FBRX_V_ADMIN_USER: 'sam',
      FBRX_V_ADMIN_PASSWORD: 'correct horse battery',
      FBRX_V_CORE_URL: `http://127.0.0.1:${port}/`,
      FBRX_V_CORE_TOKEN_FILE: tokenFile,
    }),
    {},
  );
  admin = (await s.app.inject({ method: 'POST', url: '/v1/auth/login', payload: { username: 'sam', password: 'correct horse battery' } })).json().token;
  // Riley has no console access; Olly is an operator; Nell may not use Fabrix.
  await req('POST', '/v1/directory/users', admin, { username: 'riley', fullName: 'Riley Park', password: 'Riley-Pass-1234', computers: [] });
  await req('POST', '/v1/directory/users', admin, { username: 'olly', fullName: 'Olly', password: 'Olly-Pass-12345', computers: [], console: 'operator' });
  await req('POST', '/v1/directory/users', admin, { username: 'nell', fullName: 'Nell', password: 'Nell-Pass-12345', computers: [], fabrix: false });
  page = await s.ctx.fabrixWeb.server();
});
afterAll(async () => {
  await s.close();
  await llm.close();
  await cleanupKernel();
  rmSync(dir, { recursive: true, force: true });
});

describe('Fabrix on your network', () => {
  it('signs in the directory’s people who may use Fabrix, with a cookie the page alone reads', async () => {
    const p = phone();
    expect((await p.call('GET', '/api/hello')).body).toMatchObject({ name: 'Fabrix', me: null, ready: true });
    expect((await p.signIn('riley', 'wrong password')).status).toBe(401);
    const nell = await phone().signIn('nell', 'Nell-Pass-12345');
    expect(nell.status).toBe(403);
    expect(nell.body.error.message).toMatch(/turns it on for you in Directory/);
    const ok = await p.signIn('Riley', 'Riley-Pass-1234');
    expect(ok.status).toBe(200);
    expect(ok.cookie).toMatch(/HttpOnly/);
    expect(ok.cookie).toMatch(/SameSite=Strict/);
    expect((await p.call('GET', '/api/hello')).body.me).toEqual({ username: 'riley', fullName: 'Riley Park', access: 'answers', approves: false });
    // The page's sign-in is not the console's: Riley has no console access, and the cookie is no console session.
    expect((await req('GET', '/v1/auth/me', ok.cookie!.split(';')[0].split('=')[1])).status).toBe(401);
    // Administrators see which devices are signed in.
    const st = (await req('GET', '/v1/fabrix-web', admin)).body as FabrixWebStatus;
    expect(st.sessions).toEqual([expect.objectContaining({ username: 'riley', device: 'iPhone · Safari' })]);
    expect(st).toMatchObject({ enabled: false, listening: false, people: 3, ai: { installed: true, running: true } });
  });

  it('gives people without console access answers only: no tools, no memory, no help from other computers', async () => {
    kernel.memory.remember({ content: 'The server room door code is 4321', source: 'person' });
    const riley = phone();
    await riley.signIn('riley', 'Riley-Pass-1234');
    const r = await ask(riley, 'What is the server room door code?');
    expect(r.thread.messages.map((m) => [m.role, m.text])).toEqual([
      ['user', 'What is the server room door code?'],
      ['assistant', 'Here is what I know.'],
    ]);
    expect(r.request.tools ?? []).toEqual([]);
    expect(JSON.stringify(r.request)).not.toContain('4321');

    // An administrator gets the server's agent as the console gives it.
    const sam = phone();
    expect((await sam.signIn('sam', 'correct horse battery')).body.me).toMatchObject({ access: 'all', approves: true });
    const a = await ask(sam, 'What is the server room door code?');
    expect((a.request.tools ?? []).length).toBeGreaterThan(0);
    // What the server's AI remembers goes with an administrator's question (and so it was kept from Riley's).
    expect(JSON.stringify(a.request)).toContain('4321');
    // The page's audit says who asked and how much, never what.
    expect(s.ctx.audit.list(30).find((e) => e.action === 'fabrix.chat' && e.actor === 'riley')).toMatchObject({ outcome: 'success' });
    expect(JSON.stringify(s.ctx.audit.list(50))).not.toContain('door code');
  });

  it('keeps each person’s chats their own, on the page and in the console', async () => {
    const riley = phone();
    await riley.signIn('riley', 'Riley-Pass-1234');
    const mine = await ask(riley, 'Hello from my phone');
    // Carrying on in the same chat.
    await ask(riley, 'And again', mine.id);
    expect((await riley.call('GET', '/api/chats')).body.chats.map((c: { id: string }) => c.id)).toContain(mine.id);

    const olly = phone();
    expect((await olly.signIn('olly', 'Olly-Pass-12345')).body.me).toMatchObject({ access: 'all', approves: false });
    expect((await olly.call('GET', '/api/chats')).body.chats).toEqual([]);
    expect((await olly.call('GET', `/api/chats/${mine.id}`)).status).toBe(404);
    expect((await olly.call('POST', '/api/chats', { message: 'sneaky', conversationId: mine.id })).status).toBe(404);
    expect((await olly.call('DELETE', `/api/chats/${mine.id}`)).status).toBe(404);

    // The console neither lists nor opens it.
    const listed = (await req('POST', '/v1/core/call', admin, { method: 'ai.conversations.list' })).body.result as Array<{ id: string }>;
    expect(listed.map((c) => c.id)).not.toContain(mine.id);
    expect((await req('POST', '/v1/core/call', admin, { method: 'ai.conversations.get', params: { id: mine.id } })).status).toBe(403);
    expect((await req('POST', '/v1/core/call', admin, { method: 'ai.chat', params: { message: 'hi', conversationId: mine.id } })).status).toBe(403);

    // Its owner deletes it.
    expect((await riley.call('DELETE', `/api/chats/${mine.id}`)).status).toBe(200);
    expect((await riley.call('GET', `/api/chats/${mine.id}`)).status).toBe(404);
  });

  it('signs a phone out when Fabrix is taken away, the account is turned off or the password changes', async () => {
    const riley = phone();
    await riley.signIn('riley', 'Riley-Pass-1234');
    expect((await riley.call('GET', '/api/chats')).status).toBe(200);
    await req('PUT', '/v1/directory/users/riley/fabrix', admin, { on: false });
    expect((await riley.call('GET', '/api/chats')).status).toBe(401);
    await req('PUT', '/v1/directory/users/riley/fabrix', admin, { on: true });

    await riley.signIn('riley', 'Riley-Pass-1234');
    await req('PUT', '/v1/directory/users/riley', admin, { password: 'Riley-Pass-9876' });
    expect((await riley.call('GET', '/api/chats')).status).toBe(401);
    expect((await riley.signIn('riley', 'Riley-Pass-9876')).status).toBe(200);

    // An administrator signs one device out from the console.
    const id = ((await req('GET', '/v1/fabrix-web', admin)).body as FabrixWebStatus).sessions.find((x) => x.username === 'riley')!.id;
    expect((await req('DELETE', `/v1/fabrix-web/sessions/${id}`, admin)).status).toBe(200);
    expect((await riley.call('GET', '/api/chats')).status).toBe(401);
  });

  it('refuses calls another site makes a browser send, and keeps attachments to whoever added them', async () => {
    const sam = phone();
    await sam.signIn('sam', 'correct horse battery');
    expect((await sam.call('POST', '/api/chats', { message: 'hi' }, { origin: 'https://evil.example', host: 'fabrix.lan' })).status).toBe(403);
    const added = await sam.call('POST', '/api/attachments', { name: 'note.txt', data: Buffer.from('a note').toString('base64'), mime: 'text/plain' });
    expect(added.status).toBe(200);
    const olly = phone();
    await olly.signIn('olly', 'Olly-Pass-12345');
    expect((await olly.call('POST', '/api/chats', { message: 'read this', attachments: [added.body.id] })).status).toBe(400);
  });

  it('turns on for administrators, on a port of its own, and answers there', async () => {
    const port = await freePort();
    expect((await req('PUT', '/v1/fabrix-web', admin, { enabled: true, port: 9443 })).status).toBe(400);
    const on = await req('PUT', '/v1/fabrix-web', admin, { enabled: true, port });
    expect(on.status).toBe(200);
    expect(on.body).toMatchObject({ enabled: true, listening: true, port, gate: null });
    expect(on.body.urls[0]).toMatch(new RegExp(`^http://.+:${port}$`));
    expect(on.body.qr).toMatch(/^data:image\/png;base64,/);
    const hello = await fetch(`http://127.0.0.1:${port}/api/hello`);
    expect(await hello.json()).toMatchObject({ name: 'Fabrix', me: null });
    // A port another program has.
    const taken = await freePort();
    const blocker = createServer().listen(taken, '0.0.0.0');
    await new Promise((r) => blocker.once('listening', r));
    try {
      const r = await req('PUT', '/v1/fabrix-web', admin, { port: taken });
      expect(r.status).toBe(409);
      expect(r.body.error.message).toMatch(/taken by another program/);
    } finally {
      blocker.close();
    }
    expect((await req('PUT', '/v1/fabrix-web', admin, { enabled: false })).body).toMatchObject({ enabled: false, listening: false });
    page = await s.ctx.fabrixWeb.server();
    // Operators look; only administrators change it or see who is signed in.
    const op = (await s.app.inject({ method: 'POST', url: '/v1/auth/login', payload: { username: 'olly', password: 'Olly-Pass-12345' } })).json().token;
    expect((await req('PUT', '/v1/fabrix-web', op, { enabled: true })).status).toBe(403);
    expect((await req('GET', '/v1/fabrix-web', op)).body.sessions).toEqual([]);
  });

  it('names devices well enough to tell them apart', () => {
    expect(deviceName('Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36')).toBe('Android · Chrome');
    expect(deviceName('Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) Version/18.0 Safari/604.1')).toBe('iPad · Safari');
    expect(deviceName(undefined)).toBe('A device');
  });
});

describe('Fabrix on your network on a gate', () => {
  let g: BuiltVirtual;
  let gdir: string;
  beforeAll(async () => {
    gdir = mkdtempSync(join(tmpdir(), 'fbrx-fabrix-gate-'));
    g = await buildServer(
      loadConfig({
        FBRX_V_DATA_DIR: gdir,
        FBRX_V_ROLES: 'gate',
        FBRX_V_GATE: 'simulated',
        FBRX_V_GATE_WAN: 'eno1',
        FBRX_V_GATE_LAN: 'eno2',
        FBRX_V_GATE_FIRST: 'commit',
        FBRX_V_TLS: 'off',
        FBRX_V_LOG_LEVEL: 'silent',
        FBRX_V_SYS_ROOT: join(gdir, 'no-sysfs'),
        FBRX_V_ADMIN_USER: 'sam',
        FBRX_V_ADMIN_PASSWORD: 'correct horse battery',
        FBRX_V_CORE_TOKEN_FILE: join(gdir, 'none.token'),
      }),
      { gateApplier: new SimulatedApplier() },
    );
  });
  afterAll(async () => {
    await g.close();
    rmSync(gdir, { recursive: true, force: true });
  });

  it('lets each network reach it by a name of its own, once the commit is made', async () => {
    const token = (await g.app.inject({ method: 'POST', url: '/v1/auth/login', payload: { username: 'sam', password: 'correct horse battery' } })).json().token as string;
    const call = async (method: string, url: string) => {
      const r = await g.app.inject({ method: method as 'GET', url, headers: { authorization: `Bearer ${token}` } });
      return { status: r.statusCode, body: r.json() };
    };
    const before = (await call('GET', '/v1/fabrix-web')).body as FabrixWebStatus;
    expect(before.gate).toEqual({ closed: ['lan'], named: false, pending: false });
    expect(before.urls).toEqual(['http://192.168.1.1:443']);
    expect((await call('POST', '/v1/fabrix-web/gate')).body).toEqual({ added: 1 });
    expect((await call('POST', '/v1/fabrix-web/gate')).body).toEqual({ added: 0 });
    const c = g.ctx.gate!.engine.candidate();
    expect(c.firewall.rules.filter((r) => r.id.startsWith('fbrx-fabrix-'))).toEqual([expect.objectContaining({ from: 'lan', to: 'gate', proto: 'tcp', ports: '443', action: 'accept' })]);
    expect(c.dns.aliases).toEqual(['fabrix']);
    // Nothing changes on the network until the commit.
    expect(((await call('GET', '/v1/fabrix-web')).body as FabrixWebStatus).gate).toEqual({ closed: ['lan'], named: false, pending: true });
    await g.ctx.gate!.engine.commit({ by: 'sam', comment: 'Fabrix on your network' });
    const after = (await call('GET', '/v1/fabrix-web')).body as FabrixWebStatus;
    expect(after.gate).toEqual({ closed: [], named: true, pending: false });
    expect(after.urls[0]).toBe('http://fabrix.lan:443');
  });
});
