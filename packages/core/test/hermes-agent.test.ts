import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { DEFAULT_PROVIDERS, type ProviderConfig } from '@fbrx/shared';
import { HermesConnection, hermesArgs, parseHermesLine, type HermesRunResult, type HermesStreamEvent } from '../src/ai/hermes-runner';
import { makeKernel, waitFor } from './helpers';
import { mockOpenAI } from './mock-llm';

const mock = (id: string, url: string): ProviderConfig => ({ id, type: 'openai-compatible', name: id, enabled: true, baseUrl: `${url}/v1`, cloud: false });
const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

describe('Hermes Agent through its command line', () => {
  it('asks one question at a time, in its session, with its events as JSON lines', () => {
    expect(hermesArgs({ prompt: 'Hello' }).args).toEqual(['chat', '-q', 'Hello', '--format', 'stream-json']);
    expect(hermesArgs({ prompt: 'Again', sessionId: '20260225_143052_a1b2c3', profile: 'work', model: 'hermes-4' }).args).toEqual([
      '--profile',
      'work',
      'chat',
      '-q',
      'Again',
      '--format',
      'stream-json',
      '--resume',
      '20260225_143052_a1b2c3',
      '--model',
      'hermes-4',
    ]);
    // A long question goes through its standard input, never through a shell.
    const long = hermesArgs({ prompt: 'x'.repeat(30_000) });
    expect(long.args).toEqual(['chat', '--query-file', '-', '--format', 'stream-json']);
    expect(long.stdin).toHaveLength(30_000);
  });

  it('reads what Hermes Agent says while it works', () => {
    expect(parseHermesLine('{"type":"system","subtype":"init","model":"hermes-4","session_id":"s1","timestamp":1}')).toEqual({ kind: 'init', sessionId: 's1', model: 'hermes-4' });
    expect(parseHermesLine('{"type":"text","text":"Hel"}')).toEqual({ kind: 'text', text: 'Hel' });
    expect(parseHermesLine('{"type":"tool_use","name":"terminal","input":{"command":"df -h"}}')).toEqual({ kind: 'tool', name: 'terminal', input: { command: 'df -h' } });
    expect(parseHermesLine('{"type":"tool_result","name":"terminal","output":"ok","duration_ms":12,"is_error":false}')).toEqual({ kind: 'tool-done', name: 'terminal', output: 'ok', failed: false, durationMs: 12 });
    expect(parseHermesLine('{"type":"result","session_id":"s1","exit_code":0,"text":"Hello","tokens":{"input":10,"output":3}}')).toMatchObject({ kind: 'result', text: 'Hello', sessionId: 's1', exitCode: 0, tokens: { input: 10, output: 3 } });
    expect(parseHermesLine('not json')).toBeNull();
    expect(parseHermesLine('{"type":"something_new"}')).toBeNull();
  });

  it('runs it, follows its answer as it comes, and stops it when asked', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'fbrx-hermes-'));
    dirs.push(dir);
    // A pretend hermes: it prints what Hermes Agent's stream-json mode prints, slowly when asked to wait.
    const fake = join(dir, 'hermes.js');
    writeFileSync(
      fake,
      `const args = process.argv.slice(2);
const q = args[args.indexOf('-q') + 1];
const say = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
// Ready for Ctrl+C before it says anything (a chat can be stopped on its first line).
if (q === 'wait') process.on('SIGINT', () => process.exit(130));
say({ type: 'system', subtype: 'init', model: 'hermes-4', session_id: args.includes('--resume') ? args[args.indexOf('--resume') + 1] : 'new-session', timestamp: 1 });
if (q === 'wait') setInterval(() => {}, 1000);
else {
  say({ type: 'tool_use', name: 'terminal', input: { command: 'uptime' } });
  say({ type: 'tool_result', name: 'terminal', output: 'up 3 days', duration_ms: 5, is_error: false });
  say({ type: 'text', text: 'Up for ' });
  say({ type: 'text', text: '3 days.' });
  say({ type: 'result', session_id: 'new-session', exit_code: 0, text: 'Up for 3 days.', tokens: { input: 20, output: 4 } });
}`,
    );
    const viaNode = ((_cmd: string, args: readonly string[], opts: object) => spawn(process.execPath, [fake, ...args], opts)) as unknown as typeof spawn;
    const hermes = new HermesConnection({ spawnImpl: viaNode });
    const events: HermesStreamEvent[] = [];
    const r = await hermes.run({ command: fake, prompt: 'How long has it been up?', cwd: dir, signal: new AbortController().signal, onEvent: (e) => events.push(e) });
    expect(r).toMatchObject({ ok: true, text: 'Up for 3 days.', sessionId: 'new-session', model: 'hermes-4', exitCode: 0, tokens: { input: 20, output: 4 } });
    expect(events.map((e) => e.kind)).toEqual(['init', 'tool', 'tool-done', 'text', 'text']);
    // Stopped by the person.
    const stop = new AbortController();
    const waiting = hermes.run({ command: fake, prompt: 'wait', cwd: dir, signal: stop.signal, onEvent: () => undefined });
    setTimeout(() => stop.abort(), 300);
    expect(await waiting).toMatchObject({ ok: false, error: 'Canceled' });
    // Not installed.
    expect(await new HermesConnection().run({ command: join(dir, 'no-hermes'), prompt: 'hi', cwd: dir, signal: new AbortController().signal, onEvent: () => undefined })).toMatchObject({ ok: false, error: expect.stringMatching(/not installed/) });
  });

  it('waits for a slow hermes --version, and says so when it does not answer instead of a made-up exit code', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'fbrx-hermes-'));
    dirs.push(dir);
    // A pretend hermes that takes a while to start (as on Windows, the first times), or never answers.
    const fake = join(dir, 'hermes.js');
    writeFileSync(fake, `if (process.env.FBRX_TEST_HERMES_HANG) setInterval(() => {}, 1000); else setTimeout(() => console.log('Hermes Agent v1.2.3'), 400);`);
    let starts = 0;
    const viaNode = ((_cmd: string, args: readonly string[], opts: object) => (starts++, spawn(process.execPath, [fake, ...args], opts))) as unknown as typeof spawn;
    const slow = new HermesConnection({ spawnImpl: viaNode, versionWaitMs: 10_000 });
    // Two pages asking at once start it once.
    const [a, b] = await Promise.all([slow.status(fake), slow.status(fake)]);
    expect(a).toMatchObject({ found: true, version: 'Hermes Agent v1.2.3', error: null });
    expect(b).toBe(a);
    expect(starts).toBe(1);
    process.env.FBRX_TEST_HERMES_HANG = '1';
    try {
      const stuck = await new HermesConnection({ spawnImpl: viaNode, versionWaitMs: 300 }).status(fake);
      expect(stuck).toMatchObject({ found: true, version: null, error: expect.stringMatching(/^hermes --version did not answer within \d+ seconds/) });
      expect(stuck.error).not.toMatch(/-1/);
    } finally {
      delete process.env.FBRX_TEST_HERMES_HANG;
    }
  });
});

describe('Hermes Agent behind the chat', () => {
  /** A pretend Hermes Agent: says what it is told to, and remembers the sessions it was asked to carry on in. */
  const pretend = (reply: (prompt: string) => Partial<HermesRunResult> & { events?: HermesStreamEvent[] }) => {
    const asked: Array<{ prompt: string; sessionId: string | null | undefined; profile: string | null | undefined }> = [];
    const run = async (o: { prompt: string; sessionId?: string | null; profile?: string | null; onEvent: (e: HermesStreamEvent) => void }): Promise<HermesRunResult> => {
      asked.push({ prompt: o.prompt, sessionId: o.sessionId, profile: o.profile });
      const r = reply(o.prompt);
      for (const e of r.events ?? []) o.onEvent(e);
      return { ok: true, text: '', sessionId: 'hs-1', model: 'hermes-4', exitCode: 0, error: null, tokens: { input: 0, output: 0 }, ...r };
    };
    return { asked, run };
  };

  it('answers as the primary agent, in the same chat, and carries on in its session', async () => {
    const { kernel, cleanup } = await makeKernel();
    try {
      const h = pretend((prompt) => ({
        text: prompt.includes('again') ? 'Still 3 days.' : 'Up for 3 days.',
        events: [
          { kind: 'init', sessionId: 'hs-1', model: 'hermes-4' },
          { kind: 'tool', name: 'terminal', input: { command: 'uptime' } },
          { kind: 'tool-done', name: 'terminal', output: 'up 3 days', failed: false, durationMs: 4 },
          { kind: 'text', text: 'Up for 3 days.' },
        ],
      }));
      vi.spyOn(kernel.hermes, 'run').mockImplementation(h.run as never);
      kernel.settings.update({ ai: { newChatsOffline: false, agents: [{ kind: 'hermes', profile: 'work' }, { kind: 'fbrx' }] } });
      const first = await kernel.agent.start({ message: 'How long has this computer been up?', origin: 'user', actor: 'u' }).done;
      expect(first).toMatchObject({ status: 'completed', answer: 'Up for 3 days.' });
      const answer = kernel.conversations.get(first.conversationId).messages.at(-1)!;
      expect(answer).toMatchObject({ role: 'assistant', content: 'Up for 3 days.', providerId: 'hermes', model: 'Hermes Agent · hermes-4' });
      expect(answer.toolCalls).toEqual([expect.objectContaining({ name: 'hermes.terminal', status: 'succeeded', output: 'up 3 days' })]);
      expect(h.asked[0]).toMatchObject({ sessionId: null, profile: 'work' });
      // The next message carries on in Hermes's session.
      const second = await kernel.agent.start({ message: 'And again?', conversationId: first.conversationId, origin: 'user', actor: 'u' }).done;
      expect(second.answer).toBe('Still 3 days.');
      expect(h.asked[1]).toMatchObject({ sessionId: 'hs-1', prompt: 'And again?' });
      expect(kernel.audit.query({ category: 'agent' }).find((e) => e.action === 'run.completed')).toMatchObject({ details: expect.objectContaining({ provider: 'hermes' }) });
    } finally {
      await cleanup();
    }
  });

  it('hands the message to the next agent when one cannot answer, either way round', async () => {
    const { kernel, cleanup } = await makeKernel();
    const llm = await mockOpenAI(() => ({ text: 'From FBRX’s own agent.' }));
    try {
      kernel.settings.update({ ai: { newChatsOffline: false, defaultProvider: 'mock', defaultModel: 'm', providers: [...DEFAULT_PROVIDERS, mock('mock', llm.url)], agents: [{ kind: 'hermes' }, { kind: 'fbrx' }] } });
      // Hermes is not installed: FBRX's own agent answers.
      const gone = pretend(() => ({ ok: false, text: '', sessionId: null, error: 'Hermes Agent is not installed on this computer (the hermes command was not found)' }));
      vi.spyOn(kernel.hermes, 'run').mockImplementation(gone.run as never);
      const r = await kernel.agent.start({ message: 'Hello there', origin: 'user', actor: 'u' }).done;
      expect(r).toMatchObject({ status: 'completed', answer: 'From FBRX’s own agent.' });
      // The person's message is in the chat once.
      expect(kernel.conversations.get(r.conversationId).messages.filter((m) => m.role === 'user')).toHaveLength(1);
      expect(kernel.audit.query({ category: 'agent' }).find((e) => e.action === 'run.fallback')).toMatchObject({ details: expect.objectContaining({ from: 'hermes', to: 'fbrx' }) });

      // FBRX's own agent first, failing: Hermes is the secondary, and it gets what was said so far.
      const failing = await mockOpenAI(() => ({ fail: 500 }));
      const second = pretend(() => ({ text: 'Hermes here.' }));
      vi.spyOn(kernel.hermes, 'run').mockImplementation(second.run as never);
      kernel.settings.update({ ai: { providers: [...DEFAULT_PROVIDERS, mock('mock', failing.url)], agents: [{ kind: 'fbrx' }, { kind: 'hermes' }] } });
      const r2 = await kernel.agent.start({ message: 'Still there?', conversationId: r.conversationId, origin: 'user', actor: 'u' }).done;
      expect(r2).toMatchObject({ status: 'completed', answer: 'Hermes here.' });
      expect(second.asked[0].prompt).toMatch(/This chat so far, for context:[\s\S]*Hello there[\s\S]*From FBRX’s own agent\.[\s\S]*Still there\?$/);
      await failing.close();
    } finally {
      await llm.close();
      await cleanup();
    }
  });

  it('is never behind a chat it could not be held to: narrowed runs, offline chats and automations', async () => {
    const { kernel, cleanup } = await makeKernel();
    const llm = await mockOpenAI(() => ({ text: 'FBRX’s own answer.' }));
    try {
      const h = pretend(() => ({ text: 'Hermes answer.' }));
      vi.spyOn(kernel.hermes, 'run').mockImplementation(h.run as never);
      kernel.settings.update({ ai: { newChatsOffline: false, defaultProvider: 'mock', defaultModel: 'm', providers: [...DEFAULT_PROVIDERS, mock('mock', llm.url)], agents: [{ kind: 'hermes' }, { kind: 'fbrx' }] } });
      expect((await kernel.agent.start({ message: 'answers only', origin: 'user', actor: 'console:riley@fabrix', limits: { tools: 'none', assist: false, memory: false } }).done).answer).toBe('FBRX’s own answer.');
      // The model picked in the chat is FBRX's own agent's, in its turn: Hermes still answers first.
      expect((await kernel.agent.start({ message: 'this model', origin: 'user', actor: 'u', providerId: 'mock', model: 'm' }).done).answer).toBe('Hermes answer.');
      h.asked.length = 0;
      // An offline chat never goes to the cloud, and Hermes may use a cloud model: FBRX's own agent answers it.
      const offline = await kernel.agent.start({ message: 'offline', origin: 'user', actor: 'u', offline: true }).done;
      expect(offline.answer).toBe('FBRX’s own answer.');
      const online = await kernel.agent.start({ message: 'online', origin: 'user', actor: 'u' }).done;
      kernel.agent.setOffline(online.conversationId, true);
      expect((await kernel.agent.start({ message: 'now offline', conversationId: online.conversationId, origin: 'user', actor: 'u' }).done).answer).toBe('FBRX’s own answer.');
      expect(h.asked.map((a) => a.prompt)).toEqual(['online']);
      h.asked.length = 0;
      expect((await kernel.agent.start({ message: 'an automation', origin: 'scheduler', actor: 'automation:x' }).done).answer).toBe('FBRX’s own answer.');
      expect(h.asked).toEqual([]);
      // Below Ultra, FBRX's own agent answers.
      await kernel.call('edition.choose', { tier: 'basic' }, { origin: 'user', actor: 'u' });
      expect((await kernel.agent.start({ message: 'on Pro', origin: 'user', actor: 'u' }).done).answer).toBe('FBRX’s own answer.');
      expect(h.asked).toEqual([]);
    } finally {
      await llm.close();
      await cleanup();
    }
  });

  it('on FBRX Server answers the people the console allows, and computers’ chats only when the settings say so', async () => {
    const { kernel, cleanup } = await makeKernel({ server: true });
    const llm = await mockOpenAI(() => ({ text: 'FBRX’s own answer.' }));
    try {
      const h = pretend(() => ({ text: 'Hermes answer.' }));
      vi.spyOn(kernel.hermes, 'run').mockImplementation(h.run as never);
      kernel.settings.update({ ai: { newChatsOffline: false, defaultProvider: 'mock', defaultModel: 'm', providers: [...DEFAULT_PROVIDERS, mock('mock', llm.url)], agents: [{ kind: 'hermes' }, { kind: 'fbrx' }] } });
      const ask = (message: string, o: { origin: 'user' | 'remote'; actor: string; hermes?: boolean }) => kernel.agent.start({ message, ...o }).done.then((r) => r.answer);
      // The console said this person may: Hermes answers. Not said: FBRX's own agent.
      expect(await ask('allowed', { origin: 'user', actor: 'console:sam', hermes: true })).toBe('Hermes answer.');
      expect(await ask('not allowed', { origin: 'user', actor: 'console:robin' })).toBe('FBRX’s own answer.');
      // Through the API, only the console may say which agent (AI → Agents) a chat is with, and how it runs.
      const hermesAgent = { id: 'hermes', name: 'Hermes Agent', hermes: { profile: 'server' } };
      await kernel.call('ai.chat', { message: 'from the api', agent: hermesAgent }, { origin: 'api', actor: 'localapi:full' });
      const r = (await kernel.call('ai.chat', { message: 'from the console', agent: hermesAgent }, { origin: 'user', actor: 'console:sam' })) as { conversationId: string };
      await waitFor(() => h.asked.some((a) => a.prompt === 'from the console'));
      await new Promise((r) => setTimeout(r, 300));
      expect(h.asked.map((a) => a.prompt)).toEqual(['allowed', 'from the console']);
      expect(kernel.chatAgent(r.conversationId)).toEqual({ id: 'hermes', name: 'Hermes Agent' });
      // A computer's chat (FBRX Endpoint's on this server): only when the server's console lets that person have it.
      expect(await ask('a computer', { origin: 'remote', actor: 'mesh:desk' })).toBe('FBRX’s own answer.');
      expect(await ask('a computer again', { origin: 'remote', actor: 'mesh:desk', hermes: true })).toBe('Hermes answer.');
      // No edition gate on the server: FBRX Server's console decides.
      expect(h.asked.at(-1)!.prompt).toBe('a computer again');
    } finally {
      await llm.close();
      await cleanup();
    }
  });
});
