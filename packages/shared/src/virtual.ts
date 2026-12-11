import { z } from 'zod';
import { CLI_AGENTS, CLI_AGENT_NAMES, type CliAgent } from './cli-agents';

/**
 * FBRX Virtual: the hypervisor that FBRX Server runs (FBRX OS for servers). These are the shapes its API returns to
 * the FBRX Virtual console (and, later, to FBRX Command).
 */

export const VIRTUAL_PRODUCT = 'FBRX Virtual';
export const VIRTUAL_DEFAULT_PORT = 9443;

export type VirtualRole = 'admin' | 'operator' | 'viewer';
export const VIRTUAL_ROLES: readonly VirtualRole[] = ['admin', 'operator', 'viewer'];

export interface VirtualUser {
  id: string;
  username: string;
  name: string;
  role: VirtualRole;
  createdAt: string;
  lastLoginAt: string | null;
}

export interface HypervisorInfo {
  /** "libvirt" on a real server; "simulated" for development and demos (no virtual machines really run). */
  driver: 'libvirt' | 'simulated' | 'none';
  version: string | null;
  /** Hardware acceleration: without it virtual machines run in slow software emulation. */
  kvm: boolean;
  /** UEFI firmware for virtual machines is installed. */
  uefi: boolean;
  /** A software TPM (for Windows 11) is installed. */
  tpm: boolean;
}

export interface HostInfo {
  hostname: string;
  product: string;
  version: string;
  os: string;
  kernel: string;
  vendor: string | null;
  model: string | null;
  serial: string | null;
  bios: { vendor: string | null; version: string | null; date: string | null };
  cpu: { model: string; sockets: number; cores: number; threads: number; mhz: number | null };
  memory: { totalMb: number; usedMb: number };
  load: number[];
  cpuPct: number;
  uptimeSeconds: number;
  hypervisor: HypervisorInfo;
  /** Intel VT-d / AMD-Vi is on (needed to give a PCI device to a virtual machine). */
  iommu: boolean;
  warnings: string[];
}

export type VmState = 'running' | 'paused' | 'stopped' | 'shutting-down' | 'crashed' | 'suspended' | 'unknown';
export type VmOs = 'linux' | 'windows' | 'other';
export type VmFirmware = 'bios' | 'uefi';
export type VmPowerAction = 'start' | 'shutdown' | 'reboot' | 'stop' | 'pause' | 'resume';

export interface VmDisk {
  target: string;
  device: 'disk' | 'cdrom';
  path: string | null;
  bus: string;
  sizeGb: number | null;
  allocatedGb: number | null;
}

export interface VmNic {
  mac: string;
  kind: 'network' | 'bridge';
  source: string;
  model: string;
  ip: string | null;
}

export interface VmSummary {
  id: string;
  name: string;
  state: VmState;
  os: VmOs;
  cpus: number;
  memoryMb: number;
  diskGb: number;
  autostart: boolean;
  description: string;
  /** Live figures while it runs. */
  cpuPct: number | null;
  memoryUsedMb: number | null;
  ip: string | null;
  uptimeSeconds: number | null;
  /** Host CPUs it is pinned to (null: any). */
  cpuset: string | null;
  /** The networks and switches its network cards are plugged into (libvirt network names, or bridges). */
  networks: string[];
  /** The agent whose AI Node this is (2.8.0); absent for an ordinary virtual machine. */
  aiNode?: string | null;
}

export interface VmDetail extends VmSummary {
  firmware: VmFirmware;
  secureBoot: boolean;
  tpm: boolean;
  machine: string;
  disks: VmDisk[];
  nics: VmNic[];
  /** The ISO in the virtual CD drive, if any. */
  iso: string | null;
  hostdevs: Array<{ address: string; name: string }>;
  console: boolean;
  /** Processor, memory or device changes are saved and wait for the next start. */
  restartNeeded: boolean;
  createdAt: string | null;
  /** In a pair: its place when the server that takes over starts the machines (1 first; null: after those with one). */
  startOrder?: number | null;
  /** And how long to wait after starting it before the next. */
  startDelaySec?: number;
}

export interface VmCreateSpec {
  name: string;
  os: VmOs;
  cpus: number;
  memoryMb: number;
  diskGb: number;
  /**
   * How the disk takes its space. Thin provisioned (dynamically expanding, the default): the disk file grows as the VM
   * writes, up to its size. Thick provisioned (fixed size): all of it is allocated when the VM is created.
   */
  provisioning?: 'thin' | 'thick';
  pool?: string;
  /** An ISO from the ISO library, put in the virtual CD drive. */
  iso?: string | null;
  network: { kind: 'network' | 'bridge'; source: string };
  firmware: VmFirmware;
  secureBoot?: boolean;
  tpm?: boolean;
  autostart?: boolean;
  description?: string;
  startNow?: boolean;
  /**
   * An AI Node (2.8.0, set by FBRX Virtual itself, never by a request): its disk is a new layer over this base image
   * (copy-on-write), not an empty disk; the address its first-start setup reads (cloud-init's NoCloud seed) is its
   * serial number; and the agent it is for is noted on the machine.
   */
  baseImage?: string;
  smbiosSerial?: string;
  aiNode?: string;
  /**
   * A second disk for the agent's data (AI Nodes, 2.8.0): its memory, its workspace and its apps' settings. Updates and
   * Rebuild keep it, and a node backup takes it. One already there for this machine (after a Rebuild) is used again.
   */
  dataDiskGb?: number;
}

export interface VmChanges {
  cpus?: number;
  memoryMb?: number;
  autostart?: boolean;
  description?: string;
  /** Put an ISO in the CD drive (null: eject). */
  iso?: string | null;
  /** Grow the first disk to this size (never shrinks). */
  diskGb?: number;
  /** Grow an AI Node's data disk to this size (never shrinks). */
  dataDiskGb?: number;
  /** Run on these host CPUs ("0-3", "4-7", null for any): keeps it next to the hardware it uses. */
  cpuset?: string | null;
  /** Plug its network card into another network or switch (it keeps its MAC address, so reservations follow it). */
  network?: { kind: 'network' | 'bridge'; source: string };
  /** In a pair: its place in the start order on a takeover (null: none), and the wait after it. */
  startOrder?: number | null;
  startDelaySec?: number;
}

export interface VmSnapshot {
  name: string;
  description: string;
  createdAt: string;
  state: VmState;
  current: boolean;
}

export interface StoragePool {
  name: string;
  path: string | null;
  type: string;
  active: boolean;
  capacityGb: number;
  allocationGb: number;
  availableGb: number;
  /** "images" for virtual disks, "isos" for the ISO library. */
  role: 'images' | 'isos' | 'other';
}

export interface StorageVolume {
  name: string;
  path: string;
  format: string;
  capacityGb: number;
  allocationGb: number;
  /** The virtual machines that use it. */
  usedBy: string[];
}

export interface IsoImage {
  name: string;
  path: string;
  sizeBytes: number;
  modifiedAt: string;
}

export interface IsoDownload {
  id: string;
  name: string;
  url: string;
  received: number;
  total: number | null;
  state: 'running' | 'done' | 'failed' | 'cancelled';
  error: string | null;
}

export interface VirtualNetwork {
  name: string;
  /** "nat": a private network with internet through the server; "isolated": machines only; "bridge": straight onto the LAN. */
  kind: 'nat' | 'isolated' | 'bridge' | 'other';
  active: boolean;
  autostart: boolean;
  bridge: string | null;
  subnet: string | null;
  /** For a host bridge: the physical ports in it. */
  ports: string[];
  managed: boolean;
  /** A switch of FBRX Gate on this server: machines on it are on that gate network (addresses, rules) like its devices. */
  gate?: { network: string; purpose: string; address: string; access: 'full' | 'internet' | 'isolated'; port: string } | null;
}

/** Making a bridge on one of the server's ports, so virtual machines sit straight on that network. */
export interface HostBridgeStatus {
  /** A bridge can be made from the console here, or why not (in words). */
  canMake: boolean;
  why: string | null;
  ports: Array<{
    name: string;
    mac: string | null;
    addresses: string[];
    up: boolean;
    /** How the port gets its address now (none: not in the network settings, a spare card). */
    mode: 'dhcp' | 'static' | 'manual' | 'none' | 'other';
    usable: boolean;
    /** Why it cannot be bridged, in words. */
    note: string | null;
  }>;
  /** The hypervisor this server runs on, when it is itself a virtual machine (the bridge then needs allowing there). */
  outer: 'vmware' | 'hyper-v' | 'virtualbox' | 'kvm' | 'other' | null;
  /** A bridge saved and waiting for the server to restart. */
  pending: { port: string; at: string } | null;
  canRestart: boolean;
}

// ------------------------------------------------------------------------------------- hardware view

export interface HwCpuNode {
  node: number;
  cpus: string;
  cpuCount: number;
  memoryMb: number | null;
  model: string | null;
  socket: number | null;
}

export type HwDeviceKind = 'network' | 'storage' | 'display' | 'usb' | 'bridge' | 'other';

export interface HwDevice {
  address: string;
  /** Parent PCI bridge (null: straight off the processor or chipset root). */
  parent: string | null;
  kind: HwDeviceKind;
  name: string;
  vendor: string | null;
  driver: string | null;
  numaNode: number | null;
  link: { speed: string | null; width: number | null; maxSpeed: string | null; maxWidth: number | null } | null;
  iommuGroup: number | null;
  /** What sits on it: network ports, disks. */
  interfaces: string[];
  /** Interrupt lines and which CPUs handle them. */
  irqs: Array<{ irq: number; name: string; cpus: string; effective: string | null }>;
  /** Given to a virtual machine. */
  passthroughVm: string | null;
}

export interface HwTopology {
  /** "system": read from this server; "sample": a made-up server (this computer has no Linux hardware view). */
  source: 'system' | 'sample';
  nodes: HwCpuNode[];
  devices: HwDevice[];
  /** IRQ balancing is running (it may move interrupts back). */
  irqbalance: boolean;
  /** Interrupt placements FBRX Virtual keeps (re-applied at start-up), by PCI address. */
  pinned: Record<string, string>;
  totalCpus: number;
  collectedAt: string;
}

/** Live throughput per network port and disk, and where it flows. */
export interface HwFlows {
  at: string;
  intervalMs: number;
  items: Array<{ id: string; kind: 'network' | 'disk'; device: string | null; rxBps: number; txBps: number }>;
}

// ------------------------------------------------------------------- server management (Redfish)

export interface BmcConfig {
  host: string;
  username: string;
  fingerprint: string | null;
  /** The controller's name ("iDRAC 8", "iLO 5", "Redfish"). */
  kind: string | null;
  connectedAt: string | null;
  lastError: string | null;
}

export interface BmcProbe {
  host: string;
  fingerprint: string;
  subject: string;
  issuer: string;
  trusted: boolean;
}

export interface BmcSystem {
  manufacturer: string | null;
  model: string | null;
  serial: string | null;
  serviceTag: string | null;
  biosVersion: string | null;
  powerState: string | null;
  health: string | null;
  hostName: string | null;
  processors: string | null;
  memoryGb: number | null;
  controller: { name: string; firmware: string | null } | null;
  resetTypes: string[];
}

export interface BmcSensor {
  kind: 'temperature' | 'fan' | 'power' | 'voltage';
  name: string;
  reading: number | null;
  unit: string;
  health: string | null;
  upperCritical: number | null;
}

export interface BiosAttribute {
  name: string;
  displayName: string;
  value: string | number | boolean | null;
  pending: string | number | boolean | null;
  type: 'enum' | 'string' | 'integer' | 'boolean' | 'password' | 'unknown';
  options: Array<{ value: string; label: string }>;
  readOnly: boolean;
  group: string;
  help: string | null;
  min: number | null;
  max: number | null;
}

export interface BiosSettings {
  attributes: BiosAttribute[];
  /** Changes waiting for the next restart. */
  pendingCount: number;
  jobs: Array<{ id: string; name: string; state: string; percent: number | null; message: string | null }>;
}

export interface BmcLogEntry {
  id: string;
  at: string | null;
  severity: string | null;
  message: string;
}

export interface VirtualAuditEntry {
  id: string;
  at: string;
  actor: string;
  action: string;
  target: string | null;
  outcome: 'success' | 'failure';
  details: string | null;
}

// ------------------------------------------------------------------------------------------ server roles

/** A role FBRX Server can have (install.sh --roles, fbrx-server roles, or Roles in the console). */
export interface ServerRoleInfo {
  id: string;
  name: string;
  what: string;
  /** Roles it works through. */
  needs?: string[];
  /** It takes two network ports (internet, your network). */
  ports?: boolean;
}

/** The directory is always on (everyone's one account): older servers list it as a role, which changes nothing. */
export const LEGACY_DIRECTORY_ROLE = 'directory';

export const SERVER_ROLE_CATALOG: ServerRoleInfo[] = [
  { id: 'virtual', name: 'FBRX Virtual', what: 'Virtual machines on this server (KVM), with their networks, storage and ISOs.' },
  { id: 'ai', name: 'AI', what: 'An AI agent on FBRX Mesh, and bigger AI models that every computer on the mesh can use.' },
  { id: 'gate', name: 'FBRX Gate', what: 'The router and firewall for your network, on two of this server’s network ports.', ports: true },
  { id: 'minidome', name: 'FBRX MiniDome', what: 'Watches the network through FBRX Gate for threats and tells the computer they are about.', needs: ['gate'] },
  { id: 'time', name: 'FBRX Time', what: 'Image backups of virtual machines and computers, each checked by starting it as a throwaway machine.', needs: ['virtual'] },
  { id: 'files', name: 'File server', what: 'Shared folders for your network, from this server or one of its virtual machines, with priority for their traffic and backups to a NAS.' },
  { id: 'command', name: 'FBRX Command', what: 'Your organization’s FBRX Command on this server: its computers, their settings and policy, licenses and updates, with its own console.' },
];

/** FBRX Command on this server (the command role), as the server console shows it. */
export interface ServerCommandStatus {
  /** The command role is on. */
  enabled: boolean;
  /** Its service answers. */
  running: boolean;
  version: string | null;
  /** Nobody has set it up yet: its first sign-in asks for the setup token. Null while it does not answer. */
  needsSetup: boolean | null;
  /** Where people and computers reach it (https://<this server>:8787). */
  url: string | null;
  /** Its certificate's SHA-256 fingerprint, which a computer compares once when it joins. */
  fingerprint: string | null;
  /** The one-time setup token, shown to administrators until FBRX Command is set up. */
  setupToken: string | null;
  /** Why it does not answer, in words. */
  error: string | null;
  /** On a gate: the gate's firewall lets your networks reach it (null without the gate role). */
  gateOpen: boolean | null;
  /** This server's FBRX core (the ai role) in an FBRX Command: null when it has not joined one (or has no ai role). */
  joined: { server: string; organization: string | null; state: string } | null;
  /** This server has the ai role, which is what joins an FBRX Command. */
  canJoin: boolean;
}

/** A change of roles: running, or how the last one ended (fbrx-server roles writes it). */
export interface RoleChange {
  state: 'running' | 'done' | 'failed';
  roles: string;
  startedAt: string | null;
  finishedAt: string | null;
  /** The end of the installer's output. */
  log: string;
}

export interface ServerRolesStatus {
  roles: string[];
  catalog: ServerRoleInfo[];
  /** Roles can be changed from here (the server keeps a copy of its installer). */
  canChange: boolean;
  /** Why not, in words. */
  why: string | null;
  change: RoleChange | null;
  /** Network ports, for the gate role. */
  ports: string[];
  gate: { wan: string; lan: string };
}

/** What is wrong with a set of roles, in words (null: fine). */
export function rolesProblem(roles: string[]): string | null {
  if (!roles.length) return 'Pick at least one role';
  for (const r of roles) {
    // The directory was a role before it was always on: a server that still lists it is fine.
    if (r === LEGACY_DIRECTORY_ROLE) continue;
    const info = SERVER_ROLE_CATALOG.find((x) => x.id === r);
    if (!info) return `There is no ${r} role`;
    const missing = (info.needs ?? []).filter((n) => !roles.includes(n));
    if (missing.length) return `${info.name} works through ${missing.map((m) => SERVER_ROLE_CATALOG.find((x) => x.id === m)?.name ?? m).join(' and ')}: add it too`;
  }
  return null;
}

/**
 * An agent on FBRX Server: whom it answers, and from where (AI → Agents, 2.8.0; Hermes Agent's own setting in 2.7,
 * which became its agent's). For the administrators unless more people are chosen.
 */
export const AgentAccessSchema = z.object({
  /** admins: the console's administrators; chosen: the people and groups below; everyone: whoever may chat here. */
  who: z.enum(['admins', 'chosen', 'everyone']),
  people: z.array(z.string().min(1).max(64)).max(500),
  groups: z.array(z.string().min(1).max(64)).max(200),
  /**
   * The chats it may answer: in the console, on phones and tablets (Fabrix on your network), and on their computers
   * (FBRX Endpoint's chats on this server: the person signed in on a computer in this server's directory; with
   * everyone, every computer that may chat here).
   */
  console: z.boolean(),
  phones: z.boolean(),
  computers: z.boolean().default(false),
});
export type AgentAccess = z.infer<typeof AgentAccessSchema>;
export const AGENT_ACCESS_DEFAULT: AgentAccess = { who: 'admins', people: [], groups: [], console: true, phones: false, computers: false };

/** Hermes Agent on this server, for the agent editor (AI → Agents): whether its account has it, how to install it. */
export interface HermesServerView {
  /** Found (and its version), or why not; null while the AI role does not answer. */
  status: { found: boolean; path: string | null; version: string | null; error: string | null } | null;
  /** In the server's terminal: a shell as Hermes Agent's own account, to install it in and set it up. */
  install: string;
}

/** FBRX Endpoint: who answers this computer's chats on an FBRX Server, in order. */
export interface ChatServerAgents {
  /** The server's agent's name. */
  name: string;
  /** Why it cannot take a chat now, or null. */
  unavailable: string | null;
  /** Hermes Agent there, and the server's own agent; null from a server that does not say (before 2.7.0). */
  answers: Array<'hermes' | 'fbrx'> | null;
  /** Hermes Agent is among the server's agents (for someone, if not for the person here). */
  hermesThere: boolean;
  /** The agent on the server's Agents tab that answers the person here (2.8.0); null: none given, or an old server. */
  agent?: { id: string; name: string; purpose: string } | null;
}

/**
 * The agents on FBRX Server's Agents tab (2.8.0): named agents, each run by Fabrix's own agent on one of the server's
 * AI providers, or by Hermes Agent; each given to people and groups of the directory, for the console, phones and
 * tablets, and computers. Hermes Agent's settings of 2.7 became one of them.
 */
export const SERVER_AGENT_ID = /^[a-z0-9][a-z0-9-]{0,31}$/;
/** The server's own agent: always on the list, first until moved (it may be narrowed, never removed). */
export const FABRIX_AGENT_ID = 'fabrix';
const HermesProfile = z.string().regex(/^[A-Za-z0-9._-]{0,64}$/, 'A profile name is letters, digits, dots, dashes and underscores');

/** What an agent's tools may do: none (answers only), read (looks things up), all (what the server's policy allows). */
export const AGENT_TOOL_LEVELS = ['none', 'read', 'all'] as const;
export type AgentToolLevel = (typeof AGENT_TOOL_LEVELS)[number];

export const ServerAgentRunsSchema = z.discriminatedUnion('kind', [
  /** Fabrix's own agent on this provider and model (null and empty: the server's own choice, AI → Models). */
  z.object({ kind: z.literal('fabrix'), providerId: z.string().min(1).max(64).nullable(), model: z.string().max(200) }),
  /** Hermes Agent, in its own account and under its own settings; Fabrix's own agent answers when it cannot. */
  z.object({ kind: z.literal('hermes'), profile: HermesProfile, model: z.string().max(200) }),
  /**
   * Claude Code, in an AI Node of its own (2.8.0), signed in through this server with the key of one of its AI
   * providers (null or absent: the first that fits, see appProviderFits).
   */
  z.object({ kind: z.literal('claude-code'), model: z.string().max(200), providerId: z.string().min(1).max(64).nullish() }),
  /** Codex, in an AI Node of its own. */
  z.object({ kind: z.literal('codex'), model: z.string().max(200), providerId: z.string().min(1).max(64).nullish() }),
  /** Gemini CLI, in an AI Node of its own. */
  z.object({ kind: z.literal('gemini'), model: z.string().max(200), providerId: z.string().min(1).max(64).nullish() }),
]);
export type ServerAgentRuns = z.infer<typeof ServerAgentRunsSchema>;

/**
 * The command-line AI apps an agent can run in an AI Node (2.8.0), beside Fabrix's own agent and Hermes Agent: each
 * under its own settings, signed in with a key kept on the server. More join one at a time, each with its tests.
 */
export const NODE_AI_APPS = CLI_AGENTS;
export type NodeAiApp = CliAgent;
export const NODE_AI_APP_NAMES = CLI_AGENT_NAMES;

/**
 * Where each app in a node comes from: its maker's own npm package (2.8.0). The server fetches it under its maker's
 * terms and its nodes install it from there; it is never part of the FBRX Server Node image.
 */
export const NODE_APP_PACKAGES: Record<NodeAiApp, string> = { 'claude-code': '@anthropic-ai/claude-code', codex: '@openai/codex', gemini: '@google/gemini-cli' };

/** An app as the server keeps it for its nodes. */
export interface NodeAppView {
  app: NodeAiApp;
  /** missing: not fetched yet; getting: being fetched the first time; ready; failed (message says why). */
  state: 'missing' | 'getting' | 'ready' | 'failed';
  version: string | null;
  message: string | null;
  /** A newer version is being fetched (the one kept stays in use meanwhile). */
  updating: boolean;
}

/**
 * Whether one of the server's AI providers can sign an app in, in its node: Claude Code speaks Anthropic's API, Gemini
 * CLI Google's (a provider at generativelanguage.googleapis.com), Codex OpenAI's (OpenAI, or a service that speaks it).
 */
export function appProviderFits(app: NodeAiApp, p: { type: string; baseUrl?: string }): boolean {
  let google = false;
  try {
    google = /(^|\.)googleapis\.com$/.test(new URL(p.baseUrl ?? '').hostname);
  } catch {
    // No address of its own: not Google's.
  }
  if (app === 'claude-code') return p.type === 'anthropic';
  if (app === 'gemini') return p.type === 'openai-compatible' && google;
  return (p.type === 'openai' || p.type === 'openai-compatible') && !google;
}

/**
 * An agent's governance in its AI Node (2.8.0): Locked (schools, regulated work), Supervised (the default) or Trusted
 * (IT teams and labs). Each sets who approves a start, what its agent may do, who answers its questions, its internet,
 * its keys and how its node is kept; what never changes (no way into the office network or the host, the cap, the
 * audit log) is the same in all three. The rules and their words are here alone, so what the console says is what the
 * server does.
 */
export const NODE_PRESETS = ['locked', 'supervised', 'trusted'] as const;
export type NodePreset = (typeof NODE_PRESETS)[number];
export interface NodePresetRules {
  /** A node starting: an administrator approves each start, or none inside the cap, with an alert or in the summary. */
  start: 'approve' | 'alert' | 'summary';
  /** What its agent may do with tools. */
  tools: AgentToolLevel;
  /** Who answers what its agent asks (an approval): administrators, the person who asked if allowed, or operators. */
  questions: 'admins' | 'asker' | 'operators';
  /** None (models only through the server), its AI provider only (through the server), or any site. */
  internet: 'none' | 'provider' | 'any';
  /** An app that cannot reach its provider through the server may have its key sealed into the node. */
  sealedKeys: boolean;
  /** A worker's files are wiped after each task (or kept until the node stops). */
  wipeAfterTask: boolean;
  /** A node left idle stops after this long. */
  idleStopMinutes: number;
}
export const NODE_PRESET_RULES: Record<NodePreset, NodePresetRules> = {
  locked: { start: 'approve', tools: 'none', questions: 'admins', internet: 'none', sealedKeys: false, wipeAfterTask: true, idleStopMinutes: 10 },
  supervised: { start: 'alert', tools: 'read', questions: 'asker', internet: 'provider', sealedKeys: true, wipeAfterTask: true, idleStopMinutes: 30 },
  trusted: { start: 'summary', tools: 'all', questions: 'operators', internet: 'any', sealedKeys: true, wipeAfterTask: false, idleStopMinutes: 120 },
};
/** Each preset in a few words, for the console's choice. */
export const NODE_PRESET_WORDS: Record<NodePreset, { title: string; description: string }> = {
  locked: { title: 'Locked', description: 'Answers only, no internet; an administrator approves each start. For schools and regulated work.' },
  supervised: { title: 'Supervised', description: 'Looks things up, and a change asks first; reaches its AI provider only. For most offices.' },
  trusted: { title: 'Trusted', description: 'What its policy allows; any site, with what leaves asking first. For IT teams and labs.' },
};
/** What a preset sets, line by line (the console shows it under the choice). */
export function nodePresetLines(p: NodePreset): string[] {
  const r = NODE_PRESET_RULES[p];
  return [
    r.start === 'approve' ? 'An administrator approves each start' : r.start === 'alert' ? 'Starts without asking, inside the cap, with an alert each time' : 'Starts without asking, inside the cap; starts are in the day’s summary',
    r.tools === 'none' ? 'Its agent answers only: no tools' : r.tools === 'read' ? 'Its agent looks things up; a change asks first' : 'Its agent does what its policy allows',
    r.questions === 'admins' ? 'Administrators answer what it asks' : r.questions === 'asker' ? 'The person who asked answers what it asks, if allowed; else an operator' : 'Operators answer what it asks',
    r.internet === 'none' ? 'No internet: models only through this server' : r.internet === 'provider' ? 'Internet to its AI provider only, through this server' : 'Any site, with what leaves asking first',
    r.sealedKeys ? 'Keys stay on this server; an app that needs its own has it sealed into the node' : 'Keys stay on this server; no app that needs its own',
    `${r.wipeAfterTask ? 'A worker’s files are wiped after each task' : 'A worker’s files are kept until the node stops'}; idle, it stops after ${r.idleStopMinutes < 60 ? `${r.idleStopMinutes} minutes` : `${r.idleStopMinutes / 60} hours`}`,
  ];
}

/** An agent in an AI Node of its own: the node's size (2 cores, 4 GB and 20 GB unless set) and its preset. */
export const AgentNodeSchema = z.object({
  cores: z.number().int().min(1).max(32),
  memoryGb: z.number().int().min(1).max(256),
  diskGb: z.number().int().min(10).max(2000),
  preset: z.enum(NODE_PRESETS),
});
export type AgentNode = z.infer<typeof AgentNodeSchema>;
export const DEFAULT_AGENT_NODE: AgentNode = { cores: 2, memoryGb: 4, diskGb: 20, preset: 'supervised' };

/**
 * The AI Nodes' own network (2.8.0): isolated, with no way into the office network or out to the internet on its own;
 * a node reaches only this server, at the gateway, where its first-start setup is served and (with the presets) what it
 * may reach outside goes through.
 */
export const AI_NODE_NETWORK = { name: 'fbrx-ai-nodes', subnet: '10.88.0.0/24', gateway: '10.88.0.1', bridge: 'fbrx-ai0' } as const;
/**
 * An AI Node's system disk, a layer over the FBRX Server Node image (thin: it holds only what changed since the image).
 * The agent's data has a disk of its own, the node's size, which the node finds by its serial number.
 */
export const SERVER_NODE_SYSTEM_GB = 12;
export const NODE_DATA_DISK_SERIAL = 'fbrx-data';
/** Where a node's first-start setup is served on that network (plain HTTP, the gateway only). */
export const AI_NODE_SETUP_PORT = 9445;
/**
 * Where a node's apps reach their AI provider through this server, which adds the key (/p/<agent>/…); and the web
 * proxy, for a node whose preset allows any site. Both on the gateway, for that network alone.
 */
export const AI_NODE_PROVIDER_PORT = 9446;
export const AI_NODE_PROXY_PORT = 9447;

/** An AI Node's state: not made yet, its image being got, stopped, starting, running, stopping, or failed. */
export type AiNodeState = 'not-made' | 'getting-image' | 'stopped' | 'starting' | 'running' | 'stopping' | 'failed';

/** An agent's AI Node, as the console shows it. */
export interface AiNodeView {
  agentId: string;
  agentName: string;
  /** Its virtual machine, once made. */
  vmId: string | null;
  vmName: string;
  state: AiNodeState;
  preset: NodePreset;
  size: { cores: number; memoryGb: number; diskGb: number };
  ip: string | null;
  startedAt: string | null;
  /** When a chat last used it (idle nodes stop after their preset's time). */
  lastUsedAt: string | null;
  /** What went wrong, or what it waits for, in plain words. */
  message: string | null;
  /** Locked: an administrator starts it (the console's Start); nothing starts it by itself. */
  adminStarts: boolean;
  /** What runs in it: Fabrix's own agent, Hermes Agent, or an app. */
  runs: ServerAgentRuns['kind'];
  /** The AI provider whose key an app in it signs in with, through this server (null: none that fits yet). */
  provider: { id: string; name: string } | null;
  /** Its FBRX Server Node version, and its updates. */
  update: AiNodeUpdate;
}

/** The FBRX Server Node image the nodes start from: released with FBRX Server, checked by its SHA-256. */
export interface ServerNodeImageView {
  state: 'missing' | 'downloading' | 'ready' | 'failed';
  version: string | null;
  /** Downloaded so far, 0 to 1, while it downloads. */
  progress: number | null;
  message: string | null;
}

/**
 * An AI Node's updates (2.8.0): it is made again from the newest FBRX Server Node image when no chat is running (the
 * agent's data disk kept), and goes back by itself when the new version does not answer.
 */
export interface AiNodeUpdate {
  /** The image it was made from (null: not made yet, or an image set by hand). */
  version: string | null;
  /** The newest image this server has. */
  latest: string | null;
  /** An administrator holds it at its version. */
  held: boolean;
  /**
   * What a newer version waits for: an administrator's Install (Locked), the node to stop (it is in use, or about to
   * stop when idle), or null: none waits (up to date, held, or the newest went back).
   */
  waiting: 'install' | 'stop' | null;
  /** The last update: made from a newer image, back by itself, or back by hand. */
  last: { at: string; from: string | null; to: string; result: 'updated' | 'back' | 'rolled-back'; message: string | null } | null;
}

/** One AI Node's page (Virtual machines → FBRX AI Nodes → the node), as the person looking may see it. */
export interface AiNodeDetail {
  node: AiNodeView;
  /** What the node itself says, when it runs and answers: its FBRX Server Node version and its agent's app. */
  live: {
    version: string | null;
    app: { app: NodeAiApp | null; version: string | null; state: string; message: string | null } | null;
    /** What it is doing while it cannot take a chat yet ("installing Claude Code 2.1.0"). */
    doing: string | null;
  } | null;
  /** The app as this server keeps it for its nodes (an agent that runs one). */
  app: NodeAppView | null;
  /** The person looking may open its terminal: an administrator, while the node runs. */
  terminal: boolean;
  /** Its backups in FBRX Time (null: this server has no FBRX Time). */
  backups: { hasData: boolean; time: string; keep: number; enabled: boolean; lastRunAt: string | null; lastOk: boolean | null; nextRunAt: string | null; images: number; newestAt: string | null } | null;
}

export interface AiNodesView {
  nodes: AiNodeView[];
  image: ServerNodeImageView;
  /** The apps agents run in their nodes, as this server keeps them. */
  apps: NodeAppView[];
  /** The nodes' network on this server, made the first time a node starts. */
  network: { name: string; ready: boolean };
}

/** A virtual machine or an AI Node, and what it is given of the server. */
export interface ResourceHolder {
  id: string;
  name: string;
  kind: 'vm' | 'node';
  /** Running (or paused, or shutting down): it holds its cores and memory. Stopped, it holds nothing. */
  running: boolean;
  cores: number;
  memoryMb: number;
  diskGb: number;
}

/**
 * What FBRX Server has, and what its machines hold (2.8.0): running virtual machines and AI Nodes hold their cores and
 * memory, stopped ones hold nothing (Sam). Cores can be shared, memory cannot: the server keeps some for itself, and a
 * machine fits only in what is left. Disk is the images pool's.
 */
export interface ServerResources {
  host: { threads: number; memoryMb: number; diskGb: number | null; diskFreeGb: number | null };
  /** Memory the server keeps for itself (serverReserveMb). */
  reserveMb: number;
  held: { cores: number; memoryMb: number };
  /** Cores not held (they can still be shared), and memory free for another machine. */
  free: { cores: number; memoryMb: number };
  holders: ResourceHolder[];
}

/** Memory FBRX Server keeps for itself (its services, FBRX Gate, the AI role's model): a tenth of it, 2 to 8 GB. */
export const serverReserveMb = (totalMb: number) => Math.min(8192, Math.max(2048, Math.round(totalMb / 10)));

const gbWords = (mb: number) => `${Math.round((mb / 1024) * 10) / 10} GB`;

/**
 * Whether an AI Node of this size fits the server: `never`, why it could not run here at all (more cores or memory
 * than the server has for machines, or more disk than the images pool); `now`, why it would not start at the moment
 * (the memory is held by running machines). Null when it fits.
 */
export function nodeFit(node: AgentNode, r: ServerResources): { never: string | null; now: string | null } {
  const memoryMb = node.memoryGb * 1024;
  const room = r.host.memoryMb - r.reserveMb;
  const never =
    node.cores > r.host.threads
      ? `This server has ${r.host.threads} threads: a node of ${node.cores} cores cannot run here`
      : memoryMb > room
        ? `This server has ${gbWords(room)} of memory for machines (it keeps ${gbWords(r.reserveMb)} for itself): a node of ${node.memoryGb} GB cannot run here`
        : r.host.diskGb !== null && node.diskGb > r.host.diskGb
          ? `The server's disk for machines holds ${Math.floor(r.host.diskGb)} GB: a node of ${node.diskGb} GB cannot run here`
          : null;
  const now = !never && memoryMb > r.free.memoryMb ? `${gbWords(r.free.memoryMb)} of memory is free now: it would not start until running machines stop, or with less memory` : null;
  return { never, now };
}


export const ServerAgentSchema = z.object({
  id: z.string().regex(SERVER_AGENT_ID, 'An agent id is lowercase letters, digits and dashes'),
  name: z.string().trim().min(1, 'An agent needs a name').max(40),
  /** One line people see beside its name. */
  purpose: z.string().trim().max(160),
  runs: ServerAgentRunsSchema,
  /** Added to its instructions in every chat (Fabrix's own agent; Hermes Agent keeps its own). */
  instructions: z.string().max(4000),
  tools: z.enum(AGENT_TOOL_LEVELS),
  on: z.boolean(),
  /** Who it is given to, and where (the same rule Hermes Agent had in 2.7). */
  access: AgentAccessSchema,
  /** In an AI Node of its own (2.8.0), or null: on this server. Claude Code, Codex and Gemini CLI run only in one. */
  node: AgentNodeSchema.nullable().default(null),
});
export type ServerAgent = z.infer<typeof ServerAgentSchema>;
/** Whether an agent may be saved as it is: the app it runs in a node has one; the server's own stays on the host. */
export function agentProblem(a: ServerAgent): string | null {
  if ((NODE_AI_APPS as readonly string[]).includes(a.runs.kind) && !a.node) return `${NODE_AI_APP_NAMES[a.runs.kind as NodeAiApp]} runs in an AI Node: give the agent one`;
  if (a.id === FABRIX_AGENT_ID && a.node) return "The server's own agent stays on the server, as its helper";
  return null;
}

export const DEFAULT_SERVER_AGENT: ServerAgent = {
  id: FABRIX_AGENT_ID,
  name: 'Fabrix',
  purpose: "This server's own agent",
  runs: { kind: 'fabrix', providerId: null, model: '' },
  instructions: '',
  tools: 'all',
  on: true,
  access: { who: 'everyone', people: [], groups: [], console: true, phones: true, computers: true },
  node: null,
};

export const ServerAgentListSchema = z
  .array(ServerAgentSchema)
  .min(1)
  .max(50)
  .refine((l) => new Set(l.map((a) => a.id)).size === l.length, 'Two agents have the same id')
  .refine((l) => l.some((a) => a.id === FABRIX_AGENT_ID), "The server's own agent stays on the list");

/**
 * How a chat's agent runs, as the console sends it to the core with each message (the core keeps no list of its own):
 * the model, instructions and tools of Fabrix's own agent, or Hermes Agent's profile and model.
 */
export const AgentRunSpecSchema = z.object({
  id: z.string().regex(SERVER_AGENT_ID),
  name: z.string().max(40),
  purpose: z.string().max(160).optional(),
  providerId: z.string().min(1).max(64).optional(),
  model: z.string().max(200).optional(),
  instructions: z.string().max(4000).optional(),
  tools: z.enum(AGENT_TOOL_LEVELS).optional(),
  hermes: z.object({ profile: HermesProfile.optional(), model: z.string().max(200).optional() }).optional(),
  /**
   * The agent runs in its AI Node (2.8.0): the core passes the chat to that node's core, which runs the agent (one of
   * these apps, Hermes Agent, or Fabrix's own agent) under the node's preset.
   */
  node: z.object({ app: z.enum(['fabrix', 'hermes', ...NODE_AI_APPS]), preset: z.enum(NODE_PRESETS) }).optional(),
});
export type AgentRunSpec = z.infer<typeof AgentRunSpecSchema>;

/**
 * The chat relay to AI Nodes (2.8.0). The server's core asks FBRX Virtual, through a socket only the core may open, to
 * have an agent's node answer: one request line, then lines back as the answer is written. FBRX Virtual passes the
 * message on to the node (whose own FBRX runs the agent) in the same lines, and adds the node's state while it starts
 * or waits.
 */
export interface NodeRelayRequest {
  /** The agent: how it runs is the server's own settings for it, never the asker's. */
  agent: string;
  /** The chat on the server, for the logs. */
  conversationId: string;
  prompt: string;
  /** The node's own chat for this one, from its last answer (null: a new one). */
  sessionId: string | null;
  /** Who asks, for the audit. */
  actor: string;
}

/** What the agent did, as it happened: text it wrote, and tools it used. */
export type NodeRunEvent =
  | { kind: 'text'; text: string }
  | { kind: 'tool'; id?: string; name: string; input: unknown }
  | { kind: 'tool-done'; id?: string; name?: string; output: string; failed: boolean; durationMs: number | null };

export interface NodeRunResult {
  ok: boolean;
  text: string;
  sessionId: string | null;
  model: string | null;
  error: string | null;
  tokens: { input: number; output: number };
}

/** One line back: what the agent did, the node's state in words (starting, waiting), then how it ended. */
export type NodeRelayLine = { event: NodeRunEvent } | { status: string } | { result: NodeRunResult };

/** What the server asks a node (POST /v1/node/chat): the message, with the agent as the server runs it. */
export interface NodeChatRequest {
  agent: AgentRunSpec;
  prompt: string;
  sessionId: string | null;
}

/**
 * What FBRX Server's console tells its core about computers' chats (2.8.0; Hermes Agent's alone before): the agents,
 * and which answers whom. `all`: the agent for every computer's chats when none below is; on each computer (by its FBRX
 * Mesh id), the agent for each of these people of the directory. Nobody matched, and no `all`: no agent is given.
 */
export const AgentComputersSchema = z.object({
  agents: z.record(z.string().regex(SERVER_AGENT_ID), AgentRunSpecSchema).refine((r) => Object.keys(r).length <= 50, 'At most 50 agents'),
  all: z.string().regex(SERVER_AGENT_ID).nullable(),
  devices: z
    .record(z.string().regex(/^[0-9a-f]{32}$/), z.record(z.string().regex(/^[a-z][a-z0-9_-]{0,19}$/), z.string().regex(SERVER_AGENT_ID)))
    .refine((r) => Object.keys(r).length <= 1000, 'At most 1000 computers'),
});
export type AgentComputers = z.infer<typeof AgentComputersSchema>;

/** The Agents tab, for the console. */
export interface ServerAgentsView {
  agents: ServerAgent[];
  /** The server's AI providers to run an agent on (AI → AI providers), and Hermes Agent's state there. */
  providers: Array<{ id: string; name: string; models: string[]; /** The apps in nodes it can sign in. */ apps: NodeAiApp[] }>;
  hermes: HermesServerView['status'];
  /** Computers in this server's directory that said which they are on FBRX Mesh. */
  computersKnown: number;
  /** The agents the person looking may chat with, in the console and on phones, in order (the first by default). */
  mine: { console: string[]; phones: string[] };
}
