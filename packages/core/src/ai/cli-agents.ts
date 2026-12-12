import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { CLI_AGENT_COMMANDS, CLI_AGENT_NAMES, type CliAgent, type CliAgentStatus } from '@fbrx/shared';

/**
 * Claude Code, Codex and Gemini CLI behind the chat (2.8.0): the person's own install, signed in with their own
 * account, run as published for one message at a time and followed through its machine-readable output, in its session
 * for that chat. FBRX never reads or keeps an app's sign-in: it asks the app (`claude auth status`, `codex login
 * status`) or, for Gemini CLI, only looks whether its sign-in file is there.
 *
 * The command lines and output formats are the apps' own, as their documentation and help show them (December 2026):
 * - Claude Code: `claude -p --output-format stream-json --verbose [--model m] [--resume id]`, the message on its
 *   standard input; lines `system` (init, with session_id), `assistant` (text and tool_use blocks), `user`
 *   (tool_result blocks) and `result` (result, is_error, errors, usage).
 * - Codex: `codex exec --json --skip-git-repo-check [--model m] [resume id] -`, the message on its standard input (as
 *   OpenAI's own SDK runs it); lines thread.started (thread_id), item.started / item.completed (agent_message,
 *   command_execution, mcp_tool_call, file_change, web_search, error), turn.completed (usage) and turn.failed.
 * - Gemini CLI: `gemini -p <message> --output-format stream-json [--model m] (--session-id uuid | --resume uuid)`;
 * lines init (session_id, model), message (role, content, delta), tool_use, tool_result, error and result (status,
 * stats).
 */

const IS_WIN = process.platform === 'win32';

/** What an app says while it works, as FBRX shows it in the chat (the same as Hermes Agent's). */
export type OutsideEvent =
  | { kind: 'init'; sessionId: string | null; model: string | null }
  | { kind: 'text'; text: string }
  | { kind: 'tool'; id?: string; name: string; input: unknown }
  | { kind: 'tool-done'; id?: string; name?: string; output: string; failed: boolean; durationMs: number | null };

export interface OutsideRunResult {
  ok: boolean;
  /** The answer (the run's final text, or what it wrote before it stopped). */
  text: string;
  /** Its session, to carry on in with the next message of the chat. */
  sessionId: string | null;
  model: string | null;
  exitCode: number | null;
  error: string | null;
  tokens: { input: number; output: number };
}

/** The end of a run, as an app says it. */
interface Final {
  ok: boolean;
  text: string | null;
  error: string | null;
  tokens: { input: number; output: number } | null;
}

/** What one line of an app's output means: events to show, and perhaps its session or the run's end. */
export interface ParsedLine {
  events: OutsideEvent[];
  sessionId?: string;
  model?: string;
  final?: Final;
}

/** Reads an app's lines one by one (it keeps what the next ones need: Codex's last answer, Gemini's text). */
export interface LineReader {
  read(line: string): ParsedLine;
}

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {});
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const json = (line: string): Record<string, unknown> | null => {
  const t = line.trim();
  if (!t.startsWith('{')) return null;
  try {
    return obj(JSON.parse(t));
  } catch {
    return null;
  }
};
/** A tool's output as text: a string, or MCP content blocks. */
function contentText(c: unknown): string {
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) return c.map((b) => str(obj(b).text) ?? '').filter(Boolean).join('\n');
  return '';
}

/** Claude Code's `--output-format stream-json` lines. */
export function claudeReader(): LineReader {
  return {
    read(line) {
      const e = json(line);
      if (!e) return { events: [] };
      const sessionId = str(e.session_id) ?? undefined;
      if (e.type === 'system' && e.subtype === 'init') return { events: [{ kind: 'init', sessionId: sessionId ?? null, model: str(e.model) }], sessionId, model: str(e.model) ?? undefined };
      // Its subagents' own steps (parent_tool_use_id set) stay inside the tool call that started them.
      if ((e.type === 'assistant' || e.type === 'user') && e.parent_tool_use_id) return { events: [], sessionId };
      const blocks = Array.isArray(obj(e.message).content) ? (obj(e.message).content as unknown[]).map(obj) : [];
      if (e.type === 'assistant') {
        const events: OutsideEvent[] = [];
        for (const b of blocks) {
          if (b.type === 'text' && str(b.text)) events.push({ kind: 'text', text: str(b.text)! });
          else if (b.type === 'tool_use') events.push({ kind: 'tool', id: str(b.id) ?? undefined, name: str(b.name) ?? 'tool', input: b.input });
        }
        return { events, sessionId };
      }
      if (e.type === 'user') {
        return { events: blocks.filter((b) => b.type === 'tool_result').map((b) => ({ kind: 'tool-done' as const, id: str(b.tool_use_id) ?? undefined, output: contentText(b.content), failed: b.is_error === true, durationMs: null })), sessionId };
      }
      if (e.type === 'result') {
        const usage = obj(e.usage);
        const errors = Array.isArray(e.errors) ? e.errors.filter((x): x is string => typeof x === 'string') : [];
        const ok = e.is_error !== true && (e.subtype === undefined || e.subtype === 'success');
        const error = ok ? null : errors.join(' ') || str(e.result) || (e.subtype === 'error_max_turns' ? 'Claude Code reached its most turns for one message' : 'Claude Code stopped with an error');
        return { events: [], sessionId, final: { ok, text: ok ? str(e.result) : null, error, tokens: { input: num(usage.input_tokens), output: num(usage.output_tokens) } } };
      }
      return { events: [], sessionId };
    },
  };
}

/** Codex's `exec --json` lines. */
export function codexReader(): LineReader {
  const answers: string[] = [];
  const started = new Set<string>();
  return {
    read(line) {
      const e = json(line);
      if (!e) return { events: [] };
      if (e.type === 'thread.started') return { events: [{ kind: 'init', sessionId: str(e.thread_id), model: null }], sessionId: str(e.thread_id) ?? undefined };
      if (e.type === 'turn.completed') {
        const u = obj(e.usage);
        return { events: [], final: { ok: true, text: answers.at(-1) ?? null, error: null, tokens: { input: num(u.input_tokens), output: num(u.output_tokens) } } };
      }
      if (e.type === 'turn.failed') return { events: [], final: { ok: false, text: null, error: str(obj(e.error).message) ?? 'Codex stopped with an error', tokens: null } };
      if (e.type === 'error') return { events: [], final: { ok: false, text: null, error: str(e.message) ?? 'Codex stopped with an error', tokens: null } };
      if (e.type !== 'item.started' && e.type !== 'item.completed') return { events: [] };
      const item = obj(e.item);
      const id = str(item.id) ?? undefined;
      const done = e.type === 'item.completed';
      const tool = (name: string, input: unknown, output: string, failed: boolean): OutsideEvent[] => {
        const events: OutsideEvent[] = [];
        // A step that comes only as completed (a file change, a search) shows as started and finished at once.
        if (!done || !id || !started.has(id)) events.push({ kind: 'tool', id, name, input });
        if (!done && id) started.add(id);
        if (done) events.push({ kind: 'tool-done', id, name, output, failed, durationMs: null });
        return events;
      };
      switch (item.type) {
        case 'agent_message':
          if (!done || !str(item.text)) return { events: [] };
          answers.push(str(item.text)!);
          return { events: [{ kind: 'text', text: (answers.length > 1 ? '\n\n' : '') + str(item.text)! }] };
        case 'command_execution':
          return { events: tool('shell', { command: item.command }, str(item.aggregated_output) ?? '', item.status === 'failed' || (typeof item.exit_code === 'number' && item.exit_code !== 0)) };
        case 'mcp_tool_call': {
          const r = obj(item.result);
          return { events: tool(`${str(item.server) ?? 'mcp'}.${str(item.tool) ?? 'tool'}`, item.arguments, contentText(r.content) || (str(obj(item.error).message) ?? ''), item.status === 'failed' || !!item.error) };
        }
        case 'file_change':
          return done ? { events: tool('edit', { changes: item.changes }, (Array.isArray(item.changes) ? item.changes : []).map((c) => `${str(obj(c).kind) ?? 'change'} ${str(obj(c).path) ?? ''}`).join('\n'), item.status === 'failed') } : { events: [] };
        case 'web_search':
          return done ? { events: tool('web_search', { query: item.query }, '', false) } : { events: [] };
        default:
          return { events: [] };
      }
    },
  };
}

/** Gemini CLI's `--output-format stream-json` lines. */
export function geminiReader(): LineReader {
  let text = '';
  return {
    read(line) {
      const e = json(line);
      if (!e) return { events: [] };
      switch (e.type) {
        case 'init':
          return { events: [{ kind: 'init', sessionId: str(e.session_id), model: str(e.model) }], sessionId: str(e.session_id) ?? undefined, model: str(e.model) ?? undefined };
        case 'message':
          if (e.role !== 'assistant' || !str(e.content)) return { events: [] };
          text += str(e.content)!;
          return { events: [{ kind: 'text', text: str(e.content)! }] };
        case 'tool_use':
          return { events: [{ kind: 'tool', id: str(e.tool_id) ?? undefined, name: str(e.tool_name) ?? 'tool', input: e.parameters }] };
        case 'tool_result':
          return { events: [{ kind: 'tool-done', id: str(e.tool_id) ?? undefined, output: str(e.output) ?? str(obj(e.error).message) ?? '', failed: e.status === 'error', durationMs: null }] };
        case 'result': {
          const s = obj(e.stats);
          const ok = e.status === 'success';
          return { events: [], final: { ok, text: text || null, error: ok ? null : (str(obj(e.error).message) ?? 'Gemini CLI stopped with an error'), tokens: { input: num(s.input_tokens), output: num(s.output_tokens) } } };
        }
        case 'error':
          return e.severity === 'error' ? { events: [], final: { ok: false, text: text || null, error: str(e.message) ?? 'Gemini CLI stopped with an error', tokens: null } } : { events: [] };
        default:
          return { events: [] };
      }
    },
  };
}

/** Above this, the message goes through the app's standard input instead of its command line. */
const ARG_LIMIT = 24_000;

/**
 * The command line for one message. On Windows an app installed with npm is a .cmd shim, which runs through the shell:
 * then the message always goes through standard input, and the model is a plain name (CLI_MODEL_RE), so nothing the
 * person or the AI wrote is read by the shell.
 */
export function cliArgs(app: CliAgent, o: { prompt: string; sessionId?: string | null; model?: string | null; viaShell?: boolean }): { args: string[]; stdin: string | null; sessionId: string | null } {
  const model = o.model?.trim() ? ['--model', o.model.trim()] : [];
  const long = o.viaShell || o.prompt.length > ARG_LIMIT;
  switch (app) {
    case 'claude-code':
      return { args: ['-p', ...(long ? [] : [o.prompt]), '--output-format', 'stream-json', '--verbose', ...model, ...(o.sessionId ? ['--resume', o.sessionId] : [])], stdin: long ? o.prompt : null, sessionId: o.sessionId ?? null };
    case 'codex':
      return { args: ['exec', '--json', '--skip-git-repo-check', ...model, ...(o.sessionId ? ['resume', o.sessionId] : []), '-'], stdin: o.prompt, sessionId: o.sessionId ?? null };
    case 'gemini': {
      // A new chat gets its session id from FBRX, so the next message carries on in it even if this one stops early.
      const sessionId = o.sessionId ?? randomUUID();
      const session = o.sessionId ? ['--resume', o.sessionId] : ['--session-id', sessionId];
      return long
        ? { args: ['-p', 'Answer the message above.', '--output-format', 'stream-json', ...model, ...session], stdin: o.prompt, sessionId }
        : { args: ['-p', o.prompt, '--output-format', 'stream-json', ...model, ...session], stdin: null, sessionId };
    }
  }
}

export const cliReader = (app: CliAgent): LineReader => (app === 'claude-code' ? claudeReader() : app === 'codex' ? codexReader() : geminiReader());

/** Where each app's installers put its command, when the app's PATH (from the desktop, not a shell) misses it. */
function candidates(app: CliAgent, home: string): string[] {
  const cmd = CLI_AGENT_COMMANDS[app];
  const names = IS_WIN ? [`${cmd}.exe`, `${cmd}.cmd`] : [cmd];
  const dirs = (process.env.PATH ?? '').split(delimiter).filter(Boolean);
  const appData = process.env.APPDATA ?? join(home, 'AppData', 'Roaming');
  const extra = IS_WIN
    ? [join(appData, 'npm'), join(home, '.local', 'bin'), ...(app === 'claude-code' ? [join(home, '.claude', 'local')] : [])]
    : [join(home, '.local', 'bin'), join(home, '.npm-global', 'bin'), '/usr/local/bin', '/opt/homebrew/bin', ...(app === 'claude-code' ? [join(home, '.claude', 'local')] : [])];
  return [...new Set([...dirs, ...extra].flatMap((d) => names.map((n) => join(d, n))))];
}

/** The app's command: the first one found. */
export function findCli(app: CliAgent, home = homedir()): string | null {
  return candidates(app, home).find((p) => existsSync(p)) ?? null;
}

/** How long `--version` and the sign-in check may take (a first start after an install can be slow). */
const CHECK_WAIT_MS = 30_000;

export class CliAgentConnection {
  private cached = new Map<CliAgent, { at: number; status: Omit<CliAgentStatus, 'allowed'> }>();

  constructor(private readonly o: { home?: string; spawnImpl?: typeof spawn; env?: () => NodeJS.ProcessEnv; checkWaitMs?: number; find?: (app: CliAgent) => string | null } = {}) {}

  private find(app: CliAgent): string | null {
    return this.o.find ? this.o.find(app) : findCli(app, this.home);
  }

  private get spawnFn(): typeof spawn {
    return this.o.spawnImpl ?? spawn;
  }

  private get home(): string {
    return this.o.home ?? homedir();
  }

  private env(): NodeJS.ProcessEnv {
    return this.o.env?.() ?? { ...process.env };
  }

  /** Installed or not, its version, and whether it is signed in; looked for again after a minute, or when asked. */
  async status(app: CliAgent, o: { fresh?: boolean } = {}): Promise<Omit<CliAgentStatus, 'allowed'>> {
    const c = this.cached.get(app);
    if (c && !o.fresh && Date.now() - c.at < 60_000) return c.status;
    const status = await this.look(app);
    this.cached.set(app, { at: Date.now(), status });
    return status;
  }

  private async look(app: CliAgent): Promise<Omit<CliAgentStatus, 'allowed'>> {
    const name = CLI_AGENT_NAMES[app];
    const base = { app, name, found: false, path: null, version: null, signedIn: null, account: null, error: null };
    const path = this.find(app);
    if (!path) return { ...base, error: `${name} is not installed on this computer (the ${CLI_AGENT_COMMANDS[app]} command was not found)` };
    const wait = this.o.checkWaitMs ?? CHECK_WAIT_MS;
    const v = await this.exec(path, ['--version'], wait).catch((e: Error) => ({ code: null, out: '', err: e.message }));
    if (v.code !== 0) return { ...base, found: true, path, error: (v.err || v.out).trim().slice(0, 300) || `${CLI_AGENT_COMMANDS[app]} --version did not answer` };
    const version = v.out.trim().split('\n')[0]!.slice(0, 80) || null;
    const signed = await this.signIn(app, path, wait);
    return { ...base, found: true, path, version, ...signed };
  }

  /** Whether the app is signed in, as it says; for Gemini CLI, only whether its key or its sign-in file is there. */
  private async signIn(app: CliAgent, path: string, wait: number): Promise<{ signedIn: boolean | null; account: string | null; error: string | null }> {
    const out = (signedIn: boolean | null, account: string | null, error: string | null = null) => ({ signedIn, account, error });
    const how = (m: string) => `Sign in to ${CLI_AGENT_NAMES[app]} first: run ${CLI_AGENT_COMMANDS[app]} in a terminal and ${m}`;
    if (app === 'gemini') {
      const env = this.env();
      if (env.GEMINI_API_KEY || env.GOOGLE_API_KEY) return out(true, 'an API key');
      if (env.GOOGLE_GENAI_USE_VERTEXAI === 'true') return out(true, 'Vertex AI');
      return existsSync(join(this.home, '.gemini', 'oauth_creds.json')) ? out(true, 'your Google account') : out(false, null, how('sign in with your Google account (or set a Gemini API key)'));
    }
    const r = await this.exec(path, app === 'claude-code' ? ['auth', 'status'] : ['login', 'status'], wait).catch((e: Error) => ({ code: null, out: '', err: e.message }));
    if (app === 'claude-code') {
      let s: Record<string, unknown> = {};
      try {
        s = obj(JSON.parse(r.out));
      } catch {
        /* an older Claude Code: the exit code says it */
      }
      const signedIn = typeof s.loggedIn === 'boolean' ? s.loggedIn : r.code === 0 ? true : r.code === 1 ? false : null;
      const method = str(s.authMethod);
      const account = method === 'claude.ai' ? 'your Claude account' : method === 'api_key' || method === 'api_key_helper' ? 'an API key' : method === 'oauth_token' ? 'a sign-in token' : method === 'third_party' ? 'a cloud provider' : null;
      return signedIn === false ? out(false, null, how('sign in (/login)')) : out(signedIn, account, signedIn === null ? 'Claude Code did not say whether it is signed in' : null);
    }
    if (r.code === 0) {
      const line = r.out.trim().split('\n').find(Boolean) ?? '';
      return out(true, /chatgpt/i.test(line) ? 'your ChatGPT account' : /api key/i.test(line) ? 'an API key' : null);
    }
    return r.code === 1 ? out(false, null, how('sign in (codex login)')) : out(null, null, 'Codex did not say whether it is signed in');
  }

  private exec(cmd: string, args: string[], timeoutMs: number): Promise<{ code: number | null; out: string; err: string }> {
    return new Promise((resolve, reject) => {
      const child = this.spawnFn(cmd, viaShell(cmd) ? args.map(shellQuote) : args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, env: this.env(), shell: viaShell(cmd) });
      let out = '';
      let err = '';
      const timer = setTimeout(() => child.kill(), timeoutMs);
      child.stdout?.on('data', (d: Buffer) => (out = (out + d.toString()).slice(-16_000)));
      child.stderr?.on('data', (d: Buffer) => (err = (err + d.toString()).slice(-4000)));
      child.on('error', (e) => {
        clearTimeout(timer);
        reject(e);
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        resolve({ code, out, err });
      });
    });
  }

  /** Asks the app one message (in its session for this chat, when it has one) and follows its answer. */
  run(app: CliAgent, o: { prompt: string; sessionId?: string | null; model?: string | null; cwd: string; signal: AbortSignal; onEvent: (e: OutsideEvent) => void }): Promise<OutsideRunResult> {
    const name = CLI_AGENT_NAMES[app];
    const empty = { input: 0, output: 0 };
    const path = this.find(app);
    if (!path) return Promise.resolve({ ok: false, text: '', sessionId: o.sessionId ?? null, model: null, exitCode: null, error: `${name} is not installed on this computer`, tokens: empty });
    const shell = viaShell(path);
    const { args, stdin, sessionId: chosen } = cliArgs(app, { ...o, viaShell: shell });
    const reader = cliReader(app);
    return new Promise((resolve) => {
      const child = this.spawnFn(path, shell ? args.map(shellQuote) : args, { cwd: existsSync(o.cwd) ? o.cwd : undefined, stdio: [stdin === null ? 'ignore' : 'pipe', 'pipe', 'pipe'], windowsHide: true, env: this.env(), shell });
      let sessionId = chosen;
      let model: string | null = o.model?.trim() || null;
      let written = '';
      let final: Final | null = null;
      let buffer = '';
      let errText = '';
      let settled = false;
      const finish = (r: OutsideRunResult) => {
        if (settled) return;
        settled = true;
        o.signal.removeEventListener('abort', stop);
        resolve(r);
      };
      const handle = (line: string) => {
        const p = reader.read(line);
        if (p.sessionId) sessionId = p.sessionId;
        if (p.model) model = p.model;
        if (p.final) final = p.final;
        for (const e of p.events) {
          if (e.kind === 'text') written += e.text;
          o.onEvent(e);
        }
      };
      // Stopping: Ctrl+C first (the app ends its turn), then for good.
      const stop = () => {
        child.kill(IS_WIN ? undefined : 'SIGINT');
        setTimeout(() => child.exitCode === null && child.kill(), 3000).unref?.();
      };
      if (o.signal.aborted) stop();
      o.signal.addEventListener('abort', stop, { once: true });
      if (stdin !== null) child.stdin?.end(stdin);
      child.stdout?.on('data', (d: Buffer) => {
        buffer += d.toString();
        let i: number;
        while ((i = buffer.indexOf('\n')) >= 0) {
          handle(buffer.slice(0, i));
          buffer = buffer.slice(i + 1);
        }
      });
      child.stderr?.on('data', (d: Buffer) => (errText = (errText + d.toString()).slice(-4000)));
      child.on('error', (e) => finish({ ok: false, text: written, sessionId, model, exitCode: null, error: `${name} did not start: ${e.message}`, tokens: empty }));
      child.on('close', (code) => {
        if (buffer.trim()) handle(buffer);
        const f = final as Final | null;
        const text = (f?.text || written).trim();
        const lastErr = errText.trim().split('\n').filter((l) => l.trim() && !/^\d{4}-\d\d-\d\dT.*\b(WARN|INFO|DEBUG)\b/.test(l)).slice(-3).join(' ').slice(0, 400);
        const ok = !o.signal.aborted && (f ? f.ok : code === 0) && code === 0 && !!text;
        const error = ok ? null : o.signal.aborted ? 'Canceled' : f?.error || (code === 0 && !text ? `${name} gave no answer` : lastErr || `${name} ended with ${code}`);
        finish({ ok, text, sessionId, model, exitCode: code, error, tokens: f?.tokens ?? empty });
      });
    });
  }
}

/** A .cmd or .bat shim (an npm install on Windows) runs only through the shell. */
const viaShell = (path: string) => IS_WIN && /\.(cmd|bat)$/i.test(path);
/**
 * One argument for the Windows shell: quoted when it has a space. Only FBRX's own words, plain model names and session
 * ids reach it (the message goes through standard input), so no shell character needs more.
 */
const shellQuote = (a: string) => (/[\s"]/.test(a) ? `"${a.replace(/"/g, '""')}"` : a);
