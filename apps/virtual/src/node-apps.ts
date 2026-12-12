import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { NODE_AI_APP_NAMES, NODE_APP_PACKAGES, type NodeAiApp, type NodeAppView } from '@fbrx/shared';
import { errorMessage } from './errors';

/**
 * The apps AI Nodes run (Claude Code, Codex, Gemini CLI; 2.8.0): other companies' software, under their makers' terms,
 * so never part of the FBRX Server Node image. The first time an agent is given one, this server fetches it from its
 * maker's own npm package and installs it as npm would (the maker's install steps run in an account of no rights,
 * never as root), then keeps it packed for its nodes, which have no internet: each installs it from here. Every 6
 * hours the server looks for a newer version, and the nodes take it when no chat is running.
 */

const CHECK_EVERY_MS = 6 * 3600_000;
/** After a failure, the next try (an agent saved again, or the minute's round). */
const RETRY_MS = 5 * 60_000;

/** What this server keeps of an app, ready for its nodes. */
export interface KeptApp {
  version: string;
  file: string;
  sha256: string;
  size: number;
  at: string;
}

export interface NodeAppsOptions {
  /** Where the packed apps are kept (dataDir/node-apps). */
  dir: string;
  /** The newest version of a package (its maker's npm registry entry). */
  latest?: (pkg: string) => Promise<string>;
  /** Installs a package as npm install --global would, into prefix (bin/ and lib/node_modules/ in it). */
  install?: (spec: string, prefix: string) => Promise<void>;
  /** Packs an installed prefix (bin/ and lib/) into a .tar.gz. */
  pack?: (prefix: string, file: string) => Promise<void>;
  now?: () => number;
  log?: (msg: string) => void;
}

const run = (cmd: string, args: string[], o: { env?: NodeJS.ProcessEnv; timeoutMs?: number } = {}) =>
  new Promise<string>((resolve, reject) => {
    execFile(cmd, args, { env: o.env ?? process.env, timeout: o.timeoutMs ?? 15 * 60_000, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(new Error(`${String(stderr || stdout || err.message).trim().split('\n').slice(-3).join(' ').slice(0, 400)}`));
      else resolve(String(stdout));
    });
  });

/** The newest version, from the npm registry (through the server's own way out, as npm itself would go). */
export async function npmLatest(pkg: string, fetchImpl: typeof fetch = fetch): Promise<string> {
  const r = await fetchImpl(`https://registry.npmjs.org/${pkg.replace('/', '%2f')}/latest`, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(30_000) });
  if (!r.ok) throw new Error(`The npm registry answered ${r.status} for ${pkg}`);
  const v = ((await r.json()) as { version?: unknown }).version;
  if (typeof v !== 'string' || !/^\d+\.\d+\.\d+[0-9A-Za-z.+-]*$/.test(v)) throw new Error(`The npm registry gave no version for ${pkg}`);
  return v;
}

/**
 * npm install --global, with the npm beside this program's Node.js. As root (FBRX Server), npm and the package's own
 * install steps run as nobody, in a folder of their own, so a package can change nothing else on the server.
 */
export async function npmInstall(spec: string, prefix: string): Promise<void> {
  const bin = dirname(process.execPath);
  mkdirSync(join(prefix, '.npm'), { recursive: true });
  const env: NodeJS.ProcessEnv = { PATH: `${bin}:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin`, HOME: prefix, npm_config_cache: join(prefix, '.npm'), npm_config_update_notifier: 'false', npm_config_fund: 'false', npm_config_audit: 'false' };
  // The server's own way out, and npm settings given to FBRX Virtual (a proxy, a registry mirror, a certificate file);
  // not a user's npmrc, which the account npm runs as cannot read.
  for (const [k, v] of Object.entries(process.env)) {
    if (v && (/^(HTTPS?_PROXY|NO_PROXY|https?_proxy|no_proxy|NODE_EXTRA_CA_CERTS|SSL_CERT_FILE)$/.test(k) || (/^npm_config_/i.test(k) && !/^npm_config_(userconfig|cache|prefix|globalconfig)$/i.test(k)))) env[k] = v;
  }
  const args = ['install', '--global', '--prefix', prefix, '--omit=dev', '--no-audit', '--no-fund', spec];
  if (process.platform === 'linux' && process.getuid?.() === 0) {
    await run('chown', ['-R', 'nobody', prefix]);
    await run('runuser', ['-m', '-u', 'nobody', '--', join(bin, 'npm'), ...args], { env });
  } else {
    await run(join(bin, process.platform === 'win32' ? 'npm.cmd' : 'npm'), args, { env });
  }
}

/** bin/ and lib/ of an installed prefix, owned by root in the archive (nodes unpack it as root). */
export async function tarPack(prefix: string, file: string): Promise<void> {
  await run('tar', ['-czf', file, '--owner=0', '--group=0', '--numeric-owner', '-C', prefix, 'bin', 'lib']);
}

export function sha256Of(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = createHash('sha256');
    createReadStream(file)
      .on('data', (c) => h.update(c))
      .on('end', () => resolve(h.digest('hex')))
      .on('error', reject);
  });
}

/**
 * For a server without a hypervisor of its own (simulated, development): the apps are not fetched; a stand-in of each,
 * version 1.0.0, is kept instead.
 */
export const simulatedNodeApps: Pick<NodeAppsOptions, 'latest' | 'install' | 'pack'> = {
  latest: async () => '1.0.0',
  install: async (spec, prefix) => {
    mkdirSync(join(prefix, 'bin'), { recursive: true });
    writeFileSync(join(prefix, 'bin', 'app'), `#!/bin/sh\necho "${spec} (simulated)"\n`, { mode: 0o755 });
  },
  pack: async (prefix, file) => writeFileSync(file, `simulated ${readdirSync(join(prefix, 'bin')).join(',')}\n`),
};

export class NodeApps {
  private getting = new Map<NodeAiApp, Promise<void>>();
  private failed = new Map<NodeAiApp, { message: string; at: number }>();
  private checked = new Map<NodeAiApp, number>();

  constructor(private readonly o: NodeAppsOptions) {}

  private now(): number {
    return this.o.now?.() ?? Date.now();
  }

  private appDir(app: NodeAiApp): string {
    return join(this.o.dir, app);
  }

  /** The app as kept here, packed and checked (null: not yet). */
  kept(app: NodeAiApp): (KeptApp & { path: string }) | null {
    try {
      const k = JSON.parse(readFileSync(join(this.appDir(app), 'ready.json'), 'utf8')) as KeptApp;
      const path = join(this.appDir(app), k.file);
      return existsSync(path) ? { ...k, path } : null;
    } catch {
      return null;
    }
  }

  status(app: NodeAiApp): NodeAppView {
    const k = this.kept(app);
    const f = this.failed.get(app);
    const state = this.getting.has(app) && !k ? 'getting' : k ? 'ready' : f ? 'failed' : this.getting.has(app) ? 'getting' : 'missing';
    return { app, state, version: k?.version ?? null, message: f?.message ?? null, updating: this.getting.has(app) && !!k };
  }

  /**
   * The apps agents run in their nodes now: each fetched the first time, then looked at again every 6 hours (sooner
   * after a failure, 5 minutes on). Returns at once; the fetching goes on.
   */
  want(apps: Iterable<NodeAiApp>): void {
    for (const app of new Set(apps)) {
      if (this.getting.has(app)) continue;
      const f = this.failed.get(app);
      if (f && this.now() - f.at < RETRY_MS) continue;
      const k = this.kept(app);
      if (k && this.now() - (this.checked.get(app) ?? Date.parse(k.at) ?? 0) < CHECK_EVERY_MS) continue;
      void this.refresh(app).catch(() => undefined);
    }
  }

  /** Fetches the app's newest version, when it is not the one kept (once at a time). */
  refresh(app: NodeAiApp): Promise<void> {
    const going = this.getting.get(app);
    if (going) return going;
    const p = this.fetch(app)
      .then(() => {
        this.failed.delete(app);
      })
      .catch((e) => {
        this.failed.set(app, { message: `${NODE_AI_APP_NAMES[app]} could not be fetched from its maker: ${errorMessage(e)}`, at: this.now() });
        this.o.log?.(`AI Nodes: ${NODE_AI_APP_NAMES[app]} could not be fetched (${errorMessage(e)})`);
        throw e;
      })
      .finally(() => {
        this.getting.delete(app);
      });
    this.getting.set(app, p);
    return p;
  }

  private async fetch(app: NodeAiApp): Promise<void> {
    const pkg = NODE_APP_PACKAGES[app];
    const version = await (this.o.latest ?? ((p: string) => npmLatest(p)))(pkg);
    this.checked.set(app, this.now());
    if (this.kept(app)?.version === version) return;
    const dir = this.appDir(app);
    mkdirSync(dir, { recursive: true });
    // Installed in a folder of its own under the system's temporary folder: the account npm runs as reaches nothing
    // of this server's own (its data folder is root's alone).
    const stage = mkdtempSync(join(tmpdir(), `fbrx-node-app-${app}-`));
    try {
      this.o.log?.(`AI Nodes: fetching ${NODE_AI_APP_NAMES[app]} ${version} (${pkg}) for the nodes`);
      await (this.o.install ?? npmInstall)(`${pkg}@${version}`, stage);
      if (!existsSync(join(stage, 'bin')) || !readdirSync(join(stage, 'bin')).length) throw new Error(`${pkg} ${version} installed no program`);
      const file = `${app}-${version}.tar.gz`;
      const part = join(dir, `${file}.part`);
      await (this.o.pack ?? tarPack)(stage, part);
      renameSync(part, join(dir, file));
      const kept: KeptApp = { version, file, sha256: await sha256Of(join(dir, file)), size: statSync(join(dir, file)).size, at: new Date(this.now()).toISOString() };
      writeFileSync(join(dir, 'ready.json.part'), JSON.stringify(kept));
      renameSync(join(dir, 'ready.json.part'), join(dir, 'ready.json'));
      // Only the newest is kept: a node that is made again takes it at its first start.
      for (const f of readdirSync(dir)) if (f !== file && f !== 'ready.json' && f.endsWith('.tar.gz')) rmSync(join(dir, f), { force: true });
      this.o.log?.(`AI Nodes: ${NODE_AI_APP_NAMES[app]} ${version} is ready for the nodes`);
    } finally {
      rmSync(stage, { recursive: true, force: true });
    }
  }
}
