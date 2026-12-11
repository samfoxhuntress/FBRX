import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { DEFAULT_PROVIDERS, type CliAgent, type ProviderConfig } from '@fbrx/shared';
import { CliAgentConnection, claudeReader, cliArgs, codexReader, geminiReader, type OutsideEvent, type OutsideRunResult } from '../src/ai/cli-agents';
import { makeKernel } from './helpers';
import { mockOpenAI } from './mock-llm';

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'fbrx-cli-agents-'));
  dirs.push(d);
  return d;
};
const lines = (reader: { read: (l: string) => ReturnType<ReturnType<typeof claudeReader>['read']> }, ls: unknown[]) => ls.map((l) => reader.read(JSON.stringify(l)));

describe('Claude Code, Codex and Gemini CLI, run as their makers publish them', () => {
  it('asks each one message with its own command line, in its session for the chat', () => {
    expect(cliArgs('claude-code', { prompt: 'Hello' }).args).toEqual(['-p', 'Hello', '--output-format', 'stream-json', '--verbose']);
    expect(cliArgs('claude-code', { prompt: 'Again', sessionId: 's1', model: 'opus' })).toEqual({ args: ['-p', 'Again', '--output-format', 'stream-json', '--verbose', '--model', 'opus', '--resume', 's1'], stdin: null, sessionId: 's1' });
    // A long message, or one through the Windows shell, goes through standard input.
    expect(cliArgs('claude-code', { prompt: 'x'.repeat(30_000) })).toMatchObject({ args: ['-p', '--output-format', 'stream-json', '--verbose'], stdin: 'x'.repeat(30_000) });
    expect(cliArgs('claude-code', { prompt: 'a & b', viaShell: true }).args).not.toContain('a & b');
    // Codex as OpenAI's own SDK runs it: the message on standard input, resume after the options.
    expect(cliArgs('codex', { prompt: 'Hello' })).toEqual({ args: ['exec', '--json', '--skip-git-repo-check', '-'], stdin: 'Hello', sessionId: null });
    expect(cliArgs('codex', { prompt: 'Again', sessionId: 't1', model: 'gpt-5' }).args).toEqual(['exec', '--json', '--skip-git-repo-check', '--model', 'gpt-5', 'resume', 't1', '-']);
    // Gemini CLI: a new chat gets its session id from FBRX, the next message resumes it.
    const g = cliArgs('gemini', { prompt: 'Hello' });
    expect(g.args.slice(0, 4)).toEqual(['-p', 'Hello', '--output-format', 'stream-json']);
    expect(g.args).toContain('--session-id');
    expect(g.sessionId).toMatch(/^[0-9a-f-]{36}$/);
    expect(cliArgs('gemini', { prompt: 'Again', sessionId: g.sessionId }).args).toEqual(['-p', 'Again', '--output-format', 'stream-json', '--resume', g.sessionId!]);
    expect(cliArgs('gemini', { prompt: 'a & b', viaShell: true })).toMatchObject({ args: ['-p', 'Answer the message above.', '--output-format', 'stream-json', '--session-id', expect.any(String)], stdin: 'a & b' });
  });

  it('reads Claude Code’s stream-json: its session, text, tools and result', () => {
    const r = lines(claudeReader(), [
      { type: 'system', subtype: 'init', session_id: 'c1', model: 'claude-opus-5-5', tools: [] },
      { type: 'assistant', session_id: 'c1', parent_tool_use_id: null, message: { content: [{ type: 'text', text: 'Looking.' }, { type: 'tool_use', id: 'tu1', name: 'Bash', input: { command: 'uptime' } }] } },
      { type: 'user', session_id: 'c1', parent_tool_use_id: null, message: { content: [{ type: 'tool_result', tool_use_id: 'tu1', content: [{ type: 'text', text: 'up 3 days' }], is_error: false }] } },
      { type: 'assistant', session_id: 'c1', parent_tool_use_id: 'tu9', message: { content: [{ type: 'text', text: 'a subagent' }] } },
      { type: 'result', subtype: 'success', is_error: false, result: 'Up for 3 days.', session_id: 'c1', usage: { input_tokens: 40, output_tokens: 6 } },
    ]);
    expect(r[0]).toMatchObject({ sessionId: 'c1', model: 'claude-opus-5-5', events: [{ kind: 'init', sessionId: 'c1', model: 'claude-opus-5-5' }] });
    expect(r[1].events).toEqual([{ kind: 'text', text: 'Looking.' }, { kind: 'tool', id: 'tu1', name: 'Bash', input: { command: 'uptime' } }]);
    expect(r[2].events).toEqual([{ kind: 'tool-done', id: 'tu1', output: 'up 3 days', failed: false, durationMs: null }]);
    expect(r[3].events).toEqual([]);
    expect(r[4].final).toEqual({ ok: true, text: 'Up for 3 days.', error: null, tokens: { input: 40, output: 6 } });
    expect(claudeReader().read(JSON.stringify({ type: 'result', subtype: 'error_during_execution', is_error: true, errors: ['Not logged in · Please run /login'] })).final).toMatchObject({ ok: false, error: 'Not logged in · Please run /login' });
    expect(claudeReader().read('not json')).toEqual({ events: [] });
  });

  it('reads Codex’s exec --json: its thread, its steps and the last thing it said', () => {
    const r = lines(codexReader(), [
      { type: 'thread.started', thread_id: 't1' },
      { type: 'turn.started' },
      { type: 'item.started', item: { id: 'i1', type: 'command_execution', command: 'uptime', aggregated_output: '', status: 'in_progress' } },
      { type: 'item.completed', item: { id: 'i1', type: 'command_execution', command: 'uptime', aggregated_output: 'up 3 days', exit_code: 0, status: 'completed' } },
      { type: 'item.completed', item: { id: 'i2', type: 'file_change', changes: [{ path: 'notes.md', kind: 'update' }], status: 'completed' } },
      { type: 'item.completed', item: { id: 'i3', type: 'agent_message', text: 'Up for 3 days.' } },
      { type: 'turn.completed', usage: { input_tokens: 30, cached_input_tokens: 0, output_tokens: 5, reasoning_output_tokens: 0 } },
    ]);
    expect(r[0]).toMatchObject({ sessionId: 't1', events: [{ kind: 'init', sessionId: 't1', model: null }] });
    expect(r[2].events).toEqual([{ kind: 'tool', id: 'i1', name: 'shell', input: { command: 'uptime' } }]);
    expect(r[3].events).toEqual([{ kind: 'tool-done', id: 'i1', name: 'shell', output: 'up 3 days', failed: false, durationMs: null }]);
    // A file change comes only as completed: it starts and finishes at once.
    expect(r[4].events.map((e) => e.kind)).toEqual(['tool', 'tool-done']);
    expect(r[5].events).toEqual([{ kind: 'text', text: 'Up for 3 days.' }]);
    expect(r[6].final).toEqual({ ok: true, text: 'Up for 3 days.', error: null, tokens: { input: 30, output: 5 } });
    expect(codexReader().read(JSON.stringify({ type: 'turn.failed', error: { message: 'Not logged in' } })).final).toMatchObject({ ok: false, error: 'Not logged in' });
  });

  it('reads Gemini CLI’s stream-json: its session, its text as it comes, tools and result', () => {
    const r = lines(geminiReader(), [
      { type: 'init', timestamp: 't', session_id: 'g1', model: 'gemini-3-pro' },
      { type: 'message', role: 'user', content: 'How long?' },
      { type: 'tool_use', tool_name: 'run_shell_command', tool_id: 'x1', parameters: { command: 'uptime' } },
      { type: 'tool_result', tool_id: 'x1', status: 'success', output: 'up 3 days' },
      { type: 'message', role: 'assistant', content: 'Up for ', delta: true },
      { type: 'message', role: 'assistant', content: '3 days.', delta: true },
      { type: 'result', status: 'success', stats: { total_tokens: 50, input_tokens: 44, output_tokens: 6 } },
    ]);
    expect(r[0]).toMatchObject({ sessionId: 'g1', model: 'gemini-3-pro' });
    expect(r[1].events).toEqual([]);
    expect(r[2].events).toEqual([{ kind: 'tool', id: 'x1', name: 'run_shell_command', input: { command: 'uptime' } }]);
    expect(r[3].events).toEqual([{ kind: 'tool-done', id: 'x1', output: 'up 3 days', failed: false, durationMs: null }]);
    expect(r[6].final).toEqual({ ok: true, text: 'Up for 3 days.', error: null, tokens: { input: 44, output: 6 } });
    expect(geminiReader().read(JSON.stringify({ type: 'error', severity: 'warning', message: 'slow' })).final).toBeUndefined();
  });

  it('runs an app, follows its answer as it comes, stops it when asked, and says when it is not there', async () => {
    const dir = tmp();
    // A pretend Codex: it prints what codex exec --json prints, and waits when the message says so.
    const fake = join(dir, 'codex.js');
    writeFileSync(
      fake,
      `let input = '';
process.stdin.on('data', (d) => (input += d));
process.stdin.on('end', () => {
  const args = process.argv.slice(2);
  const say = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
  const resumed = args.indexOf('resume');
  // Ready for Ctrl+C before it says anything (a chat can be stopped on its first line).
  if (input.includes('wait')) process.on('SIGINT', () => process.exit(130));
  say({ type: 'thread.started', thread_id: resumed >= 0 ? args[resumed + 1] : 'thread-new' });
  if (input.includes('wait')) { setInterval(() => {}, 1000); return; }
  say({ type: 'item.started', item: { id: 'i1', type: 'command_execution', command: 'uptime', aggregated_output: '', status: 'in_progress' } });
  say({ type: 'item.completed', item: { id: 'i1', type: 'command_execution', command: 'uptime', aggregated_output: 'up 3 days', exit_code: 0, status: 'completed' } });
  say({ type: 'item.completed', item: { id: 'i2', type: 'agent_message', text: 'You asked: ' + input.trim() } });
  say({ type: 'turn.completed', usage: { input_tokens: 9, output_tokens: 3 } });
});`,
    );
    const viaNode = ((_cmd: string, args: readonly string[], opts: object) => spawn(process.execPath, [fake, ...args], opts)) as unknown as typeof spawn;
    const cli = new CliAgentConnection({ spawnImpl: viaNode, find: () => fake });
    const events: OutsideEvent[] = [];
    const r = await cli.run('codex', { prompt: 'How long has it been up?', cwd: dir, signal: new AbortController().signal, onEvent: (e) => events.push(e) });
    expect(r).toMatchObject({ ok: true, text: 'You asked: How long has it been up?', sessionId: 'thread-new', exitCode: 0, tokens: { input: 9, output: 3 } });
    expect(events.map((e) => e.kind)).toEqual(['init', 'tool', 'tool-done', 'text']);
    expect((await cli.run('codex', { prompt: 'Again', sessionId: 'thread-7', cwd: dir, signal: new AbortController().signal, onEvent: () => undefined })).sessionId).toBe('thread-7');
    const stop = new AbortController();
    const waiting = cli.run('codex', { prompt: 'wait', cwd: dir, signal: stop.signal, onEvent: () => undefined });
    setTimeout(() => stop.abort(), 300);
    expect(await waiting).toMatchObject({ ok: false, error: 'Canceled' });
    expect(await new CliAgentConnection({ find: () => null }).run('gemini', { prompt: 'hi', cwd: dir, signal: new AbortController().signal, onEvent: () => undefined })).toMatchObject({ ok: false, error: 'Gemini CLI is not installed on this computer' });
  });

  it('asks each app whether it is signed in, and never opens its sign-in', async () => {
    const dir = tmp();
    // Pretend apps: Claude Code and Codex say, as theirs do, whether they are signed in.
    const fake = join(dir, 'app.js');
    writeFileSync(
      fake,
      `const a = process.argv.slice(2).join(' ');
if (a === '--version') { console.log(process.env.FAKE_APP + ' 1.0.0'); process.exit(0); }
if (a === 'auth status') { console.log(JSON.stringify({ loggedIn: process.env.FAKE_IN === '1', authMethod: process.env.FAKE_IN === '1' ? 'claude.ai' : 'none' })); process.exit(process.env.FAKE_IN === '1' ? 0 : 1); }
if (a === 'login status') { console.log(process.env.FAKE_IN === '1' ? 'Logged in using ChatGPT' : 'Not logged in'); process.exit(process.env.FAKE_IN === '1' ? 0 : 1); }
process.exit(2);`,
    );
    const viaNode = ((_cmd: string, args: readonly string[], opts: object) => spawn(process.execPath, [fake, ...args], opts)) as unknown as typeof spawn;
    const status = (app: CliAgent, signedIn: boolean, home = dir) =>
      new CliAgentConnection({ home, spawnImpl: viaNode, find: () => fake, env: () => ({ ...process.env, FAKE_APP: app, FAKE_IN: signedIn ? '1' : '0', GEMINI_API_KEY: '', GOOGLE_API_KEY: '' }) }).status(app);
    expect(await status('claude-code', true)).toMatchObject({ found: true, version: 'claude-code 1.0.0', signedIn: true, account: 'your Claude account', error: null });
    expect(await status('claude-code', false)).toMatchObject({ signedIn: false, error: expect.stringMatching(/^Sign in to Claude Code first: run claude in a terminal/) });
    expect(await status('codex', true)).toMatchObject({ signedIn: true, account: 'your ChatGPT account' });
    expect(await status('codex', false)).toMatchObject({ signedIn: false, error: expect.stringMatching(/codex login/) });
    // Gemini CLI: only whether its sign-in file is there (FBRX does not open it).
    expect(await status('gemini', false)).toMatchObject({ signedIn: false });
    mkdirSync(join(dir, '.gemini'));
    writeFileSync(join(dir, '.gemini', 'oauth_creds.json'), 'not FBRX’s to read');
    expect(await status('gemini', false)).toMatchObject({ signedIn: true, account: 'your Google account' });
    expect(await new CliAgentConnection({ find: () => null }).status('codex')).toMatchObject({ found: false, error: expect.stringMatching(/the codex command was not found/) });
  });
});

describe('The apps behind the chat', () => {
  /** A pretend app: answers what it is told to, and keeps the sessions it was asked to carry on in. */
  const pretend = (reply: (prompt: string, app: CliAgent) => Partial<OutsideRunResult> & { events?: OutsideEvent[] }) => {
    const asked: Array<{ app: CliAgent; prompt: string; sessionId: string | null | undefined; model: string | null | undefined }> = [];
    const run = async (app: CliAgent, o: { prompt: string; sessionId?: string | null; model?: string | null; onEvent: (e: OutsideEvent) => void }): Promise<OutsideRunResult> => {
      asked.push({ app, prompt: o.prompt, sessionId: o.sessionId, model: o.model });
      const r = reply(o.prompt, app);
      for (const e of r.events ?? []) o.onEvent(e);
      return { ok: true, text: '', sessionId: `${app}-session`, model: null, exitCode: 0, error: null, tokens: { input: 0, output: 0 }, ...r };
    };
    return { asked, run };
  };
  const mock = (id: string, url: string): ProviderConfig => ({ id, type: 'openai-compatible', name: id, enabled: true, baseUrl: `${url}/v1`, cloud: false });

  it('answers as the primary agent, says which app wrote it, and carries on in its session', async () => {
    const { kernel, cleanup } = await makeKernel();
    try {
      const app = pretend((prompt) => ({
        text: 'Up for 3 days.',
        model: 'gpt-5',
        events: [
          { kind: 'tool', id: 'i1', name: 'shell', input: { command: 'uptime' } },
          { kind: 'tool', id: 'i2', name: 'shell', input: { command: 'who' } },
          { kind: 'tool-done', id: 'i1', name: 'shell', output: 'up 3 days', failed: false, durationMs: null },
          { kind: 'tool-done', id: 'i2', name: 'shell', output: 'nobody', failed: true, durationMs: null },
          { kind: 'text', text: prompt.length ? 'Up for 3 days.' : '' },
        ],
      }));
      vi.spyOn(kernel.cliAgents, 'run').mockImplementation(app.run as never);
      kernel.settings.update({ ai: { newChatsOffline: false, agents: [{ kind: 'codex', model: 'gpt-5' }, { kind: 'fbrx' }] } });
      const first = await kernel.agent.start({ message: 'How long has this computer been up?', origin: 'user', actor: 'u' }).done;
      expect(first).toMatchObject({ status: 'completed', answer: 'Up for 3 days.' });
      const answer = kernel.conversations.get(first.conversationId).messages.at(-1)!;
      expect(answer).toMatchObject({ role: 'assistant', providerId: 'codex', model: 'Codex · gpt-5' });
      // Each step finishes by its own id, even when two of the same tool run at once.
      expect(answer.toolCalls).toEqual([expect.objectContaining({ name: 'codex.shell', status: 'succeeded', output: 'up 3 days' }), expect.objectContaining({ name: 'codex.shell', status: 'failed' })]);
      expect(answer.toolCalls![0]).not.toHaveProperty('ref');
      expect(app.asked[0]).toMatchObject({ app: 'codex', sessionId: null, model: 'gpt-5' });
      const second = await kernel.agent.start({ message: 'And now?', conversationId: first.conversationId, origin: 'user', actor: 'u' }).done;
      expect(second.status).toBe('completed');
      expect(app.asked[1]).toMatchObject({ sessionId: 'codex-session', prompt: 'And now?' });
    } finally {
      await cleanup();
    }
  });

  it('starts a chat with what FBRX knows once it has learned the computer, and hands on when an app cannot answer', async () => {
    const { kernel, cleanup } = await makeKernel();
    const llm = await mockOpenAI(() => ({ text: 'From FBRX’s own agent.' }));
    try {
      kernel.settings.update({ ai: { newChatsOffline: false, defaultProvider: 'mock', defaultModel: 'm', providers: [...DEFAULT_PROVIDERS, mock('mock', llm.url)], agents: [{ kind: 'gemini' }, { kind: 'claude-code' }, { kind: 'fbrx' }] } });
      vi.spyOn(kernel.learning, 'profile').mockReturnValue({ text: '- A laptop with 16 GB of memory', at: new Date().toISOString() });
      const apps = pretend((_prompt, app) => (app === 'gemini' ? { ok: false, text: '', sessionId: null, error: 'Sign in to Gemini CLI first' } : { text: 'Claude Code here.' }));
      vi.spyOn(kernel.cliAgents, 'run').mockImplementation(apps.run as never);
      const r = await kernel.agent.start({ message: 'gemini first', origin: 'user', actor: 'u' }).done;
      expect(r).toMatchObject({ status: 'completed', answer: 'Claude Code here.' });
      expect(apps.asked.map((a) => a.app)).toEqual(['gemini', 'claude-code']);
      expect(apps.asked[1].prompt).toMatch(/^You are answering in the chat of FBRX OS[\s\S]*an MCP server named fbrx[\s\S]*A laptop with 16 GB of memory[\s\S]*gemini first$/);
      expect(kernel.audit.query({ category: 'agent' }).find((e) => e.action === 'run.fallback')).toMatchObject({ details: expect.objectContaining({ from: 'gemini', to: 'claude-code' }) });
      // Not on an offline chat, and not for automations: FBRX's own agent answers those.
      apps.asked.length = 0;
      expect((await kernel.agent.start({ message: 'offline', origin: 'user', actor: 'u', offline: true }).done).answer).toBe('From FBRX’s own agent.');
      expect((await kernel.agent.start({ message: 'an automation', origin: 'scheduler', actor: 'automation:x' }).done).answer).toBe('From FBRX’s own agent.');
      expect(apps.asked).toEqual([]);
    } finally {
      await llm.close();
      await cleanup();
    }
  });
});
