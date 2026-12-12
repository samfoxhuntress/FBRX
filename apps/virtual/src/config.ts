import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import type { TerminalConfig } from './host-terminal';
import { DEFAULT_LOCAL_API_PORT, HA_HEARTBEAT_MS, HA_HEARTBEAT_PORT, isCidr, isIPv4, networkOf, parseCidr, VIRTUAL_DEFAULT_PORT } from '@fbrx/shared';

/** An IPv4 address with its network size (192.168.50.1/24), or null. */
const cidr4 = (s: string | undefined): string | null => (s && s.includes('/') && parseCidr(s)?.family === 4 ? s : null);

export interface VirtualConfig {
  host: string;
  port: number;
  dataDir: string;
  /** "libvirt" runs real virtual machines; "simulated" pretends (development, demos, tests); "none": no virtual role. */
  driver: 'libvirt' | 'simulated' | 'none';
  /** What this server does (FBRX Server roles): virtual, ai, gate, minidome, time. The console shows what is there. */
  roles: string[];
  /**
   * FBRX Gate (the gate role): "linux" applies to this system, "simulated" pretends (development). The ports it
   * starts with on a new gate.
   */
  gate: {
    mode: 'linux' | 'simulated';
    wan: string;
    lan: string;
    /** "commit": put the starter configuration in place at the first start (the installer sets this up). */
    first: 'commit' | 'wait';
    /** A private network on the internet side allowed to manage the gate (so an install over that side keeps working). */
    manageFromWan: string | null;
    /** The gate's address in your network, when the installer chose it (else one clear of the internet side's). */
    lanAddress: string | null;
    /** A fixed internet address (FBRX_V_GATE_WAN_ADDRESS + FBRX_V_GATE_WAN_GATEWAY), else DHCP. */
    wanStatic: { address: string; gateway: string } | null;
  };
  libvirtUri: string;
  imagesDir: string;
  isosDir: string;
  /**
   * HTTPS: "self-signed" makes FBRX Virtual's own certificate on first start (kept in the data folder), "files" uses
   * one you have, null serves plain HTTP (behind a reverse proxy, or for this computer only).
   */
  tls: { mode: 'self-signed'; names: string[] } | { mode: 'files'; certFile: string; keyFile: string } | null;
  consoleDir: string | null;
  /** One-time token for creating the first administrator (printed at startup when not set). */
  setupToken: string | null;
  bootstrapAdmin: { username: string; password: string; name: string } | null;
  sessionHours: number;
  maxUploadBytes: number;
  /** Where the hardware view reads sysfs and procfs (a test folder in tests). */
  sysRoot: string;
  logLevel: 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace' | 'silent';
  trustProxy: boolean;
  /**
   * The FBRX core on this server (FBRX Server's "ai" role: the agent, FBRX Mesh and Mesh Assist), reached on its Local
   * API with the console token it writes at every start. Not installed when the token file is missing.
   */
  core: { url: string; tokenFile: string };
  /**
   * FBRX Time (the time role): the repository folder for images, the backup folder computers send theirs to (an SMB
   * share the installer sets up, its sign-in in shareFile), and "simulated" to pretend (development, demos, tests).
   */
  time: { dir: string; shareFile: string; mode: 'libvirt' | 'simulated' };
  /**
   * The file server (the files role): the share folders (root), the shares file Samba includes (smbConf), and
   * "simulated" to pretend (development, demos, tests). Linux on FBRX Server, simulated elsewhere unless FBRX_V_FILES.
   */
  files: { root: string; smbConf: string; mode: 'linux' | 'simulated' };
  /**
   * AI Nodes (2.8.0). On a server: the socket its core passes node agents' chats to (only the core's account, by its
   * group, may open it). On a node (the FBRX Server Node): what its server told it at its first start (node.json).
   */
  nodes: {
    relaySocket: string | null;
    relayGroup: string | null;
    self: NodeSelf | null;
    /** On a node: where its agent's app is unpacked, and where its commands go (on the core's PATH). */
    apps: { dir: string; binDir: string };
  };
  /**
   * Changing this server's roles from the console: fbrx-server (roles set …) runs the copy of the installer the server
   * keeps (bundleDir), in a job of its own (systemd-run) so it carries on while this console restarts. It writes how it
   * went to stateDir/roles.env and logFile.
   */
  server: { command: string; bundleDir: string; stateDir: string; logFile: string; spawn: 'systemd-run' | 'direct' };
  /**
   * FBRX Command on this server (the command role): the settings the installer wrote for it (its address) and its
   * root-only secrets (the setup token), the certificate it made for itself, and its local-only address, where this
   * console checks on it.
   */
  command: { envFile: string; secretsFile: string; certFile: string; localUrl: string };
  /**
   * The server's shell in the console (Server → Terminal), for administrators: on with FBRX Server, off elsewhere
   * unless FBRX_V_TERMINAL=on. Sessions are recorded to recordDir (FBRX_V_TERMINAL_RECORD=off not to), kept keepDays.
   */
  terminal: TerminalConfig;
  /**
   * High availability: the heartbeat's UDP port and the address it listens on, how often it goes out, and how long the
   * primary is back as the standby before the work goes back to it by itself (when the pair hands back by itself).
   */
  /**
   * address: whether the pair's address goes on this system's ports ("linux", on FBRX Server) or is pretended
   * ("simulated": development, demos, tests). FBRX_V_HA_ADDRESS sets it.
   */
  ha: { heartbeatPort: number; bind: string; heartbeatMs: number; handBackAfterMs: number; hearMs: number; address: 'linux' | 'simulated' };
}

function hasVirsh(): boolean {
  try {
    execFileSync('sh', ['-c', 'command -v virsh'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function findConsoleDir(env: NodeJS.ProcessEnv): string | null {
  if (env.FBRX_V_CONSOLE_DIR) return resolve(env.FBRX_V_CONSOLE_DIR);
  for (const c of [resolve(process.cwd(), 'virtual-console'), resolve(process.cwd(), '../virtual-console/dist'), resolve(process.cwd(), 'apps/virtual-console/dist')]) {
    if (existsSync(resolve(c, 'index.html'))) return c;
  }
  return null;
}

/** What an AI Node's server told it at its first start (/etc/fbrx-server-node/node.json). */
export interface NodeSelf {
  agent: string;
  /** What the server calls this node with. */
  token: string;
  /** What this node calls its server with. */
  serverToken: string;
  server: string;
  preset: 'locked' | 'supervised' | 'trusted';
  /** The server's gateway for this node: its AI provider (/p/<agent>) and its app (/a/<agent>). */
  providers?: string;
  proxy?: string;
}

/** node.json, checked (null when it is not there or not what a server writes). */
export function readNodeSelf(file: string | undefined): NodeSelf | null {
  if (!file) return null;
  try {
    const s = JSON.parse(readFileSync(file, 'utf8')) as Partial<NodeSelf>;
    const ok =
      typeof s.agent === 'string' &&
      /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/.test(s.agent) &&
      typeof s.token === 'string' &&
      /^fbrx_node_[A-Za-z0-9_-]{20,}$/.test(s.token) &&
      typeof s.serverToken === 'string' &&
      /^fbrx_nodesrv_[A-Za-z0-9_-]{20,}$/.test(s.serverToken) &&
      typeof s.server === 'string' &&
      /^https?:\/\//.test(s.server) &&
      (s.preset === 'locked' || s.preset === 'supervised' || s.preset === 'trusted') &&
      (s.providers === undefined || (typeof s.providers === 'string' && /^https?:\/\/[^/]+$/.test(s.providers))) &&
      (s.proxy === undefined || (typeof s.proxy === 'string' && /^https?:\/\/[^/]+$/.test(s.proxy)));
    return ok ? (s as NodeSelf) : null;
  } catch {
    return null;
  }
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env, overrides: Partial<VirtualConfig> = {}): VirtualConfig {
  const dataDir = resolve(env.FBRX_V_DATA_DIR ?? '.fbrx-virtual-data');
  const roles = [...new Set((env.FBRX_V_ROLES ?? 'virtual').split(',').map((r) => r.trim()).filter((r) => /^[a-z][a-z0-9-]{0,31}$/.test(r)))];
  const driver = !roles.includes('virtual') ? 'none' : env.FBRX_V_DRIVER === 'simulated' || env.FBRX_V_DRIVER === 'libvirt' ? env.FBRX_V_DRIVER : hasVirsh() ? 'libvirt' : 'simulated';
  const tlsMode = env.FBRX_V_TLS ?? 'self-signed';
  return {
    host: env.FBRX_V_HOST ?? '0.0.0.0',
    port: Number(env.FBRX_V_PORT ?? VIRTUAL_DEFAULT_PORT),
    dataDir,
    driver,
    roles,
    gate: {
      mode: env.FBRX_V_GATE === 'linux' || env.FBRX_V_GATE === 'simulated' ? env.FBRX_V_GATE : env.FBRX_V_DRIVER === 'simulated' ? 'simulated' : 'linux',
      wan: env.FBRX_V_GATE_WAN ?? 'eth0',
      lan: env.FBRX_V_GATE_LAN ?? 'eth1',
      first: env.FBRX_V_GATE_FIRST === 'commit' ? 'commit' : 'wait',
      manageFromWan: env.FBRX_V_GATE_MANAGE_WAN && isCidr(env.FBRX_V_GATE_MANAGE_WAN) && parseCidr(env.FBRX_V_GATE_MANAGE_WAN)?.family === 4 ? networkOf(env.FBRX_V_GATE_MANAGE_WAN) : null,
      lanAddress: cidr4(env.FBRX_V_GATE_LAN_ADDRESS),
      wanStatic: cidr4(env.FBRX_V_GATE_WAN_ADDRESS) && isIPv4(env.FBRX_V_GATE_WAN_GATEWAY ?? '') ? { address: env.FBRX_V_GATE_WAN_ADDRESS!, gateway: env.FBRX_V_GATE_WAN_GATEWAY! } : null,
    },
    libvirtUri: env.FBRX_V_LIBVIRT_URI ?? 'qemu:///system',
    imagesDir: resolve(env.FBRX_V_IMAGES_DIR ?? resolve(dataDir, 'images')),
    isosDir: resolve(env.FBRX_V_ISOS_DIR ?? resolve(dataDir, 'isos')),
    tls:
      env.FBRX_V_TLS_CERT && env.FBRX_V_TLS_KEY
        ? { mode: 'files', certFile: resolve(env.FBRX_V_TLS_CERT), keyFile: resolve(env.FBRX_V_TLS_KEY) }
        : tlsMode === 'off'
          ? null
          : { mode: 'self-signed', names: (env.FBRX_V_TLS_NAMES ?? '').split(',').map((n) => n.trim()).filter(Boolean) },
    consoleDir: findConsoleDir(env),
    setupToken: env.FBRX_V_SETUP_TOKEN ?? null,
    bootstrapAdmin: env.FBRX_V_ADMIN_USER && env.FBRX_V_ADMIN_PASSWORD ? { username: env.FBRX_V_ADMIN_USER, password: env.FBRX_V_ADMIN_PASSWORD, name: env.FBRX_V_ADMIN_NAME ?? 'Administrator' } : null,
    sessionHours: Number(env.FBRX_V_SESSION_HOURS ?? 12),
    maxUploadBytes: Number(env.FBRX_V_MAX_UPLOAD_GB ?? 32) * 1024 ** 3,
    sysRoot: env.FBRX_V_SYS_ROOT ?? '/',
    logLevel: (env.FBRX_V_LOG_LEVEL as VirtualConfig['logLevel']) ?? 'info',
    trustProxy: env.FBRX_V_TRUST_PROXY === '1',
    core: { url: (env.FBRX_V_CORE_URL ?? `http://127.0.0.1:${DEFAULT_LOCAL_API_PORT}`).replace(/\/+$/, ''), tokenFile: resolve(env.FBRX_V_CORE_TOKEN_FILE ?? '/var/lib/fbrx-core/console.token') },
    time: {
      dir: resolve(env.FBRX_V_TIME_DIR ?? (driver === 'libvirt' ? '/var/lib/fbrx-time' : resolve(dataDir, 'time'))),
      shareFile: resolve(env.FBRX_V_TIME_SHARE_FILE ?? '/etc/fbrx-time/share.env'),
      mode: env.FBRX_V_TIME === 'simulated' || env.FBRX_V_TIME === 'libvirt' ? env.FBRX_V_TIME : driver === 'libvirt' ? 'libvirt' : 'simulated',
    },
    files: (() => {
      const mode = env.FBRX_V_FILES === 'linux' || env.FBRX_V_FILES === 'simulated' ? env.FBRX_V_FILES : process.platform === 'linux' && existsSync(resolve(env.FBRX_V_SYS_ROOT ?? '/', 'etc/fbrx-server-release')) ? 'linux' : 'simulated';
      return { mode, root: resolve(env.FBRX_V_FILES_DIR ?? (mode === 'linux' ? '/srv/fbrx-files' : resolve(dataDir, 'files'))), smbConf: resolve(env.FBRX_V_FILES_SMB_CONF ?? '/etc/samba/fbrx-files.conf') };
    })(),
    server: {
      command: resolve(env.FBRX_V_SERVER_CMD ?? '/usr/local/sbin/fbrx-server'),
      bundleDir: resolve(env.FBRX_V_BUNDLE_DIR ?? '/opt/fbrx-server/bundle'),
      stateDir: resolve(env.FBRX_V_SERVER_STATE_DIR ?? '/var/lib/fbrx-server-update'),
      logFile: resolve(env.FBRX_V_ROLES_LOG ?? '/var/log/fbrx-server-roles.log'),
      spawn: env.FBRX_V_SPAWN === 'direct' ? 'direct' : 'systemd-run',
    },
    command: {
      envFile: resolve(env.FBRX_V_COMMAND_ENV ?? '/etc/fbrx-command/fbrx-command.env'),
      secretsFile: resolve(env.FBRX_V_COMMAND_SECRETS ?? '/etc/fbrx-command/secrets.env'),
      certFile: resolve(env.FBRX_V_COMMAND_CERT ?? '/var/lib/fbrx-command/tls/command.crt'),
      localUrl: (env.FBRX_V_COMMAND_URL ?? 'http://127.0.0.1:8788').replace(/\/+$/, ''),
    },
    terminal: {
      enabled: process.platform === 'linux' && (env.FBRX_V_TERMINAL === 'on' || (env.FBRX_V_TERMINAL !== 'off' && existsSync(resolve(env.FBRX_V_SYS_ROOT ?? '/', 'etc/fbrx-server-release')))),
      // Under systemd (FBRX Server) the shell gets a service of its own, outside this console's sandbox.
      spawn: env.FBRX_V_SPAWN !== 'direct' && env.INVOCATION_ID ? 'systemd-run' : 'direct',
      shell: env.FBRX_V_TERMINAL_SHELL ?? '/bin/bash',
      recordDir: env.FBRX_V_TERMINAL_RECORD === 'off' ? null : resolve(dataDir, 'terminal'),
      keepDays: Math.max(1, Number(env.FBRX_V_TERMINAL_KEEP_DAYS ?? 30) || 30),
    },
    nodes: {
      relaySocket: env.FBRX_V_NODE_RELAY_SOCKET ?? (driver === 'libvirt' ? '/run/fbrx-virtual/node-relay.sock' : null),
      relayGroup: env.FBRX_V_NODE_RELAY_GROUP ?? (driver === 'libvirt' ? 'fbrx-core' : null),
      self: readNodeSelf(env.FBRX_V_NODE_SETTINGS),
      apps: { dir: resolve(env.FBRX_V_NODE_APPS_DIR ?? '/opt/fbrx-apps'), binDir: resolve(env.FBRX_V_NODE_APPS_BIN ?? '/usr/local/bin') },
    },
    ha: {
      heartbeatPort: Number(env.FBRX_V_HA_PORT ?? HA_HEARTBEAT_PORT),
      bind: env.FBRX_V_HA_BIND ?? '0.0.0.0',
      heartbeatMs: Math.min(1000, Math.max(20, Number(env.FBRX_V_HA_BEAT_MS ?? HA_HEARTBEAT_MS) || HA_HEARTBEAT_MS)),
      handBackAfterMs: Math.max(1000, Number(env.FBRX_V_HA_HANDBACK_MS ?? 60_000) || 60_000),
      hearMs: Math.min(30_000, Math.max(600, Number(env.FBRX_V_HA_HEAR_MS ?? 30_000) || 30_000)),
      address: env.FBRX_V_HA_ADDRESS === 'linux' || env.FBRX_V_HA_ADDRESS === 'simulated' ? env.FBRX_V_HA_ADDRESS : process.platform === 'linux' && existsSync(resolve(env.FBRX_V_SYS_ROOT ?? '/', 'etc/fbrx-server-release')) ? 'linux' : 'simulated',
    },
    ...overrides,
  };
}
