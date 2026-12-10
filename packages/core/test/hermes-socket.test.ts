import { spawn } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { connect, createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { HermesConnection, type HermesStreamEvent } from '../src/ai/hermes-runner';
import { hermesOverSocket } from '../src/ai/hermes-socket';

// On FBRX Server, Hermes Agent runs in an account of its own (the red-team review, 2.7.1): systemd starts
// scripts/server/fbrx-hermes-run.mjs for each connection to fbrx-hermes.socket. Here a socket server does the same.
const RUNNER = resolve(__dirname, '../../../scripts/server/fbrx-hermes-run.mjs');
const dir = mkdtempSync(join(tmpdir(), 'fbrx-hermes-socket-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const fake = join(dir, 'hermes');
writeFileSync(
  fake,
  `#!${process.execPath}
const args = process.argv.slice(2);
if (args[0] === '--version') { console.log('Hermes Agent v0.9.0'); process.exit(0); }
const q = args.includes('-q') ? args[args.indexOf('-q') + 1] : require('fs').readFileSync(0, 'utf8');
const say = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
// Ready for Ctrl+C before it says anything (the test stops it on its first line).
if (q === 'wait') process.on('SIGINT', () => process.exit(130));
say({ type: 'system', subtype: 'init', model: 'hermes-4', session_id: 's-' + process.env.USER_MARK, timestamp: 1 });
if (q === 'wait') setInterval(() => {}, 1000);
else {
  say({ type: 'text', text: 'You asked: ' + q.slice(0, 20) + ' (' + q.length + ')' });
  say({ type: 'result', session_id: 's-1', exit_code: 0, text: 'You asked: ' + q.slice(0, 20) + ' (' + q.length + ')', tokens: { input: 5, output: 3 } });
}
`,
);
chmodSync(fake, 0o755);

/** A socket that runs the runner for each connection, as fbrx-hermes.socket and fbrx-hermes@.service do. */
function runnerSocket(path: string, env: NodeJS.ProcessEnv): Promise<Server> {
  const server = createServer({ pauseOnConnect: true }, (sock) => {
    const child = spawn(process.execPath, [RUNNER], { stdio: [sock, sock, 'ignore'], env: { PATH: '/usr/bin:/bin', HOME: dir, USER_MARK: '1', ...env } });
    child.on('spawn', () => sock.destroy());
  });
  return new Promise((ok) => server.listen(path, () => ok(server)));
}

// FBRX Server runs on Linux: the runner is started by systemd on a Unix socket and runs a POSIX command, so this runs
// where that code runs (Windows has neither the socket nor the script's #! line).
describe.skipIf(process.platform === 'win32')('Hermes Agent in an account of its own, through its socket', () => {
  it('tells its version, answers a question as it comes, and takes a long one on its standard input', async () => {
    const path = join(dir, 'ok.sock');
    const server = await runnerSocket(path, { FBRX_HERMES_BIN: fake });
    try {
      const hermes = new HermesConnection({ runner: { spawn: hermesOverSocket(path) } });
      expect(await hermes.status()).toEqual({ found: true, path: 'hermes, in the fbrx-hermes account', version: 'Hermes Agent v0.9.0', error: null });
      const events: HermesStreamEvent[] = [];
      const r = await hermes.run({ prompt: 'How long has it been up?', cwd: '/nowhere', signal: new AbortController().signal, onEvent: (e) => events.push(e) });
      expect(r).toMatchObject({ ok: true, text: 'You asked: How long has it been (24)', sessionId: 's-1', model: 'hermes-4' });
      expect(events.map((e) => e.kind)).toEqual(['init', 'text']);
      const long = await hermes.run({ prompt: 'y'.repeat(30_000), cwd: '/nowhere', signal: new AbortController().signal, onEvent: () => undefined });
      expect(long).toMatchObject({ ok: true, text: `You asked: ${'y'.repeat(20)} (30000)` });
      // Stopped when the chat is: Ctrl+C reaches Hermes through the runner.
      const stop = new AbortController();
      const waiting = hermes.run({ prompt: 'wait', cwd: '/nowhere', signal: stop.signal, onEvent: (e) => e.kind === 'init' && stop.abort() });
      expect(await waiting).toMatchObject({ ok: false, error: 'Canceled', exitCode: 130 });
    } finally {
      server.close();
    }
  });

  it('runs nothing but what FBRX asks Hermes', async () => {
    const path = join(dir, 'strict.sock');
    const server = await runnerSocket(path, { FBRX_HERMES_BIN: fake });
    const ask = (args: unknown) =>
      new Promise<string>((ok) => {
        const s = connect(path, () => s.write(`${JSON.stringify({ v: 1, args })}\n`));
        let out = '';
        s.on('data', (d) => (out += d.toString()));
        s.on('close', () => ok(out));
      });
    try {
      for (const args of [['--yolo'], ['chat', '-q', 'hi', '--format', 'stream-json', '--yolo'], ['gateway', 'start'], ['chat', '-q', 'hi', '--format', 'text'], ['--profile', '-x', 'chat', '-q', 'hi', '--format', 'stream-json'], ['chat', '--query-file', '/etc/shadow', '--format', 'stream-json']]) {
        expect(JSON.parse((await ask(args)).trim())).toEqual({ error: 'FBRX Server only asks Hermes Agent for its version or a question', code: 'EINVAL' });
      }
    } finally {
      server.close();
    }
  });

  it('looks again at once when asked: Hermes installed a moment ago is found', async () => {
    const path = join(dir, 'later.sock');
    const env: NodeJS.ProcessEnv = {};
    const server = createServer({ pauseOnConnect: true }, (sock) => {
      const child = spawn(process.execPath, [RUNNER], { stdio: [sock, sock, 'ignore'], env: { PATH: '/usr/bin:/bin', HOME: dir, ...env } });
      child.on('spawn', () => sock.destroy());
    });
    await new Promise<void>((ok) => server.listen(path, ok));
    try {
      const hermes = new HermesConnection({ runner: { spawn: hermesOverSocket(path) } });
      expect(await hermes.status()).toMatchObject({ found: false });
      env.FBRX_HERMES_BIN = fake;
      // The answer of the last minute, unless asked to look now (the console's Look again).
      expect(await hermes.status()).toMatchObject({ found: false });
      expect(await hermes.status(undefined, { fresh: true })).toMatchObject({ found: true, version: 'Hermes Agent v0.9.0' });
      expect(await hermes.status()).toMatchObject({ found: true });
    } finally {
      server.close();
    }
  });

  it('says when Hermes is not installed for its account, or its service is not running', async () => {
    const path = join(dir, 'none.sock');
    const server = await runnerSocket(path, {});
    try {
      const st = await new HermesConnection({ runner: { spawn: hermesOverSocket(path) } }).status();
      expect(st).toMatchObject({ found: false, error: expect.stringMatching(/^Hermes Agent is not installed for the fbrx-hermes account/) });
    } finally {
      server.close();
    }
    const none = await new HermesConnection({ runner: { spawn: hermesOverSocket(join(dir, 'missing.sock')) } }).status();
    expect(none).toMatchObject({ found: false, error: expect.stringMatching(/service is not running on this server/) });
    // Installed for the core's own account in 2.7.0: it says to install it again.
    const coreHome = join(dir, 'core-home');
    const old = join(coreHome, '.local', 'bin');
    mkdirSync(old, { recursive: true });
    writeFileSync(join(old, 'hermes'), '#!/bin/sh\n');
    chmodSync(join(old, 'hermes'), 0o755);
    const moved = await new HermesConnection({ home: coreHome, runner: { spawn: hermesOverSocket(join(dir, 'missing.sock')) } }).status();
    expect(moved.error).toMatch(/installed for the core's account \(from 2\.7\.0\).*install it again for fbrx-hermes/);
  });
});
