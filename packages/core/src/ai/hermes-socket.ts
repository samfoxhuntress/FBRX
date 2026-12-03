import type { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { connect } from 'node:net';
import { PassThrough, Writable } from 'node:stream';

/**
 * Hermes Agent on FBRX Server, in an account of its own (2.7.1): instead of starting `hermes` itself, the core connects
 * to the socket fbrx-hermes.socket listens on, and fbrx-hermes-run.mjs (scripts/server) runs Hermes as fbrx-hermes for
 * that connection. This gives HermesConnection what looks like the child process it would have started: standard
 * input, output and errors, kill(), its exit code and its events, carried as JSON lines (see the runner for them).
 */
export function hermesOverSocket(socketPath: string): typeof spawn {
  return ((_command: string, args: readonly string[]) => {
    const child = new EventEmitter() as EventEmitter & {
      stdin: Writable;
      stdout: PassThrough;
      stderr: PassThrough;
      exitCode: number | null;
      signalCode: string | null;
      kill: (signal?: NodeJS.Signals | number) => boolean;
    };
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    const sock = connect(socketPath);
    const send = (m: unknown) => {
      if (!sock.destroyed) sock.write(`${JSON.stringify(m)}\n`);
    };
    let done = false;
    const finish = (code: number | null, signal: string | null) => {
      if (done) return;
      done = true;
      child.exitCode = code;
      child.signalCode = signal;
      stdout.end();
      stderr.end();
      sock.destroy();
      child.emit('exit', code, signal);
      // After the output has been read, as a child process's 'close' comes.
      setImmediate(() => child.emit('close', code, signal));
    };
    const failed = (message: string, code: string) => {
      if (done) return;
      done = true;
      stdout.end();
      stderr.end();
      sock.destroy();
      child.emit('error', Object.assign(new Error(message), { code }));
    };
    child.stdout = stdout;
    child.stderr = stderr;
    child.exitCode = null;
    child.signalCode = null;
    child.stdin = new Writable({
      write(chunk: Buffer | string, _enc, cb) {
        send({ in: chunk.toString() });
        cb();
      },
      final(cb) {
        send({ end: true });
        cb();
      },
    });
    child.kill = (signal) => {
      if (done) return false;
      send({ kill: signal === 'SIGINT' ? 'SIGINT' : 'SIGTERM' });
      // Asked for good: the connection goes, and the runner stops Hermes when it does.
      if (signal !== 'SIGINT') setTimeout(() => finish(null, 'SIGTERM'), 3000).unref?.();
      return true;
    };
    sock.setEncoding('utf8');
    send({ v: 1, args: [...args] });
    let buffer = '';
    sock.on('data', (d: string) => {
      buffer += d;
      let i: number;
      while ((i = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, i);
        buffer = buffer.slice(i + 1);
        let m: { o?: unknown; e?: unknown; exit?: unknown; signal?: unknown; error?: unknown; code?: unknown };
        try {
          m = JSON.parse(line);
        } catch {
          continue;
        }
        if (typeof m.o === 'string') stdout.write(m.o);
        else if (typeof m.e === 'string') stderr.write(m.e);
        else if ('exit' in m) finish(typeof m.exit === 'number' ? m.exit : null, typeof m.signal === 'string' ? m.signal : null);
        else if (typeof m.error === 'string') failed(m.error, typeof m.code === 'string' ? m.code : 'EIO');
      }
    });
    sock.on('error', (e: NodeJS.ErrnoException) =>
      failed(
        e.code === 'ENOENT' || e.code === 'ECONNREFUSED' ? 'Hermes Agent’s service is not running on this server (fbrx-hermes.socket: sudo systemctl status fbrx-hermes.socket)' : `Could not reach Hermes Agent’s service: ${e.message}`,
        e.code === 'ENOENT' || e.code === 'ECONNREFUSED' ? 'ENOSERVICE' : 'EIO',
      ),
    );
    sock.on('close', () => finish(child.exitCode, child.signalCode));
    return child;
  }) as unknown as typeof spawn;
}
