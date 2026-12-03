// Hermes Agent for the FBRX core on FBRX Server, run as its own account (fbrx-hermes), one connection per question.
//
// The core (the ai role, the fbrx-core account) holds every person's chats and the console's token, so Hermes does not
// run in that account (the red-team review, 2.7.1): systemd starts this for each connection to
// /run/fbrx-hermes/hermes.sock (fbrx-hermes.socket, which only fbrx-core may open), as fbrx-hermes, with the
// connection as its standard input and output. It runs Hermes Agent as that account asked only what FBRX asks it (its
// version, or one question in a chat) and passes what Hermes says back.
//
// The connection carries JSON lines. From the core: first {"v":1,"args":[...]}, then {"in":"..."} (Hermes's standard
// input), {"end":true} (its end) or {"kill":"SIGINT"|"SIGTERM"}. To the core: {"o":"..."} (Hermes's output), {"e":"..."}
// (its errors), then {"exit":<code>,"signal":<name or null>}, or {"error":"...","code":"ENOENT"} when it could not
// start.
import { spawn } from 'node:child_process';
import { accessSync, constants, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';

const send = (m) => process.stdout.write(`${JSON.stringify(m)}\n`);
/** The last word: written out before this ends (writes to a socket are not immediate). */
const last = (m) => process.stdout.write(`${JSON.stringify(m)}\n`, () => process.exit(0));
const fail = (error, code = 'EINVAL') => last({ error, code });

/** A word FBRX passes as a value: a profile, a session or a model name. */
const WORD = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,199}$/;

/** Only what FBRX asks: hermes --version, or [--profile P] chat (-q Q | --query-file -) --format stream-json [--resume S] [--model M]. */
export function allowedArgs(a) {
  if (!Array.isArray(a) || a.some((x) => typeof x !== 'string')) return false;
  if (a.length === 1 && a[0] === '--version') return true;
  let i = 0;
  if (a[i] === '--profile') {
    if (!WORD.test(a[i + 1] ?? '')) return false;
    i += 2;
  }
  if (a[i++] !== 'chat') return false;
  if (a[i] === '-q') {
    if (typeof a[i + 1] !== 'string' || !a[i + 1].length || a[i + 1].length > 32_000) return false;
    i += 2;
  } else if (a[i] === '--query-file' && a[i + 1] === '-') i += 2;
  else return false;
  if (a[i] !== '--format' || a[i + 1] !== 'stream-json') return false;
  i += 2;
  if (a[i] === '--resume') {
    if (!WORD.test(a[i + 1] ?? '')) return false;
    i += 2;
  }
  if (a[i] === '--model') {
    if (!WORD.test(a[i + 1] ?? '')) return false;
    i += 2;
  }
  return i === a.length;
}

/** Where Hermes Agent's installer put it for this account (or the command a test names). */
function findHermes() {
  if (process.env.FBRX_HERMES_BIN) return process.env.FBRX_HERMES_BIN;
  const home = homedir();
  const hermesHome = process.env.HERMES_HOME?.trim() || join(home, '.hermes');
  const dirs = [join(home, '.local', 'bin'), join(hermesHome, 'bin'), ...(process.env.PATH ?? '').split(delimiter).filter(Boolean)];
  for (const d of dirs) {
    const p = join(d, 'hermes');
    try {
      accessSync(p, constants.X_OK);
      return p;
    } catch {
      /* not here */
    }
  }
  return null;
}

function main() {
  let child = null;
  let buffer = '';
  let header = null;
  const pendingIn = [];
  let ended = false;
  const handle = (m) => {
    if (!header) {
      header = m;
      if (m?.v !== 1 || !allowedArgs(m.args)) return fail('FBRX Server only asks Hermes Agent for its version or a question');
      const bin = findHermes();
      if (!bin) return fail('Hermes Agent is not installed for the fbrx-hermes account (the hermes command was not found)', 'ENOENT');
      // Its own settings decide what it may do without asking: never turned off from outside.
      const env = { ...process.env };
      delete env.HERMES_YOLO_MODE;
      delete env.FBRX_HERMES_BIN;
      env.PATH = [join(homedir(), '.local', 'bin'), env.PATH ?? '/usr/local/bin:/usr/bin:/bin'].join(delimiter);
      child = spawn(bin, m.args, { cwd: existsSync(homedir()) ? homedir() : '/', stdio: ['pipe', 'pipe', 'pipe'], env });
      child.on('error', (e) => fail(`Hermes Agent did not start: ${e.message}`, e.code === 'ENOENT' ? 'ENOENT' : 'EIO'));
      child.stdout.on('data', (d) => send({ o: d.toString() }));
      child.stderr.on('data', (d) => send({ e: d.toString() }));
      child.on('close', (code, signal) => last({ exit: code, signal: signal ?? null }));
      child.stdin.on('error', () => {});
      for (const x of pendingIn) child.stdin.write(x);
      if (ended) child.stdin.end();
      return;
    }
    if (typeof m?.in === 'string') {
      if (child) child.stdin.write(m.in);
      else pendingIn.push(m.in);
    } else if (m?.end === true) {
      ended = true;
      child?.stdin.end();
    } else if (m?.kill === 'SIGINT' || m?.kill === 'SIGTERM') child?.kill(m.kill);
  };
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (d) => {
    buffer += d;
    if (buffer.length > 1024 * 1024 && !buffer.includes('\n')) fail('Too much at once');
    let i;
    while ((i = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, i);
      buffer = buffer.slice(i + 1);
      let m;
      try {
        m = JSON.parse(line);
      } catch {
        return fail('Not FBRX');
      }
      handle(m);
    }
  });
  // The core hung up: Hermes stops (Ctrl+C first, then for good).
  process.stdin.on('end', () => {
    if (!child || child.exitCode !== null) process.exit(0);
    child.kill('SIGINT');
    setTimeout(() => child.kill('SIGKILL'), 3000).unref();
  });
  process.stdout.on('error', () => child?.kill('SIGKILL'));
}

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) main();
