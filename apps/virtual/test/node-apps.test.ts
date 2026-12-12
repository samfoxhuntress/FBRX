import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { NodeApps } from '../src/node-apps';
import { NodeAppInstaller } from '../src/node-app-install';
import { NodeGateway, type GatewayNode } from '../src/node-gateway';

const TOKEN = `fbrx_nodesrv_${'s'.repeat(43)}`;
const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'fbrx-node-apps-'));
  dirs.push(d);
  return d;
};
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

/** What npm install --global leaves: the package in lib/node_modules, its command in bin. */
const fakeInstall = async (spec: string, prefix: string) => {
  const version = spec.slice(spec.lastIndexOf('@') + 1);
  mkdirSync(join(prefix, 'lib', 'node_modules', 'app'), { recursive: true });
  writeFileSync(join(prefix, 'lib', 'node_modules', 'app', 'VERSION'), version);
  mkdirSync(join(prefix, 'bin'), { recursive: true });
  writeFileSync(join(prefix, 'bin', 'claude'), `#!/bin/sh\necho "claude ${version} with node at $(command -v node >/dev/null && echo yes)"\n`, { mode: 0o755 });
};

describe('The apps AI Nodes run, kept by their server', () => {
  it('fetches an app the first time it is wanted, looks again every 6 hours, and keeps only the newest', async () => {
    let now = Date.parse('2026-12-10T10:00:00Z');
    let latest = '2.1.0';
    let asked = 0;
    const apps = new NodeApps({ dir: tmp(), latest: async () => (asked++, latest), install: fakeInstall, now: () => now });
    expect(apps.status('claude-code')).toEqual({ app: 'claude-code', state: 'missing', version: null, message: null, updating: false });
    await apps.refresh('claude-code');
    expect(apps.status('claude-code')).toMatchObject({ state: 'ready', version: '2.1.0' });
    const first = apps.kept('claude-code')!;
    expect(first).toMatchObject({ version: '2.1.0', sha256: expect.stringMatching(/^[0-9a-f]{64}$/), size: expect.any(Number) });
    // Within 6 hours, wanting it asks nothing.
    apps.want(['claude-code']);
    expect(asked).toBe(1);
    latest = '2.2.0';
    now += 6 * 3600_000 + 1;
    apps.want(['claude-code']);
    expect(apps.status('claude-code')).toMatchObject({ state: 'ready', version: '2.1.0', updating: true });
    // (The fetch it started, waited for.)
    await apps.refresh('claude-code');
    expect(asked).toBe(2);
    expect(apps.kept('claude-code')!.version).toBe('2.2.0');
    expect(existsSync(first.path)).toBe(false);
  });

  it('says why an app could not be fetched, and tries again 5 minutes on', async () => {
    let now = 0;
    let broken = true;
    let installs = 0;
    const apps = new NodeApps({ dir: tmp(), latest: async () => '0.9.0', install: async (spec, prefix) => (installs++, broken ? Promise.reject(new Error('npm ERR! 404')) : fakeInstall(spec, prefix)), now: () => now });
    await expect(apps.refresh('codex')).rejects.toThrow('npm ERR! 404');
    expect(apps.status('codex')).toMatchObject({ state: 'failed', message: 'Codex could not be fetched from its maker: npm ERR! 404' });
    broken = false;
    // Within 5 minutes, wanting it again starts nothing.
    apps.want(['codex']);
    expect(apps.status('codex')).toMatchObject({ state: 'failed', updating: false });
    expect(installs).toBe(1);
    now += 5 * 60_000 + 1;
    apps.want(['codex']);
    expect(apps.status('codex').state).toBe('getting');
    await apps.refresh('codex');
    expect(installs).toBe(2);
    expect(apps.status('codex')).toMatchObject({ state: 'ready', version: '0.9.0', message: null });
  });
});

// The node's side runs on Linux (the FBRX Server Node); the commands it puts in place are shell scripts.
describe.skipIf(process.platform === 'win32')('An AI Node getting its agent’s app from its server', () => {
  it('installs the app its server keeps, holds a newer one while a chat runs, and refuses one that does not match', async () => {
    let now = 0;
    let latest = '2.1.0';
    const apps = new NodeApps({ dir: tmp(), latest: async () => latest, install: fakeInstall, now: () => now });
    await apps.refresh('claude-code');
    let node: GatewayNode = { agentId: 'coder', internet: 'provider', providerId: 'anthropic', app: 'claude-code' };
    let tamper = false;
    const gw = new NodeGateway({
      host: '127.0.0.1',
      providerPort: 0,
      proxyPort: 0,
      who: (_ip, agent, token) => (agent === 'coder' && token === TOKEN ? node : null),
      forward: () => undefined,
      app: (a) => {
        const kept = apps.kept(a);
        return { kept: kept && tamper ? { ...kept, sha256: '0'.repeat(64) } : kept, message: apps.status(a).message };
      },
    });
    const { providerPort } = await gw.listen();
    const root = tmp();
    const installer = new NodeAppInstaller({ agent: 'coder', serverToken: TOKEN, providers: `http://127.0.0.1:${providerPort}`, dir: join(root, 'opt'), binDir: join(root, 'bin'), nodeBin: dirname(process.execPath) });
    try {
      expect(installer.ready()).toBe(false);
      expect(installer.doing()).toBe('getting its app ready');
      await installer.check();
      expect(installer.status()).toEqual({ app: 'claude-code', version: '2.1.0', state: 'ready', message: null });
      expect(installer.ready()).toBe(true);
      // Its command, run with FBRX's own Node.js on its path.
      expect(execFileSync(join(root, 'bin', 'claude'), { encoding: 'utf8' })).toBe('claude 2.1.0 with node at yes\n');
      expect(readFileSync(join(root, 'opt', 'claude-code-2.1.0', 'lib', 'node_modules', 'app', 'VERSION'), 'utf8')).toBe('2.1.0');

      // A newer version on the server: it waits while a chat runs, the one installed still in use.
      latest = '2.2.0';
      now += 6 * 3600_000 + 1;
      await apps.refresh('claude-code');
      const release = installer.hold();
      await installer.check();
      expect(installer.status()).toMatchObject({ version: '2.1.0', state: 'ready', message: 'Claude Code 2.2.0 waits until no chat is running' });
      release();
      await installer.check();
      expect(installer.status()).toEqual({ app: 'claude-code', version: '2.2.0', state: 'ready', message: null });
      expect(execFileSync(join(root, 'bin', 'claude'), { encoding: 'utf8' })).toBe('claude 2.2.0 with node at yes\n');
      expect(readdirSync(join(root, 'opt')).sort()).toEqual(['claude-code-2.2.0', 'installed.json']);

      // One that does not match its checksum is not installed; the one here stays.
      latest = '2.3.0';
      now += 6 * 3600_000 + 1;
      await apps.refresh('claude-code');
      tamper = true;
      await installer.check();
      expect(installer.status()).toMatchObject({ version: '2.2.0', state: 'ready', message: 'Claude Code 2.3.0 could not be installed: it does not match its checksum' });
      expect(readdirSync(join(root, 'opt')).sort()).toEqual(['claude-code-2.2.0', 'installed.json']);

      // Its agent given another app the server is still getting: the node says so while it waits.
      node = { ...node, app: 'codex' };
      await installer.check();
      expect(installer.ready()).toBe(false);
      expect(installer.doing()).toBe('waiting for its server to get Codex from its maker');
      // And an agent that runs no app needs none.
      node = { ...node, app: null };
      await installer.check();
      expect(installer.status().state).toBe('none');
      expect(installer.ready()).toBe(true);
    } finally {
      await gw.close();
    }
  });
});
