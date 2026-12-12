import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { NODE_AI_APPS, NODE_AI_APP_NAMES, type NodeAiApp } from '@fbrx/shared';
import { errorMessage } from './errors';

/**
 * An AI Node getting its agent's app (2.8.0): the node has no internet, so it asks its server, which keeps the app as
 * its maker's npm package installed it (NodeApps). The node checks it against the server's checksum, unpacks it, and
 * puts its commands where FBRX's core finds them, run with FBRX's own Node.js. At its first start, then every 6 hours;
 * a newer version waits until no chat is running, and the one before stays in use meanwhile.
 */

export interface NodeAppState {
  app: NodeAiApp | null;
  version: string | null;
  /** checking: not asked yet; none: its agent runs no app; waiting: its server is getting it; ready; failed. */
  state: 'checking' | 'none' | 'installing' | 'waiting' | 'ready' | 'failed';
  message: string | null;
}

interface Installed {
  app: NodeAiApp;
  version: string;
  sha256: string;
  bins: string[];
}

export interface NodeAppInstallerOptions {
  agent: string;
  serverToken: string;
  /** The server's gateway for this node (node.json's providers). */
  providers: string;
  /** Where apps are unpacked (/opt/fbrx-apps). */
  dir: string;
  /** Where their commands go (/usr/local/bin, on the core's PATH). */
  binDir: string;
  /** FBRX's own Node.js (its bin folder), for the apps that run on Node.js. */
  nodeBin: string;
  fetchImpl?: typeof fetch;
  untar?: (file: string, to: string) => Promise<void>;
  log?: (msg: string) => void;
  /** How often it asks its server (6 hours), and how soon again while it has no app (30 seconds). */
  everyMs?: number;
  retryMs?: number;
}

const untarGz = (file: string, to: string) =>
  new Promise<void>((resolve, reject) => {
    execFile('tar', ['-xzf', file, '-C', to, '--no-same-owner'], { timeout: 10 * 60_000 }, (err, _out, stderr) => (err ? reject(new Error(String(stderr || err.message).trim().slice(0, 300))) : resolve()));
  });

export class NodeAppInstaller {
  private st: NodeAppState = { app: null, version: null, state: 'checking', message: null };
  private chats = 0;
  private timer: NodeJS.Timeout | null = null;
  private checking: Promise<void> | null = null;
  private stopped = false;

  constructor(private readonly o: NodeAppInstallerOptions) {
    const i = this.installed();
    if (i) this.st = { app: i.app, version: i.version, state: 'ready', message: null };
  }

  private installed(): Installed | null {
    try {
      const i = JSON.parse(readFileSync(join(this.o.dir, 'installed.json'), 'utf8')) as Installed;
      return NODE_AI_APPS.includes(i.app) && existsSync(join(this.o.dir, `${i.app}-${i.version}`)) ? i : null;
    } catch {
      return null;
    }
  }

  status(): NodeAppState {
    return { ...this.st };
  }

  /** Whether a chat can run: its agent's app is installed (any version), or it needs none. */
  ready(): boolean {
    if (this.st.state === 'none') return true;
    const i = this.installed();
    return !!i && (this.st.app === null || i.app === this.st.app);
  }

  /** What it is doing while a chat cannot run yet, for the person waiting ("installing Claude Code 2.1.0"). */
  doing(): string | null {
    if (this.ready()) return null;
    const name = this.st.app ? NODE_AI_APP_NAMES[this.st.app] : 'its app';
    if (this.st.state === 'installing') return `installing ${name}${this.st.version ? ` ${this.st.version}` : ''}`;
    if (this.st.state === 'waiting') return `waiting for its server to get ${name} from its maker`;
    if (this.st.state === 'failed') return `unable to install ${name} (${this.st.message ?? 'it failed'})`;
    return 'getting its app ready';
  }

  /** A chat is running: no update starts until it ends (call what this returns then). */
  hold(): () => void {
    this.chats++;
    let done = false;
    return () => {
      if (!done) this.chats--;
      done = true;
    };
  }

  start(): void {
    this.stopped = false;
    void this.round();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private async round(): Promise<void> {
    await this.check().catch(() => undefined);
    if (this.stopped) return;
    const soon = !this.ready() || this.st.message !== null;
    this.timer = setTimeout(() => void this.round(), soon ? (this.o.retryMs ?? 30_000) : (this.o.everyMs ?? 6 * 3600_000));
    this.timer.unref?.();
  }

  /** Asks its server for its agent's app, and installs it when it is not the one here (once at a time). */
  check(): Promise<void> {
    this.checking ??= this.checkNow().finally(() => {
      this.checking = null;
    });
    return this.checking;
  }

  private async checkNow(): Promise<void> {
    const f = this.o.fetchImpl ?? fetch;
    const base = `${this.o.providers}/a/${this.o.agent}`;
    const auth = { 'x-api-key': this.o.serverToken };
    const i = this.installed();
    let r: Response;
    try {
      r = await f(base, { headers: auth, signal: AbortSignal.timeout(15_000) });
    } catch (e) {
      this.st = { ...this.st, message: `Its server did not answer (${errorMessage(e)})` };
      return;
    }
    const body = (await r.json().catch(() => ({}))) as { app?: NodeAiApp | null; version?: string; sha256?: string; size?: number; message?: string };
    if (r.status === 503 && body.app) {
      this.st = i?.app === body.app ? { app: i.app, version: i.version, state: 'ready', message: null } : { app: body.app, version: null, state: 'waiting', message: body.message ?? null };
      return;
    }
    if (!r.ok) {
      this.st = { ...this.st, message: `Its server answered ${r.status}` };
      return;
    }
    if (!body.app) {
      this.st = { app: null, version: null, state: 'none', message: null };
      return;
    }
    if (!NODE_AI_APPS.includes(body.app) || typeof body.version !== 'string' || !/^[0-9A-Za-z.+-]{1,64}$/.test(body.version) || typeof body.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(body.sha256)) {
      this.st = { ...this.st, message: 'Its server named no app this node can install' };
      return;
    }
    const want = { app: body.app, version: body.version, sha256: body.sha256 };
    if (i && i.app === want.app && i.version === want.version) {
      this.st = { app: i.app, version: i.version, state: 'ready', message: null };
      return;
    }
    // A chat is running with the app here: the newer one waits for the next round.
    if (i && i.app === want.app && this.chats > 0) {
      this.st = { app: i.app, version: i.version, state: 'ready', message: `${NODE_AI_APP_NAMES[want.app]} ${want.version} waits until no chat is running` };
      return;
    }
    try {
      await this.install(want, `${base}/package`, auth);
    } catch (e) {
      const message = `${NODE_AI_APP_NAMES[want.app]} ${want.version} could not be installed: ${errorMessage(e)}`;
      this.o.log?.(`AI Node: ${message}`);
      this.st = i && i.app === want.app ? { app: i.app, version: i.version, state: 'ready', message } : { app: want.app, version: want.version, state: 'failed', message };
    }
  }

  private async install(want: { app: NodeAiApp; version: string; sha256: string }, url: string, auth: Record<string, string>) {
    this.st = { app: want.app, version: want.version, state: 'installing', message: null };
    this.o.log?.(`AI Node: installing ${NODE_AI_APP_NAMES[want.app]} ${want.version} from its server`);
    mkdirSync(this.o.dir, { recursive: true });
    const part = join(this.o.dir, `.${want.app}-${want.version}.tar.gz.part`);
    const target = join(this.o.dir, `${want.app}-${want.version}`);
    const fresh = `${target}.new`;
    try {
      const r = await (this.o.fetchImpl ?? fetch)(url, { headers: auth, signal: AbortSignal.timeout(30 * 60_000) });
      if (!r.ok || !r.body) throw new Error(`its server answered ${r.status}`);
      const hash = createHash('sha256');
      const tap = new Transform({
        transform(chunk: Buffer, _enc, cb) {
          hash.update(chunk);
          cb(null, chunk);
        },
      });
      await pipeline(Readable.fromWeb(r.body as never), tap, createWriteStream(part));
      if (hash.digest('hex') !== want.sha256) throw new Error('it does not match its checksum');
      rmSync(fresh, { recursive: true, force: true });
      mkdirSync(fresh, { recursive: true });
      await (this.o.untar ?? untarGz)(part, fresh);
      const bins = existsSync(join(fresh, 'bin')) ? readdirSync(join(fresh, 'bin')).filter((b) => /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(b)) : [];
      if (!bins.length) throw new Error('it has no program in it');
      rmSync(target, { recursive: true, force: true });
      renameSync(fresh, target);
      // Its commands, run with FBRX's Node.js (the apps written for Node.js name no path to it).
      const before = this.installed();
      mkdirSync(this.o.binDir, { recursive: true });
      for (const b of bins) {
        const to = join(this.o.binDir, b);
        writeFileSync(`${to}.part`, `#!/bin/sh\n# ${NODE_AI_APP_NAMES[want.app]} ${want.version}, installed by FBRX from this node's server.\nPATH="${this.o.nodeBin}:$PATH"\nexport PATH\nexec "${join(target, 'bin', b)}" "$@"\n`, { mode: 0o755 });
        renameSync(`${to}.part`, to);
      }
      for (const b of before?.bins ?? []) if (!bins.includes(b)) rmSync(join(this.o.binDir, b), { force: true });
      writeFileSync(join(this.o.dir, 'installed.json.part'), JSON.stringify({ ...want, bins } satisfies Installed));
      renameSync(join(this.o.dir, 'installed.json.part'), join(this.o.dir, 'installed.json'));
      // One app, one version: the rest goes.
      for (const d of readdirSync(this.o.dir)) if (d !== `${want.app}-${want.version}` && d !== 'installed.json' && !d.startsWith('.')) rmSync(join(this.o.dir, d), { recursive: true, force: true });
      this.st = { app: want.app, version: want.version, state: 'ready', message: null };
      this.o.log?.(`AI Node: ${NODE_AI_APP_NAMES[want.app]} ${want.version} is installed`);
    } finally {
      rmSync(part, { force: true });
      rmSync(fresh, { recursive: true, force: true });
    }
  }
}
