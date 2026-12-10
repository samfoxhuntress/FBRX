#!/usr/bin/env node
// The FBRX Server Node's first-start setup (2.8.0). cloud-init runs it once each time a node is made (and made again by
// Rebuild), after writing what the node's server told it to /etc/fbrx-server-node/node.json: the agent it is for, the
// token the server calls it with, the token it calls the server with, where the server is, its preset, and where its
// apps reach their AI provider and the web (the server adds the key; the node holds none).
//
//   sudo fbrx-server-node-setup          (cloud-init runs it; running it again does no harm)
//
// It makes the agent's data disk ready (formatted the first time, and kept by Rebuild, updates and restores), keeps the
// agent's folders on it, tells the console it is a node, makes sure nobody can sign in with a local password or SSH
// (people sign in with their accounts in the server's directory), and starts FBRX.
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const PATHS = {
  settings: '/etc/fbrx-server-node/node.json',
  // The data disk's serial number (fbrx-data) names it, whatever its device.
  dataDisk: '/dev/disk/by-id/virtio-fbrx-data',
  data: '/var/lib/fbrx-node',
  fstab: '/etc/fstab',
  virtualEnv: '/etc/fbrx-virtual/fbrx-virtual.env',
  coreEnv: '/etc/fbrx-core/fbrx-core.env',
  release: '/etc/fbrx-server-release',
};

/**
 * The agent's folders, kept on the data disk: the core's (its chats, memory and its apps' settings) and Hermes's; and
 * the recordings of the node's terminal, so a node made again keeps them.
 */
export const ON_DATA = [
  { dir: '/var/lib/fbrx-core', sub: 'core', owner: 'fbrx-core', mode: '0700' },
  { dir: '/var/lib/fbrx-hermes', sub: 'hermes', owner: 'fbrx-hermes', mode: '0700' },
  { dir: '/var/lib/fbrx-virtual/terminal', sub: 'terminal', owner: 'root', mode: '0700' },
];

const PRESETS = ['locked', 'supervised', 'trusted'];

/** What the server told the node, checked: anything else stops the setup with a plain reason. */
export function readSettings(text) {
  let s;
  try {
    s = JSON.parse(text);
  } catch {
    throw new Error('node.json is not JSON');
  }
  if (!s || typeof s !== 'object') throw new Error('node.json is not a set of settings');
  if (typeof s.agent !== 'string' || !/^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/.test(s.agent)) throw new Error('node.json names no agent');
  if (typeof s.token !== 'string' || !/^fbrx_node_[A-Za-z0-9_-]{20,}$/.test(s.token)) throw new Error('node.json has no token for the server to call this node with');
  if (typeof s.serverToken !== 'string' || !/^fbrx_nodesrv_[A-Za-z0-9_-]{20,}$/.test(s.serverToken)) throw new Error('node.json has no token for this node to call its server with');
  let server;
  try {
    server = new URL(s.server);
  } catch {
    throw new Error('node.json has no server address');
  }
  if (server.protocol !== 'http:' && server.protocol !== 'https:') throw new Error('node.json has no server address');
  if (!PRESETS.includes(s.preset)) throw new Error('node.json has no preset (locked, supervised or trusted)');
  // Where its apps reach their AI provider, and the web proxy (an earlier server sent neither).
  const at = (name) => {
    if (s[name] === undefined) return {};
    let u;
    try {
      u = new URL(s[name]);
    } catch {
      throw new Error(`node.json's ${name} is not an address`);
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error(`node.json's ${name} is not an address`);
    return { [name]: u.origin };
  };
  return { agent: s.agent, token: s.token, serverToken: s.serverToken, server: server.origin, preset: s.preset, ...at('providers'), ...at('proxy') };
}

/**
 * What the agent's apps are told, in the core's settings (it runs them): every app reaches its AI provider at its
 * server, /p/<agent>, with the node's own token in the key's place (the server adds the key), and the web through the
 * server's proxy, which lets through only a node whose preset allows any site.
 */
export function appEnv(s) {
  if (!s.providers) return {};
  const base = `${s.providers}/p/${s.agent}`;
  const local = `${new URL(s.providers).hostname},localhost,127.0.0.1,::1`;
  const env = {
    ANTHROPIC_BASE_URL: base,
    ANTHROPIC_API_KEY: s.serverToken,
    OPENAI_BASE_URL: base,
    OPENAI_API_KEY: s.serverToken,
    CODEX_API_KEY: s.serverToken,
    GOOGLE_GEMINI_BASE_URL: base,
    GEMINI_API_KEY: s.serverToken,
    // Claude Code: no updates of its own (its server brings them) and nothing sent but the chat.
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    NO_PROXY: local,
    no_proxy: local,
  };
  if (s.proxy) {
    const u = new URL(s.proxy);
    u.username = s.agent;
    u.password = s.serverToken;
    const proxy = u.href.replace(/\/$/, '');
    Object.assign(env, { HTTPS_PROXY: proxy, HTTP_PROXY: proxy, https_proxy: proxy, http_proxy: proxy });
  }
  return env;
}

/** /etc/fstab with the data disk and the agent's folders on it, in place of any earlier lines for the same places. */
export function withMounts(fstab, uuid, paths = PATHS, onData = ON_DATA) {
  const ours = new Set([paths.data, ...onData.map((d) => d.dir)]);
  const kept = fstab.split('\n').filter((line) => {
    const f = line.trim().split(/\s+/);
    return !(f.length >= 2 && !line.trim().startsWith('#') && ours.has(f[1]));
  });
  while (kept.length && kept[kept.length - 1] === '') kept.pop();
  return [
    ...kept,
    `UUID=${uuid} ${paths.data} ext4 defaults,nofail 0 2`,
    ...onData.map((d) => `${paths.data}/${d.sub} ${d.dir} none bind,nofail,x-systemd.requires-mounts-for=${paths.data} 0 0`),
    '',
  ].join('\n');
}

/** An env file with these settings set (changed in place, or added at the end). */
export function withEnv(text, values) {
  const lines = text.split('\n');
  while (lines.length && lines[lines.length - 1] === '') lines.pop();
  for (const [k, v] of Object.entries(values)) {
    const at = lines.findIndex((l) => l.startsWith(`${k}=`));
    if (at >= 0) lines[at] = `${k}=${v}`;
    else lines.push(`${k}=${v}`);
  }
  return `${lines.join('\n')}\n`;
}

/**
 * The setup, step by step. `run` runs a command (and throws when it fails); `ok` runs one whose failure is fine.
 * Returns what it did, for the log.
 */
export function setup({ run, ok = (cmd, args) => { try { return run(cmd, args); } catch { return null; } }, paths = PATHS, onData = ON_DATA, log = () => {} }) {
  if (!existsSync(paths.settings)) throw new Error(`No ${paths.settings}: an FBRX Server writes it when it makes a node, at the node's first start`);
  const s = readSettings(readFileSync(paths.settings, 'utf8'));
  log(`FBRX Server Node for ${s.agent} (${s.preset}), its server at ${s.server}`);

  // The agent's data disk: formatted the first time only, so a Rebuild finds the agent's data again.
  let fresh = false;
  if (existsSync(paths.dataDisk)) {
    const type = (ok('blkid', ['-o', 'value', '-s', 'TYPE', paths.dataDisk]) ?? '').trim();
    if (!type) {
      log('A new data disk: formatting it');
      run('mkfs.ext4', ['-q', '-L', 'fbrx-data', paths.dataDisk]);
      fresh = true;
    } else if (type !== 'ext4') {
      throw new Error(`The data disk holds ${type}, not FBRX's ext4: left as it is`);
    }
    const uuid = run('blkid', ['-o', 'value', '-s', 'UUID', paths.dataDisk]).trim();
    writeFileSync(paths.fstab, withMounts(existsSync(paths.fstab) ? readFileSync(paths.fstab, 'utf8') : '', uuid, paths, onData));
    mkdirSync(paths.data, { recursive: true });
    ok('umount', [paths.data]);
    run('mount', [paths.data]);
    for (const d of onData) {
      const there = `${paths.data}/${d.sub}`;
      if (!existsSync(there)) {
        mkdirSync(there, { recursive: true });
        // What the image put there (empty folders, the core's first settings) moves onto the disk once.
        if (existsSync(d.dir)) ok('cp', ['-a', `${d.dir}/.`, there]);
      }
      mkdirSync(d.dir, { recursive: true });
      ok('umount', [d.dir]);
      run('mount', [d.dir]);
      ok('chown', ['-R', `${d.owner}:${d.owner}`, there]);
      ok('chmod', [d.mode, there]);
    }
    log(fresh ? 'The data disk is ready' : 'The data disk is back, with the agent’s data');
  } else {
    log('No data disk: the agent’s data stays on the system disk (a Rebuild loses it)');
  }

  // The console runs as a node: no hypervisor, its people's sign-ins checked by the server.
  if (existsSync(paths.virtualEnv)) writeFileSync(paths.virtualEnv, withEnv(readFileSync(paths.virtualEnv, 'utf8'), { FBRX_V_ROLES: 'node,ai', FBRX_V_NODE_SETTINGS: paths.settings }));
  // The core runs the agent its server's chats name, right here, with its apps told where their provider is. The node's
  // token is in it: root only.
  if (existsSync(paths.coreEnv)) {
    writeFileSync(paths.coreEnv, withEnv(readFileSync(paths.coreEnv, 'utf8'), { FBRX_NODE: '1', ...appEnv(s) }), { mode: 0o600 });
    chmodSync(paths.coreEnv, 0o600);
  }

  // Nobody signs in with a local password or SSH.
  ok('systemctl', ['mask', '--now', 'ssh.service', 'ssh.socket']);
  ok('passwd', ['-l', 'root']);

  ok('systemctl', ['daemon-reload']);
  run('systemctl', ['restart', 'fbrx-core.service']);
  run('systemctl', ['restart', 'fbrx-virtual.service']);
  const version = existsSync(paths.release) ? (/^VERSION="?([^"\n]*)"?$/m.exec(readFileSync(paths.release, 'utf8'))?.[1] ?? null) : null;
  const done = { agent: s.agent, preset: s.preset, version, freshData: fresh, at: new Date().toISOString() };
  if (existsSync(paths.data)) writeFileSync(`${paths.data}/setup.json`, `${JSON.stringify(done, null, 2)}\n`);
  log(`Set up${version ? ` (FBRX Server Node ${version})` : ''}`);
  return done;
}

/**
 * Back to the FBRX Server Node before (sudo fbrx-server update rollback, in the node's terminal): asks its server,
 * which makes the node again from the image before, with the agent's data kept. Resolves with what the server
 * answered.
 */
export async function rollback({ paths = PATHS, fetchImpl = fetch } = {}) {
  const s = readSettings(readFileSync(paths.settings, 'utf8'));
  if (!s.providers) throw new Error('This node was set up by a server that does not update its nodes');
  const r = await fetchImpl(`${s.providers}/a/${s.agent}/rollback`, { method: 'POST', headers: { 'x-api-key': s.serverToken }, signal: AbortSignal.timeout(30_000) });
  const body = await r.json().catch(() => ({}));
  if (r.status !== 202) throw new Error(body?.error?.message ?? `Its server answered ${r.status}`);
  return body;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1] && process.argv[2] === 'rollback') {
  rollback().then(
    (r) => console.log(`Going back from FBRX Server Node ${r.from} to ${r.to}: this node stops in a moment and is made again from that image, with the agent's data kept.`),
    (e) => {
      console.error(`fbrx-server update rollback: ${e instanceof Error ? e.message : String(e)}`);
      process.exit(1);
    },
  );
} else if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    setup({ run: (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }), log: (m) => console.log(`fbrx-server-node-setup: ${m}`) });
  } catch (e) {
    console.error(`fbrx-server-node-setup: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }
}
