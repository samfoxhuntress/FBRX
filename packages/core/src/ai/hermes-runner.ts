import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { hermesHome } from '../aicoord/agent-import';

const IS_WIN = process.platform === 'win32';

/** What Hermes Agent says while it works (its `--format stream-json` lines), as FBRX reads them. */
export type HermesStreamEvent =
  | { kind: 'init'; sessionId: string | null; model: string | null }
  | { kind: 'text'; text: string }
  | { kind: 'tool'; name: string; input: unknown }
  | { kind: 'tool-done'; name: string; output: string; failed: boolean; durationMs: number | null };

export interface HermesRunResult {
  ok: boolean;
  /** The answer (the run's final text, or what it wrote before it stopped). */
  text: string;
  /** Hermes Agent's session, to carry on in with the next message. */
  sessionId: string | null;
  model: string | null;
  exitCode: number | null;
  error: string | null;
  tokens: { input: number; output: number };
}

export interface HermesStatus {
  /** The hermes command, found (or not) on this computer. */
  found: boolean;
  path: string | null;
  version: string | null;
  error: string | null;
}

/** Above this, the question goes to Hermes Agent through its standard input instead of its command line. */
const ARG_LIMIT = 24_000;

/**
 * How long `hermes --version` may take. On Windows it starts a whole Python runtime, and its first starts after an
 * install or an update, with the virus scanner reading every file, take well over the few seconds it takes elsewhere.
 */
const VERSION_WAIT_MS = 60_000;

/**
 * Where Hermes Agent's installers put the command when the app's PATH (from the desktop, not a shell) misses it: on
 * Windows the bin folder of its home (%LOCALAPPDATA%\hermes, or HERMES_HOME) and the Microsoft Store app's alias.
 */
function candidates(home: string): string[] {
  const exe = IS_WIN ? 'hermes.exe' : 'hermes';
  const fromPath = (process.env.PATH ?? '').split(delimiter).filter(Boolean).map((d) => join(d, exe));
  const local = process.env.LOCALAPPDATA ?? join(home, 'AppData', 'Local');
  const own = join(hermesHome(process.env, home), 'bin', exe);
  const extra = IS_WIN ? [own, join(local, 'hermes', 'bin', exe), join(local, 'hermes', exe), join(local, 'Microsoft', 'WindowsApps', exe), join(home, '.local', 'bin', exe)] : [join(home, '.local', 'bin', exe), own, '/usr/local/bin/hermes', '/opt/homebrew/bin/hermes'];
  return [...new Set([...fromPath, ...extra])];
}

/** The hermes command: the one set in Settings, or the first one found. */
export function findHermes(command?: string | null, home = homedir()): string | null {
  const set = command?.trim();
  if (set) return existsSync(set) ? set : null;
  return candidates(home).find((p) => existsSync(p)) ?? null;
}

/** The command line FBRX runs Hermes Agent with: one question, its events as JSON lines, in a session of its own. */
export function hermesArgs(o: { prompt: string; sessionId?: string | null; profile?: string | null; model?: string | null }): { args: string[]; stdin: string | null } {
  const global = o.profile && o.profile !== 'default' ? ['--profile', o.profile] : [];
  const long = o.prompt.length > ARG_LIMIT;
  const args = [...global, 'chat', ...(long ? ['--query-file', '-'] : ['-q', o.prompt]), '--format', 'stream-json'];
  if (o.sessionId) args.push('--resume', o.sessionId);
  if (o.model) args.push('--model', o.model);
  return { args, stdin: long ? o.prompt : null };
}

const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/** One line of Hermes Agent's stream-json output, as an event (null: not one FBRX shows). */
export function parseHermesLine(line: string): (HermesStreamEvent | { kind: 'result'; text: string; sessionId: string | null; exitCode: number; error: string | null; tokens: { input: number; output: number } }) | null {
  let e: Record<string, unknown>;
  try {
    e = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (!e || typeof e !== 'object') return null;
  switch (e.type) {
    case 'system':
      return e.subtype === 'init' || e.session_id ? { kind: 'init', sessionId: str(e.session_id), model: str(e.model) } : null;
    case 'text':
      return typeof e.text === 'string' ? { kind: 'text', text: e.text } : null;
    case 'tool_use':
      return { kind: 'tool', name: str(e.name) ?? 'tool', input: e.input ?? null };
    case 'tool_result':
      return { kind: 'tool-done', name: str(e.name) ?? 'tool', output: typeof e.output === 'string' ? e.output : JSON.stringify(e.output ?? ''), failed: e.is_error === true, durationMs: typeof e.duration_ms === 'number' ? e.duration_ms : null };
    case 'result': {
      const t = (e.tokens ?? {}) as Record<string, unknown>;
      return {
        kind: 'result',
        text: typeof e.text === 'string' ? e.text : '',
        sessionId: str(e.session_id),
        exitCode: typeof e.exit_code === 'number' ? e.exit_code : 0,
        error: str(e.error),
        tokens: { input: num(t.input ?? t.input_tokens ?? t.prompt), output: num(t.output ?? t.output_tokens ?? t.completion) },
      };
    }
    default:
      return null;
  }
}

/**
 * Hermes Agent as the agent behind Fabrix's chat: FBRX runs its command line once for each message (`hermes chat -q
 * … --format stream-json`, carrying on in its session with --resume) and shows what it says as it says it. Hermes
 * works under its own settings (its model, tools and approvals, ~/.hermes): FBRX never turns its approval prompts off,
 * and what it does through FBRX's own tools (FBRX OS's tools, from AI coordination) goes through FBRX's checks.
 */
export class HermesConnection {
  private cached: { at: number; key: string; status: HermesStatus } | null = null;
  /** The look under way: a page asking again meanwhile waits for it instead of starting Hermes a second time. */
  private checking: { key: string; status: Promise<HermesStatus> } | null = null;

  /**
   * `runner`: on FBRX Server, Hermes runs in an account of its own (2.7.1), started for each question through
   * fbrx-hermes.socket (see hermes-socket.ts): the core never starts it as itself, and finds it there, not in its home.
   */
  constructor(private readonly o: { home?: string; spawnImpl?: typeof spawn; versionWaitMs?: number; runner?: { spawn: typeof spawn } } = {}) {}

  private get spawnFn(): typeof spawn {
    return this.o.runner?.spawn ?? this.o.spawnImpl ?? spawn;
  }

  /** The hermes command: through the runner on a server (it finds Hermes in its own account), else found here. */
  private locate(command: string | null | undefined): string | null {
    return this.o.runner ? 'hermes' : findHermes(command, this.o.home);
  }

  /**
   * Whether Hermes Agent is here, and its version (asked again at most once a minute). `fresh`: look now, for "Look
   * again" right after Hermes was installed.
   */
  async status(command?: string | null, o: { fresh?: boolean } = {}): Promise<HermesStatus> {
    const key = command?.trim() ?? '';
    if (!o.fresh && this.cached && this.cached.key === key && Date.now() - this.cached.at < 60_000) return this.cached.status;
    if (this.checking?.key === key) return this.checking.status;
    const status = this.look(command, key).finally(() => {
      if (this.checking?.status === status) this.checking = null;
    });
    this.checking = { key, status };
    return status;
  }

  private async look(command: string | null | undefined, key: string): Promise<HermesStatus> {
    const path = this.locate(command);
    let status: HermesStatus;
    if (!path) status = { found: false, path: null, version: null, error: key ? `${key} is not there` : 'Hermes Agent is not installed on this computer (the hermes command was not found)' };
    else {
      const wait = this.o.versionWaitMs ?? VERSION_WAIT_MS;
      const r = await this.exec(path, ['--version'], wait).catch((e: NodeJS.ErrnoException) => ({ code: null, timedOut: false, out: '', err: e.message, missing: e.code === 'ENOENT' || e.code === 'ENOSERVICE' }));
      if (this.o.runner && 'missing' in r && r.missing) {
        // Installed for the core's own account in 2.7.0: it does not run there any more.
        const old = findHermes(null, this.o.home);
        const error = old ? `${r.err}. It is installed for the core's account (from 2.7.0), where it no longer runs: install it again for fbrx-hermes` : r.err;
        status = { found: false, path: null, version: null, error };
        this.cached = { at: Date.now(), key, status };
        return status;
      }
      // Shown with ~ for the home folder.
      const home = this.o.home ?? homedir();
      const shown = this.o.runner ? 'hermes, in the fbrx-hermes account' : path.startsWith(home) ? `~${path.slice(home.length)}` : path;
      // FBRX stopped it: say so, not a made-up exit code.
      const why = r.timedOut
        ? `hermes --version did not answer within ${Math.round(wait / 1000)} seconds. Its first starts after an install or an update can be that slow on Windows: FBRX looks again in a minute (hermes doctor, in a terminal, says what is wrong)`
        : (r.err || r.out).trim().slice(0, 300) || (r.code === null ? 'hermes --version was stopped before it answered' : `hermes --version ended with ${r.code}`);
      status = r.code === 0 && !r.timedOut ? { found: true, path: shown, version: (r.out || r.err).trim().split('\n')[0]?.slice(0, 120) || null, error: null } : { found: true, path: shown, version: null, error: why };
    }
    this.cached = { at: Date.now(), key, status };
    return status;
  }

  private exec(cmd: string, args: string[], timeoutMs: number): Promise<{ code: number | null; timedOut: boolean; out: string; err: string }> {
    return new Promise((resolve, reject) => {
      const child = this.spawnFn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, env: hermesEnv() });
      let out = '';
      let err = '';
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        child.kill();
      }, timeoutMs);
      child.stdout?.on('data', (d: Buffer) => (out += d.toString()));
      child.stderr?.on('data', (d: Buffer) => (err += d.toString()));
      child.on('error', (e) => {
        clearTimeout(timer);
        reject(e);
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        resolve({ code, timedOut, out, err });
      });
    });
  }

  /** Asks Hermes Agent one question (in its session, when it has one for this chat) and follows its answer. */
  run(o: { command?: string | null; prompt: string; sessionId?: string | null; profile?: string | null; model?: string | null; cwd: string; signal: AbortSignal; onEvent: (e: HermesStreamEvent) => void }): Promise<HermesRunResult> {
    const path = this.locate(o.command);
    const empty = { input: 0, output: 0 };
    if (!path) return Promise.resolve({ ok: false, text: '', sessionId: o.sessionId ?? null, model: null, exitCode: null, error: 'Hermes Agent is not installed on this computer (the hermes command was not found)', tokens: empty });
    const { args, stdin } = hermesArgs(o);
    return new Promise((resolve) => {
      const child = this.spawnFn(path, args, { cwd: existsSync(o.cwd) ? o.cwd : undefined, stdio: [stdin === null ? 'ignore' : 'pipe', 'pipe', 'pipe'], windowsHide: true, env: hermesEnv() });
      let sessionId = o.sessionId ?? null;
      let model: string | null = null;
      let written = '';
      let final: { text: string; exitCode: number; error: string | null; tokens: { input: number; output: number } } | null = null;
      let buffer = '';
      let errText = '';
      let settled = false;
      const finish = (r: HermesRunResult) => {
        if (settled) return;
        settled = true;
        o.signal.removeEventListener('abort', stop);
        resolve(r);
      };
      const handle = (line: string) => {
        const e = parseHermesLine(line.trim());
        if (!e) return;
        if (e.kind === 'result') {
          final = e;
          if (e.sessionId) sessionId = e.sessionId;
          return;
        }
        if (e.kind === 'init') {
          if (e.sessionId) sessionId = e.sessionId;
          model = e.model ?? model;
        }
        if (e.kind === 'text') written += e.text;
        o.onEvent(e);
      };
      // Stopping: Ctrl+C first (Hermes ends its turn), then for good.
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
      child.on('error', (e) => finish({ ok: false, text: written, sessionId, model, exitCode: null, error: `Hermes Agent did not start: ${e.message}`, tokens: empty }));
      child.on('close', (code) => {
        if (buffer.trim()) handle(buffer);
        const f = final as { text: string; exitCode: number; error: string | null; tokens: { input: number; output: number } } | null;
        const exitCode = f?.exitCode ?? code ?? null;
        const text = (f?.text || written).trim();
        const lastErr = errText.trim().split('\n').filter((l) => l.trim() && !/^session_id:/i.test(l.trim())).slice(-3).join(' ').slice(0, 400);
        const ok = !o.signal.aborted && exitCode === 0 && !!text;
        const error = ok ? null : o.signal.aborted ? 'Canceled' : f?.error || (exitCode === 0 && !text ? 'Hermes Agent gave no answer' : lastErr || `Hermes Agent ended with ${exitCode}`);
        finish({ ok, text, sessionId, model, exitCode, error, tokens: f?.tokens ?? empty });
      });
    });
  }
}

/**
 * The environment Hermes Agent runs in: the person's, but never with its approval prompts turned off from outside
 * (a HERMES_YOLO_MODE left in the environment); what it may do without asking is up to its own settings.
 */
function hermesEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  delete env.HERMES_YOLO_MODE;
  return env;
}
