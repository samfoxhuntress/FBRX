import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { DEFAULT_PROVIDERS, type OpenConversation } from '@fbrx/shared';
import { freePort, makeKernel, waitFor, USER } from './helpers';
import type { Kernel } from '../src/kernel';

/** A scriptable OpenAI-compatible model: a tool call, or an answer in a few pieces. */
async function model(reply: (body: any) => { tool?: { name: string; args: unknown }; text?: string }) {
  const requests: any[] = [];
  const server: Server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    if (req.url?.endsWith('/models')) return res.writeHead(200, { 'content-type': 'application/json', connection: 'close' }).end(JSON.stringify({ data: [{ id: 'big-model' }] }));
    const body = JSON.parse(Buffer.concat(chunks).toString() || '{}');
    requests.push(body);
    const r = reply(body);
    res.writeHead(200, { 'content-type': 'text/event-stream', connection: 'close' });
    const send = (d: unknown) => res.write(`data: ${JSON.stringify(d)}\n\n`);
    if (r.tool) {
      send({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: `call_${requests.length}`, type: 'function', function: { name: r.tool.name, arguments: JSON.stringify(r.tool.args) } }] } }] });
      send({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] });
    } else {
      for (const word of (r.text ?? '').split(/(?<= )/)) send({ choices: [{ index: 0, delta: { content: word } }] });
      send({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] });
    }
    res.end('data: [DONE]\n\n');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, requests, close: () => new Promise<void>((r) => server.close(() => r())) };
}

let laptop: Awaited<ReturnType<typeof makeKernel>>;
let server: Awaited<ReturnType<typeof makeKernel>>;
let kl: Kernel;
let ks: Kernel;
let big: Awaited<ReturnType<typeof model>>;
let script: (body: any) => ReturnType<Parameters<typeof model>[0]> = () => ({ text: 'Hello from the server.' });
let serverOnLaptop = '';
let laptopOnServer = '';

const lastUser = (body: any) => [...body.messages].reverse().find((m: any) => m.role === 'user')?.content ?? '';

beforeAll(async () => {
  big = await model((b) => script(b));
  laptop = await makeKernel();
  server = await makeKernel({ server: true });
  kl = laptop.kernel;
  ks = server.kernel;
  const [lp, sp] = [await freePort(), await freePort()];
  kl.settings.update({ mesh: { enabled: true, port: lp }, general: { deviceName: 'laptop' } });
  // An FBRX Server with the AI role announces it over FBRX Mesh.
  ks.settings.update({ mesh: { enabled: true, port: sp, assist: { roles: ['virtual', 'ai'] } as never }, general: { deviceName: 'office-server' } });
  await waitFor(() => kl.mesh.running && ks.mesh.running);
  ks.settings.update({ ai: { defaultProvider: 'big', defaultModel: 'big-model', providers: [...DEFAULT_PROVIDERS, { id: 'big', type: 'openai-compatible', name: 'Big', enabled: true, baseUrl: big.url, cloud: false }] } });
  const pairing = (await ks.call('mesh.startPairing', undefined, USER)) as any;
  serverOnLaptop = ((await kl.call('mesh.pair', { code: pairing.code, host: `127.0.0.1:${sp}` }, USER)) as any).id;
  laptopOnServer = (await waitFor(() => ks.mesh.devices().find((d) => d.name === 'laptop')))!.id;
  // Its roles are learned as it pairs, so it is a choice for chats at once.
  await waitFor(() => kl.chatServers().length > 0);
}, 60_000);

afterAll(async () => {
  await laptop?.cleanup();
  await server?.cleanup();
  await big?.close();
}, 60_000);

describe("FBRX Endpoint's chat on an FBRX Server", () => {
  it('lists the paired FBRX Servers with the AI role', async () => {
    expect(await kl.call('ai.servers', undefined, USER)).toEqual([{ id: serverOnLaptop, name: 'office-server', online: true }]);
    // A server lists none (its own chats run on it).
    expect(await ks.call('ai.servers', undefined, USER)).toEqual([]);
  });

  it("runs the server's whole agent, shows it in this chat, and carries on there", async () => {
    await ks.call('mesh.setPermissions', { id: laptopOnServer, permissions: { ask: true, approve: true } }, USER);
    let turn = 0;
    script = (b) => (lastUser(b).includes('again') ? { text: 'Still on the server.' } : ++turn === 1 ? { tool: { name: 'time__now', args: {} } } : { text: 'It is late, says the server.' });
    // The laptop has no AI of its own here: only the server's agent can answer.
    const r = await kl.agent.runToCompletion({ message: 'What time is it?', origin: 'user', actor: 'test', server: serverOnLaptop });
    expect(r).toMatchObject({ status: 'completed', answer: 'It is late, says the server.' });
    const open = (await kl.call('ai.conversations.get', { id: r.conversationId }, USER)) as OpenConversation;
    expect(open.server).toEqual({ id: serverOnLaptop, name: 'office-server' });
    expect(open.messages.map((m) => m.role)).toEqual(['user', 'assistant', 'assistant']);
    expect(open.messages[1].toolCalls).toEqual([expect.objectContaining({ name: 'time.now', status: 'succeeded' })]);
    expect(open.messages[2]).toMatchObject({ content: 'It is late, says the server.', providerId: 'server', model: 'big-model · office-server' });

    // On the server: the chat is the laptop's, run by its agent as a request from the laptop.
    const remote = ks.conversations.list().find((c) => c.title.startsWith('What time'))!;
    expect(ks.meta.get(`serverchat.owner.${remote.id}`)).toBe(laptopOnServer);
    expect(ks.audit.query({ category: 'mesh' }).find((e) => e.action === 'server.chat.started')).toMatchObject({ actor: 'mesh:laptop' });

    // A follow-up carries on in the same chat on the server, which remembers the first question.
    const again = await kl.agent.runToCompletion({ message: 'And again?', conversationId: r.conversationId, origin: 'user', actor: 'test' });
    expect(again.answer).toBe('Still on the server.');
    expect(ks.conversations.list().filter((c) => c.title.startsWith('What time'))).toHaveLength(1);
    expect(JSON.stringify(big.requests.at(-1).messages)).toContain('What time is it?');

    // The chat is the laptop's own: the server's console neither lists, opens nor writes in it.
    expect(((await ks.call('ai.conversations.list', undefined, USER)) as any[]).map((c) => c.id)).not.toContain(remote.id);
    await expect(ks.call('ai.conversations.get', { id: remote.id }, USER)).rejects.toThrow(/belongs to a computer/);
    await expect(ks.call('ai.chat', { conversationId: remote.id, message: 'Hi' }, USER)).rejects.toThrow(/belongs to a computer/);

    // Cleaned up on the server: the next message starts a new chat there, with what was said so far.
    ks.conversations.delete(remote.id);
    const after = await kl.agent.runToCompletion({ message: 'One more time, again?', conversationId: r.conversationId, origin: 'user', actor: 'test' });
    expect(after.status).toBe('completed');
    expect(lastUser(big.requests.at(-1))).toMatch(/This chat so far, for context:\nPerson: What time is it\?\n[\s\S]*Assistant: Still on the server\.\n\nOne more time, again\?$/);
  }, 30_000);

  it("asks the server's questions here, and the answer goes back to the server", async () => {
    // Adding a task asks first on the server.
    const policy = structuredClone(ks.policy.policy);
    policy.rules = policy.rules.filter((r) => r.id !== 'builtin-workspace');
    ks.policy.updateLocal(policy);
    let turn = 0;
    script = () => (++turn === 1 ? { tool: { name: 'workspace__add_task', args: { title: 'Order toner' } } } : { text: 'Added it on the server.' });
    const run = kl.agent.start({ message: 'Add a task to order toner', origin: 'user', actor: 'test', server: serverOnLaptop });
    const here = await waitFor(() => kl.approvals.list()[0] ?? null);
    expect(here).toMatchObject({ runId: run.runId, server: 'office-server', toolTitle: expect.stringMatching(/on office-server$/), reason: expect.stringMatching(/^On office-server: /) });
    expect(ks.approvals.list()).toHaveLength(1);
    kl.approvals.resolve(here.id, 'approve', 'test');
    expect(await run.done).toMatchObject({ status: 'completed', answer: 'Added it on the server.' });
    expect(ks.workspace.listTasks().map((t) => t.title)).toContain('Order toner');
    expect(kl.workspace.listTasks().map((t) => t.title)).not.toContain('Order toner');
    // The tool's last state is kept in the chat here.
    const open = (await kl.call('ai.conversations.get', { id: run.conversationId }, USER)) as OpenConversation;
    expect(open.messages.find((m) => m.toolCalls?.length)?.toolCalls?.[0]).toMatchObject({ name: 'workspace.add_task', status: 'succeeded' });

    // Without Approve, the question waits for the server, and an answer from there carries the run on.
    await ks.call('mesh.setPermissions', { id: laptopOnServer, permissions: { approve: false } }, USER);
    turn = 0;
    const second = kl.agent.start({ message: 'Add a task to order paper', origin: 'user', actor: 'test', server: serverOnLaptop });
    const there = await waitFor(() => ks.approvals.list()[0] ?? null);
    await waitFor(() => kl.agent.activityIn(second.conversationId)?.steps.some((st) => /Waiting for office-server to approve/.test(st.detail)));
    expect(kl.approvals.list()).toEqual([]);
    ks.approvals.resolve(there.id, 'approve', 'admin');
    expect(await second.done).toMatchObject({ status: 'completed' });
  }, 30_000);

  it('stops on the server when stopped here', async () => {
    const policy = structuredClone(ks.policy.policy);
    policy.rules = policy.rules.filter((r) => r.id !== 'builtin-workspace');
    ks.policy.updateLocal(policy);
    await ks.call('mesh.setPermissions', { id: laptopOnServer, permissions: { approve: true } }, USER);
    script = () => ({ tool: { name: 'workspace__add_task', args: { title: 'Never added' } } });
    const run = kl.agent.start({ message: 'Add a task and wait', origin: 'user', actor: 'test', server: serverOnLaptop });
    await waitFor(() => ks.approvals.list()[0] ?? null);
    kl.agent.cancel(run.runId);
    expect((await run.done).status).toBe('cancelled');
    // The run there stops too, and its question goes with it.
    await waitFor(() => ks.approvals.list().length === 0);
    await waitFor(() => kl.approvals.list().length === 0);
    expect(ks.workspace.listTasks().map((t) => t.title)).not.toContain('Never added');
  }, 30_000);

  it('only for computers the server lets ask, in their own chats, and with text only', async () => {
    await ks.call('mesh.setPermissions', { id: laptopOnServer, permissions: { ask: false } }, USER);
    const r = await kl.agent.runToCompletion({ message: 'Hello?', origin: 'user', actor: 'test', server: serverOnLaptop });
    expect(r).toMatchObject({ status: 'failed', error: expect.stringMatching(/^office-server has not let this computer run chats there yet\. On office-server, give this computer "Ask this computer's agent"/) });
    await ks.call('mesh.setPermissions', { id: laptopOnServer, permissions: { ask: true } }, USER);
    // Another computer's chat on the server is not this one's to carry on.
    const other = ks.conversations.create('Someone else', 'user', false).id;
    await expect(kl.mesh.call(serverOnLaptop, 'server.chat.start', { message: 'Read it', conversationId: other })).rejects.toThrow(/not on this server/);
    // Files stay on this computer.
    const att = await kl.call('ai.attachments.add', { name: 'notes.txt', data: Buffer.from('hi').toString('base64') }, USER);
    await expect(kl.call('ai.chat', { message: 'Read this', attachments: [(att as any).id], server: serverOnLaptop }, USER)).rejects.toThrow(/Files stay on this computer/);
    // Automations and other computers' requests run here, whatever Settings → Agent says.
    kl.settings.update({ ai: { server: serverOnLaptop } });
    expect((kl.agent as any).serverFor({ message: 'x', origin: 'scheduler', actor: 'automation:x' })).toBeNull();
    expect((kl.agent as any).serverFor({ message: 'x', origin: 'user', actor: 'test' })).toBe(serverOnLaptop);
    expect((kl.agent as any).serverFor({ message: 'x', origin: 'user', actor: 'test', server: null })).toBeNull();
    kl.settings.update({ ai: { server: null } });
  }, 30_000);

  it('has the agent the server’s console gives each person answer, on their computers', async () => {
    await ks.call('mesh.setPermissions', { id: laptopOnServer, permissions: { ask: true, approve: true } }, USER);
    script = () => ({ text: 'The server’s own answer.' });
    const asked: Array<{ prompt: string; profile: string | null }> = [];
    const hermes = vi.spyOn(ks.hermes, 'run').mockImplementation((async (o: { prompt: string; profile?: string | null }) => {
      asked.push({ prompt: o.prompt, profile: o.profile ?? null });
      return { ok: true, text: 'Hermes on the server.', sessionId: 'hs-1', model: 'hermes-4', exitCode: 0, error: null, tokens: { input: 0, output: 0 } };
    }) as never);
    const person = vi.spyOn(kl, 'chatPerson').mockReturnValue('robin');
    ks.settings.update({ ai: { newChatsOffline: false } });
    const ask = async (message: string) => (await kl.agent.runToCompletion({ message, origin: 'user', actor: 'test', server: serverOnLaptop, offline: false })).answer;
    const console = { origin: 'user' as const, actor: 'console:agents' };
    const agents = { hermes: { id: 'hermes', name: 'Hermes Agent', purpose: 'Hermes on the server', hermes: { profile: 'server' } }, fabrix: { id: 'fabrix', name: 'Fabrix' } };
    try {
      // Nobody told the server's core yet: its own agent answers, and the laptop's settings say so.
      expect(await ask('before')).toBe('The server’s own answer.');
      expect(await kl.call('ai.servers.agents', { id: serverOnLaptop }, USER)).toEqual({ name: expect.any(String), unavailable: null, answers: ['fbrx'], hermesThere: false, agent: null });
      // Only the server's console says who: not the API, not the computers.
      const rule = { agents, all: 'fabrix', devices: { [laptopOnServer]: { robin: 'hermes' } } };
      await expect(ks.call('ai.server.agents', rule, { origin: 'api', actor: 'localapi:full' })).rejects.toThrow(/can only be performed|Only FBRX Server/);
      await expect(kl.call('ai.server.agents', rule, console)).rejects.toThrow(/Only FBRX Server/);
      // Robin on this laptop has Hermes, with its profile.
      await ks.call('ai.server.agents', rule, console);
      expect(await ask('robin asks')).toBe('Hermes on the server.');
      expect(asked).toEqual([{ prompt: 'robin asks', profile: 'server' }]);
      expect(await kl.call('ai.servers.agents', { id: serverOnLaptop }, USER)).toMatchObject({ name: 'Hermes Agent', answers: ['hermes', 'fbrx'], agent: { id: 'hermes', name: 'Hermes Agent', purpose: 'Hermes on the server' } });
      expect(ks.audit.query({ category: 'mesh' }).find((e) => e.action === 'server.chat.started')).toMatchObject({ details: expect.objectContaining({ reportedPerson: 'robin' }) });
      // Someone else on the same laptop, or a laptop that says nobody: the agent for everyone.
      person.mockReturnValue('kai');
      expect(await ask('kai asks')).toBe('The server’s own answer.');
      person.mockReturnValue(null);
      expect(await ask('nobody asks')).toBe('The server’s own answer.');
      // Everyone's computers.
      await ks.call('ai.server.agents', { agents, all: 'hermes', devices: {} }, console);
      expect(await ask('anyone asks')).toBe('Hermes on the server.');
      // An offline chat stays with the server's own agent.
      expect((await kl.agent.runToCompletion({ message: 'offline asks', origin: 'user', actor: 'test', server: serverOnLaptop, offline: true })).answer).toBe('The server’s own answer.');
      expect(asked.map((a) => a.prompt)).toEqual(['robin asks', 'anyone asks']);
      // No agent given to anyone: the computer is told why, and nothing runs.
      await ks.call('ai.server.agents', { agents, all: null, devices: {} }, console);
      expect(await kl.call('ai.servers.agents', { id: serverOnLaptop }, USER)).toMatchObject({ unavailable: expect.stringMatching(/No agent on this server is given to you/), agent: null });
      expect(await kl.agent.runToCompletion({ message: 'may I', origin: 'user', actor: 'test', server: serverOnLaptop, offline: false })).toMatchObject({ status: 'failed', error: expect.stringMatching(/No agent on this server is given to you/) });
    } finally {
      hermes.mockRestore();
      person.mockRestore();
      ks.meta.delete('fbrx.server.agents');
    }
  }, 30_000);

  it('keeps FBRX Endpoint Essentials’ AI on the computer: no chats on a server, no other computer’s AI', async () => {
    await kl.call('edition.choose', { tier: 'essentials' }, USER);
    try {
      expect(kl.localOnlyAi()).toBe(true);
      expect(await kl.call('ai.servers', {}, USER)).toEqual([]);
      await expect(kl.call('ai.servers.agents', { id: serverOnLaptop }, USER)).rejects.toThrow(/Essentials keeps its AI on this computer/);
      await expect(kl.agent.runToCompletion({ message: 'on the server?', origin: 'user', actor: 'test', server: serverOnLaptop, offline: false })).rejects.toThrow(/Essentials keeps its AI on this computer/);
      // FBRX Server's own core is never held to it.
      expect(ks.localOnlyAi()).toBe(false);
    } finally {
      await kl.call('edition.choose', { tier: 'blackhole' }, USER);
    }
    expect(kl.localOnlyAi()).toBe(false);
  });

  it('is offered by an FBRX Server only', async () => {
    // The laptop does not run chats for other computers.
    const laptopId = ks.mesh.devices().find((d) => d.name === 'laptop')!.id;
    await kl.call('mesh.setPermissions', { id: serverOnLaptop, permissions: { ask: true } }, USER);
    await expect(ks.mesh.call(laptopId, 'server.chat.start', { message: 'Hi' })).rejects.toThrow(/Only an FBRX Server/);
  });
});
