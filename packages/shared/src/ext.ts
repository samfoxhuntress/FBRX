import type { ViewRequest } from './view';
import type { VpnCheck, VpnProfile, VpnStatus } from './vpn';
import type { TrophyState } from './fun';
import type { VoiceDownloadId } from './settings';
import type { AssistAction, AssistJob, HelpdeskScope, HelpdeskStatus, TicketCategory, TicketDetail, TicketPriority, TicketStatus, TicketSummary } from './helpdesk';
import type { EditionStatus } from './editions';
import type { Tier } from './license';
import type { CalendarAccount, CalendarChange, CalendarEvent, CalendarEventPatch, CalendarSignIn, CalendarStatus, NewCalendarEvent } from './calendar';
import type { ProtectionState, ProtectionStatus, ScanJob, ScanType, ShieldDetection, ShieldVerdict } from './protection';
import type { ImageBackupConfig, ImageBackupStatus } from './time';
import type { DirectoryMembership } from './directory';
import type { RemoteFrame, RemoteInput, RemoteMode, RemoteSession } from './remote';
import type { AssistLogEntry, AssistLogQuery, AssistOffer, AssistPriority, AssistQueue, AssistSession, AssistTally, AssistTools } from './mesh-assist';
import type { MeshNetworkStatus, MeshPathTest } from './net';
import type { MessagesOverview, MessageState, ThreadMessage } from './messages';
import type { SyncPeer, SyncResult } from './sync';
import type { NetEnvDeviceAction, NetEnvDeviceStats, NetEnvDevice, NetEnvInput, NetEnvironment, NetEnvOverview, NetEnvProbe, NetEnvVoucher } from './netenv';
/**
 * Contracts for the FBRX OS command-center modules: workspace (notes, tasks, projects, snippets), live system
 * information, Spotlight, alerts, PC care (storage, security, updates, troubleshooting, Hyper-V lab), the
 * Network Center, the personal Mesh with its phone companion, and AI Coordination.
 *
 * Merged into `CoreMethods` / `CoreEvents` in api.ts. Windows-only modules throw `UNAVAILABLE` elsewhere.
 */

// --------------------------------------------------------------------------- FBRX Server resources

/** A file from the FBRX Server resources that ride along inside FBRX Endpoint for now. */
export interface ServerResourceFile {
  /** Relative name, e.g. "fbrx-server-0.1.0-amd64.iso" or "docs/SERVER.md". */
  name: string;
  kind: 'iso' | 'bundle' | 'doc' | 'other';
  title: string;
  description: string | null;
  size: number;
  sha256: string | null;
  path: string;
}
export interface ServerResourcesInfo {
  /** This copy of FBRX carries them (the installer was built with them). */
  available: boolean;
  version: string | null;
  builtAt: string | null;
  dir: string | null;
  /** The installer ISO is among them. */
  iso: boolean;
  files: ServerResourceFile[];
}

/** The built-in browser's own storage (cookies, sign-ins) for server consoles, apart from everything else in FBRX. */
export const SERVER_BROWSER_PARTITION = 'persist:fbrx-servers';

/** FBRX Browser's own storage for ordinary web browsing (cookies, sign-ins), kept apart from FBRX's own pages. */
export const WEB_BROWSER_PARTITION = 'persist:fbrx-web';
/** A private tab's session: nothing is kept once the tab closes. */
export const WEB_BROWSER_PRIVATE_PARTITION = 'fbrx-web-private';

/** A server whose web console opens inside FBRX (Lab → FBRX Server → Your servers). */
export interface SavedServer {
  id: string;
  name: string;
  scheme: 'https' | 'http';
  host: string;
  port: number;
  /** Where the console opens, e.g. https://192.168.1.20:9443/. */
  url: string;
  /** The certificate trusted for it (SHA-256, "AB:CD:…") when no certificate authority vouches for it. */
  fingerprint: string | null;
  notes: string;
  createdAt: string;
  lastOpenedAt: string | null;
  /** Fabrix may look at it (read-only, to troubleshoot the network): since when, and as which app on the server. */
  fabrix: { appId: string; name: string; connectedAt: string } | null;
}
/** What FBRX Server sees of the network (GET /v1/troubleshoot), for Fabrix to troubleshoot with. */
export interface ServerNetworkReport {
  at: string;
  server: { hostname: string | null; product: string; version: string; roles: string[]; uptimeSeconds: number | null; cpuPct: number | null; memory: { totalMb: number; usedMb: number } | null; warnings: string[] };
  gate: {
    mode: string;
    committed: boolean;
    uncommittedChanges: number;
    confirmPending: { deadline: string } | null;
    lastCommit: { at: string; by: string; comment: string; status: string; error: string | null } | null;
    errors: string[];
    warnings: string[];
    wan: { interface: string; mode: string | null; up: boolean | null; address: string | null; gateway: string | null };
    networks: Array<{ name: string; purpose: string; interface: string; address: string; dhcp: boolean }>;
    interfaces: Array<{ name: string; up: boolean; addresses: string[] }>;
    leases: number | null;
    dns: { running: boolean | null; blocking: boolean };
    connections: number | null;
    vpnPeers: number | null;
    problems: string[];
  } | null;
  dome: {
    mode: string;
    learningUntil: string | null;
    open: Record<string, number>;
    devices: number;
    dnsQueries: number;
    sensors: Array<{ name: string; ok: boolean; detail: string }>;
    feedUpdatedAt: string | null;
    feedErrors: string[];
    findings: Array<{ severity: string; title: string; detail: string; device: string | null; subject: string | null; lastAt: string; count: number }>;
  } | null;
}
/** A paired computer on FBRX Mesh that announces server roles and is not saved yet. */
export interface ServerSuggestion {
  name: string;
  host: string;
  port: number;
  roles: string[];
}
/** What a saved server's console answers before it is opened. */
export interface ServerCheck {
  url: string;
  reachable: boolean;
  /** https only: the certificate it presents. */
  certificate: { fingerprint: string; subject: string; issuer: string; validTo: string; trustedBySystem: boolean } | null;
  /** It can open: a certificate authority vouches for it, or it is the one trusted before (or http). */
  ok: boolean;
  /** A certificate was trusted before and this is a different one. */
  changed: boolean;
  error: string | null;
}

// ------------------------------------------------------------------------------------------- workspace

export interface Note {
  id: string;
  title: string;
  content: string;
  tags: string[];
  projectId: string | null;
  pinned: boolean;
  createdAt: string;
  updatedAt: string;
}
export type NoteInput = Partial<Omit<Note, 'createdAt' | 'updatedAt'>> & { title: string };

export const TASK_STATUSES = ['todo', 'doing', 'done'] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];
export const TASK_PRIORITIES = ['low', 'medium', 'high', 'critical'] as const;
export type TaskPriority = (typeof TASK_PRIORITIES)[number];
export interface Task {
  id: string;
  title: string;
  details: string;
  status: TaskStatus;
  priority: TaskPriority;
  due: string | null;
  projectId: string | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}
export type TaskInput = Partial<Omit<Task, 'createdAt' | 'updatedAt' | 'completedAt'>> & { title: string };

export interface Milestone {
  id: string;
  title: string;
  done: boolean;
}
export const PROJECT_STATUSES = ['active', 'paused', 'done'] as const;
export interface Project {
  id: string;
  name: string;
  description: string;
  status: (typeof PROJECT_STATUSES)[number];
  color: string;
  due: string | null;
  milestones: Milestone[];
  createdAt: string;
  updatedAt: string;
}
export type ProjectInput = Partial<Omit<Project, 'createdAt' | 'updatedAt'>> & { name: string };
export interface ProjectSummary extends Project {
  tasks: number;
  done: number;
  overdue: number;
  notes: number;
  snippets: number;
  /** Chats with the agent in this project. */
  chats: number;
}

export interface Snippet {
  id: string;
  title: string;
  language: string;
  content: string;
  tags: string[];
  projectId: string | null;
  createdAt: string;
  updatedAt: string;
}
export type SnippetInput = Partial<Omit<Snippet, 'createdAt' | 'updatedAt'>> & { title: string };

// ------------------------------------------------------------------------------------- presenter-safe mode

export interface PresenterStatus {
  /** Presenter-safe mode is on right now. */
  active: boolean;
  /** Why: turned on by hand, or by itself because a second screen or projector is connected. */
  reason: 'manual' | 'display' | null;
  /** A second screen or projector is connected. */
  externalDisplay: boolean;
  hideNotifications: boolean;
  maskClipboard: boolean;
  blurPrivate: boolean;
}

// ------------------------------------------------------------------------------------- system & files

export interface DiskVolume {
  mount: string;
  label: string;
  fs: string;
  size: number;
  used: number;
}
export interface SystemStatic {
  os: { name: string; version: string; build: string; arch: string; hostname: string };
  cpu: { model: string; cores: number; threads: number; speedGHz: number | null };
  memoryTotal: number;
  gpus: Array<{ model: string; vramMB: number | null }>;
  disks: DiskVolume[];
  machine: { manufacturer: string; model: string };
  hasBattery: boolean;
}
export interface SystemLive {
  ts: number;
  cpu: number;
  cores: number[];
  memUsed: number;
  memTotal: number;
  swapUsed: number;
  swapTotal: number;
  netRx: number;
  netTx: number;
  battery: { percent: number; charging: boolean } | null;
  tempC: number | null;
  uptime: number;
}
export interface ProcessInfo {
  pid: number;
  name: string;
  cpu: number;
  memBytes: number;
  user: string;
  path: string;
  started: string;
}
export interface FileEntry {
  name: string;
  path: string;
  dir: boolean;
  size: number;
  modifiedAt: string | null;
}
export interface FilePreview {
  path: string;
  kind: 'text' | 'image' | 'binary';
  size: number;
  truncated: boolean;
  content: string;
}

// ---------------------------------------------------------------------------------------------- spotlight

export type SpotlightAction =
  | { type: 'nav'; route: string }
  | { type: 'copy'; text: string }
  | { type: 'open'; path: string }
  | { type: 'app'; appId: string }
  | { type: 'url'; url: string }
  | { type: 'system'; name: SystemCommand; confirm: boolean }
  | { type: 'ask'; prompt: string };
export const SYSTEM_COMMANDS = ['lock', 'sleep', 'restart', 'shutdown', 'signout', 'emptybin', 'flushdns'] as const;
export type SystemCommand = (typeof SYSTEM_COMMANDS)[number];
export interface SpotlightItem {
  id: string;
  kind: 'app' | 'file' | 'page' | 'command' | 'calc' | 'convert' | 'web' | 'ask' | 'note' | 'task' | 'snippet' | 'recent';
  title: string;
  subtitle?: string;
  action: SpotlightAction;
  score: number;
}

// ------------------------------------------------------------------------------------------------- alerts

export const ALERT_SEVERITIES = ['info', 'warning', 'critical'] as const;
export type AlertSeverity = (typeof ALERT_SEVERITIES)[number];
export const ALERT_CHANNELS = ['inbox', 'desktop', 'mobile', 'organisation', 'webhook', 'email', 'syslog'] as const;
export type AlertChannel = (typeof ALERT_CHANNELS)[number];
export interface AlertRuleInfo {
  id: string;
  group: string;
  label: string;
  help: string;
  unit: string | null;
  threshold: number | null;
  enabled: boolean;
  severity: AlertSeverity;
  windowsOnly: boolean;
}
export interface AlertItem {
  id: string;
  ruleId: string;
  severity: AlertSeverity;
  title: string;
  body: string;
  createdAt: string;
  read: boolean;
  deliveries: Partial<Record<AlertChannel, string>>;
  /** An organization alert from FBRX Command: acknowledging it here tells FBRX Command (and stops its escalation). */
  org?: {
    alertId: string;
    state: 'open' | 'resolved' | 'event';
    acknowledged: { by: string; at: string } | null;
    /** Its incident report in FBRX Command (a sign-in there opens it). */
    report?: string | null;
  };
}

// ------------------------------------------------------------------------------------------ PC care (Windows)

export interface ElevatedResult {
  ok: boolean;
  output: string;
}
export interface DriveInfo {
  letter: string;
  label: string;
  fs: string;
  type: string;
  size: number;
  free: number;
  health: string;
  bitlocker: string | null;
}
export interface PartitionInfo {
  number: number;
  letter: string;
  type: string;
  size: number;
  fs: string;
  label: string;
  free: number | null;
  isBoot: boolean;
  isSystem: boolean;
  hidden: boolean;
}
export interface PhysicalDiskInfo {
  number: number;
  model: string;
  media: string;
  bus: string;
  size: number;
  health: string;
  serial: string;
  partitionStyle: string;
  isBoot: boolean;
  temperatureC: number | null;
  wearPercent: number | null;
  partitions: PartitionInfo[];
}
export interface CleanupInfo {
  temp: Array<{ path: string; size: number }>;
  downloads: { path: string; size: number };
  recycleBin: number | null;
}
export interface FolderUsage {
  path: string;
  total: number;
  files: number;
  children: Array<{ name: string; path: string; size: number; dir: boolean }>;
  largest: Array<{ path: string; size: number }>;
  partial: boolean;
}
export const STORAGE_ACTIONS = ['analyze', 'optimize', 'chkdsk', 'label', 'letter', 'extend'] as const;

/** Kinds of files the space map sorts space into, in the order their colors are given. */
export const SPACE_KINDS = ['videos', 'pictures', 'music', 'documents', 'archives', 'apps', 'code', 'other'] as const;
export type SpaceKind = (typeof SPACE_KINDS)[number];

/** A folder (or a big file) on the space map: its size by kind of file, and the biggest things inside it. */
export interface SpaceNode {
  name: string;
  path: string;
  size: number;
  files: number;
  dir: boolean;
  /** Bytes per kind, in SPACE_KINDS order. */
  kinds: number[];
  children?: SpaceNode[];
  /** Bytes in what is too small to show on its own. */
  rest?: number;
}

/**
 * Something known that takes a lot of space: a cache that comes back by itself (cleared in one click), or a library to
 * look through (games, models, phone backups, a photo library).
 */
export interface SpaceHog {
  id: string;
  label: string;
  /** What it is and what happens if it goes. */
  what: string;
  path: string;
  size: number;
  /** clear: emptied in one click (it comes back by itself); remove: the folder itself goes; review: open and decide. */
  action: 'clear' | 'remove' | 'review';
}

export interface SpaceMap {
  path: string;
  total: number;
  files: number;
  tree: SpaceNode;
  kinds: Array<{ kind: SpaceKind; size: number; files: number }>;
  largest: Array<{ path: string; size: number; modified: string }>;
  /** Space hogs found inside the folder (node_modules, Python environments, build folders, libraries). */
  found: SpaceHog[];
  /** Files not changed for two years. */
  old: { size: number; files: number };
  partial: boolean;
  ms: number;
  /** Endpoint Ultra: a deep scan, and what grew or shrank since this folder was last mapped. */
  ultra: boolean;
  changes: Array<{ name: string; path: string; before: number; after: number }> | null;
  since: string | null;
}

export interface SpaceDuplicates {
  /** Files with the same contents, the biggest waste first. */
  groups: Array<{ size: number; paths: string[] }>;
  /** Bytes that one copy of each would free. */
  wasted: number;
  checked: number;
  partial: boolean;
}

export interface DefenderStatus {
  realtime: boolean;
  antivirus: boolean;
  tamperProtected: boolean;
  behaviorMonitor: boolean;
  signatureVersion: string;
  signatureAgeDays: number | null;
  engineVersion: string;
  lastQuickScan: string | null;
  lastFullScan: string | null;
}
export interface DefenderThreat {
  id: string;
  name: string;
  severity: string;
  active: boolean;
  time: string | null;
  status: string;
  resources: string[];
}
export interface FirewallProfile {
  name: string;
  enabled: boolean;
  inbound: string;
  outbound: string;
}
export interface ListeningPort {
  protocol: 'TCP' | 'UDP';
  address: string;
  port: number;
  pid: number;
  process: string;
  exposed: boolean;
}
export interface AuditItem {
  name: string;
  detail: string;
  path: string;
  signed: string;
  flags: string[];
}
export interface FileReport {
  path: string;
  size: number;
  sha256: string;
  signature: { status: string; signer: string } | null;
  virustotal: { known: boolean; malicious: number; suspicious: number; harmless: number; link: string } | { error: string } | null;
  /** What FBRX Shield thinks of it (null: nothing found). */
  shield?: ShieldVerdict | null;
}
export interface LinkReport {
  input: string;
  url: string;
  finalUrl: string;
  domain: string;
  verdict: 'safe' | 'caution' | 'dangerous';
  score: number;
  findings: Array<{ severity: 'info' | 'warning' | 'critical'; text: string }>;
  redirects: Array<{ url: string; status: number | null }>;
}
export interface BugReport {
  days: number;
  events: Array<{ source: string; eventId: number; level: string; count: number; last: string; message: string }>;
  crashes: Array<{ app: string; time: string; module: string }>;
  stopErrors: Array<{ time: string; code: string }>;
  unexpectedShutdowns: Array<{ time: string }>;
  problemDevices: Array<{ name: string; id: string; status: string; error: string }>;
  stoppedServices: Array<{ name: string; display: string }>;
}
export interface EventLogEntry {
  time: string;
  log: string;
  level: 'critical' | 'error' | 'warning' | 'information';
  source: string;
  eventId: number;
  message: string;
  /** Event Viewer extras (when the log provides them). */
  recordId?: number;
  task?: string;
  user?: string;
  pid?: number;
}

export const EVENT_LEVELS = ['critical', 'error', 'warning', 'information'] as const;
export type EventLevel = (typeof EVENT_LEVELS)[number];

export interface EventLogInfo {
  id: string;
  name: string;
  description: string;
  /** Reading it needs administrator rights (the Windows Security log). */
  admin?: boolean;
}

export interface EventQuery {
  log: string;
  levels: EventLevel[];
  /** How far back, in hours (up to 30 days). */
  hours: number;
  source?: string;
  eventId?: number;
  limit?: number;
}

// ------------------------------------------------------------------------------------------- code lab

export const CODE_LANGUAGES = ['powershell', 'python', 'javascript', 'typescript', 'csharp', 'java', 'go', 'rust', 'c', 'cpp', 'ruby', 'bash', 'lua', 'php', 'kotlin', 'swift', 'batch'] as const;
export type CodeLanguage = (typeof CODE_LANGUAGES)[number];

export interface VoiceModelStatus {
  id: VoiceDownloadId;
  /** Speech recognition (listen) or the natural voices (speak). */
  kind: 'listen' | 'speak';
  name: string;
  note: string;
  sizeMB: number;
  english: boolean;
  installed: boolean;
  downloading: boolean;
}

export interface CodeFile {
  name: string;
  language: CodeLanguage;
  size: number;
  updatedAt: string;
}
export interface FixInfo {
  id: string;
  label: string;
  admin: boolean;
  target: 'none' | 'service' | 'device';
}
export interface WingetUpgrade {
  id: string;
  name: string;
  current: string;
  available: string;
  source: string;
}
export interface WindowsUpdateItem {
  title: string;
  kb: string;
  severity: string;
  sizeMB: number | null;
  downloaded: boolean;
}
export interface DriverInfo {
  device: string;
  provider: string;
  version: string;
  date: string;
  className: string;
}
export interface HotfixInfo {
  id: string;
  description: string;
  installedOn: string | null;
}
export interface LabStatus {
  edition: string;
  admin: boolean;
  hyperv: 'enabled' | 'disabled' | 'unavailable';
  sandbox: 'enabled' | 'disabled' | 'unavailable';
  vmPlatform: 'enabled' | 'disabled' | 'unavailable';
  wsl: 'enabled' | 'disabled' | 'unavailable';
  virtualizationFirmware: boolean | null;
}
export interface VmInfo {
  name: string;
  state: string;
  cpuUsage: number;
  memoryMB: number;
  uptimeSeconds: number;
  generation: number;
  network: string;
  checkpoints: number;
  cpus: number;
}
export const LAB_FEATURES = ['Microsoft-Hyper-V-All', 'Containers-DisposableClientVM', 'VirtualMachinePlatform', 'Microsoft-Windows-Subsystem-Linux'] as const;
export const VM_ACTIONS = ['start', 'stop', 'off', 'save', 'checkpoint', 'revert', 'isolate', 'internet', 'disconnect', 'delete'] as const;
export interface VmSpec {
  name: string;
  os: 'windows' | 'linux';
  cpus: number;
  memoryGB: number;
  diskGB: number;
  network: 'none' | 'isolated' | 'internet';
  iso?: string;
  hardened?: boolean;
}

// ------------------------------------------------------------------------------------------------ network

export interface NetInterface {
  name: string;
  ip: string;
  mac: string;
  netmask: string;
  type: string;
  speedMbps: number | null;
  up: boolean;
}
export interface NetContext {
  hostname: string;
  interfaces: NetInterface[];
  ip: string | null;
  gateway: string | null;
  dns: string[];
}
export interface PingResult {
  host: string;
  ip: string | null;
  sent: number;
  received: number;
  lossPct: number;
  min: number | null;
  avg: number | null;
  max: number | null;
  jitter: number | null;
  samples: Array<number | null>;
}
export interface TraceHop {
  hop: number;
  ip: string | null;
  name: string | null;
  avg: number | null;
  role: 'this-pc' | 'router' | 'gateway' | 'isp' | 'internet' | 'target' | 'timeout';
  vendor: string | null;
  org: string | null;
  location: string | null;
}
export interface LanDevice {
  ip: string;
  mac: string | null;
  vendor: string | null;
  name: string | null;
  /** Model reported over UPnP or Bonjour, when the device tells. */
  model?: string | null;
  type: string;
  typeLabel: string;
  ports: number[];
  services: string[];
  latencyMs: number | null;
  isGateway: boolean;
  isSelf: boolean;
}
// ------------------------------------------------------------------------------------- MAC vendors

export interface VendorDbInfo {
  entries: number;
  source: 'built-in' | 'downloaded' | 'none';
  /** When the IEEE list in use was published or downloaded. */
  updatedAt: string | null;
}
export interface MacLookup {
  mac: string;
  vendor: string | null;
  /** Private (randomized by a phone or laptop), multicast or a normal maker-assigned address. */
  kind: 'global' | 'private' | 'multicast' | 'invalid';
  /** IEEE block size of the match: MA-L (24-bit), MA-M (28-bit) or MA-S (36-bit). */
  block: 'MA-L' | 'MA-M' | 'MA-S' | null;
  prefix: string | null;
}

// ----------------------------------------------------------------------------------- device console

export type ConsoleProtocol = 'ssh' | 'telnet';
/** Remote desktop (RDP) and screen sharing (VNC): opened in this computer's own viewer. */
export type RemoteProtocol = 'rdp' | 'vnc';
/** A saved connection is a device console or a remote desktop. */
export type ConnectionProtocol = ConsoleProtocol | RemoteProtocol;
export interface RemoteViewer {
  protocol: RemoteProtocol;
  available: boolean;
  /** What opens it, in plain words. */
  viewer: string | null;
  /** When it cannot: what to install. */
  hint: string;
}
/** FBRX View's Files for an SSH console: one thing in a folder over there. */
export interface RemoteEntry {
  name: string;
  kind: 'file' | 'folder' | 'link' | 'other';
  size: number;
  modified: string | null;
}

/** A folder over there: its full path, its parent (null at the top) and what is in it, folders first. */
export interface RemoteListing {
  path: string;
  parent: string | null;
  entries: RemoteEntry[];
}

export interface ConsoleSession {
  id: string;
  host: string;
  port: number;
  protocol: ConsoleProtocol;
  username: string | null;
  label: string;
  /** Device guide in use (see DEVICE_PROFILES). */
  profileId: string | null;
  vendor: string | null;
  state: 'connecting' | 'open' | 'closed';
  openedAt: string;
  closedAt: string | null;
  reason: string | null;
  /** SSH host key fingerprint (SHA256:…). */
  fingerprint: string | null;
}
export interface ConsoleConnectInput {
  host: string;
  port?: number;
  protocol: ConsoleProtocol;
  username?: string;
  password?: string;
  /** Use the password saved for this host and user. */
  useSaved?: boolean;
  /** Save the password (encrypted in the FBRX vault) after a successful login. */
  remember?: boolean;
  /** Allow older SSH algorithms (SHA-1 key exchange, CBC ciphers) for old firmware. */
  legacy?: boolean;
  /** The host key fingerprint the person confirmed. */
  trustFingerprint?: string;
  cols?: number;
  rows?: number;
  profileId?: string;
  vendor?: string;
  label?: string;
  /** Keep it in Saved connections (default yes). */
  save?: boolean;
}
export type ConsoleConnectResult =
  | { session: ConsoleSession }
  | { hostKey: { host: string; port: number; fingerprint: string; keyType: string; status: 'new' | 'changed'; previous: string | null } };
export interface ConsoleLogin {
  host: string;
  port: number;
  /** A device console's, or a remote desktop's (FBRX View). */
  protocol: ConnectionProtocol;
  username: string;
  savedAt: string;
}
/** A device in Saved connections: one click to connect again, with its guide and (if saved) its password. */
/** One of FBRX View's quick commands. */
export interface ViewSnippet {
  id: string;
  name: string;
  text: string;
}

/** A remote desktop FBRX View is about to draw: where its window connects, and the login it uses. */
export interface ViewOpen {
  protocol: RemoteProtocol;
  /** The app's proxy, on this computer only. */
  url: string;
  /** The one-time ticket for it. */
  token: string;
  /** host:port, as the RDP client gives it. */
  destination: string;
  username: string;
  /** RDP: the domain, from DOMAIN\user. */
  domain: string | null;
  /** The password given, or the one saved; empty when there is none (the window asks). */
  password: string;
  /** Whether the password came from the vault. */
  saved: boolean;
  bookmark: ConsoleBookmark;
}

export interface ConsoleBookmark {
  id: string;
  label: string;
  host: string;
  port: number;
  protocol: ConnectionProtocol;
  username: string | null;
  /** Device guide (see DEVICE_PROFILES). */
  profileId: string | null;
  vendor: string | null;
  notes: string;
  createdAt: string;
  lastConnectedAt: string | null;
  /** A password is saved for this user (encrypted in the vault). */
  passwordSaved: boolean;
}

// ------------------------------------------------------------------------------------------ FBRX/1

export interface CliResult {
  output: string;
  /** Prompt for the next line, e.g. "you@laptop>" or "[edit]\nyou@laptop#". */
  prompt: string;
  mode: 'operational' | 'configure';
  /** The screen should be cleared (the "clear" command). */
  clear?: boolean;
}

// ---------------------------------------------------------------------------------- terminal shells

export interface TerminalShell {
  id: 'pwsh' | 'powershell' | 'cmd' | 'sh';
  name: string;
  version: string | null;
  path: string;
  /** Used when the person has not picked one: PowerShell 7 when installed. */
  default: boolean;
}

export interface LanScan {
  id: string;
  subnet: string;
  label: string;
  scannedAt: string;
  durationMs: number;
  devices: LanDevice[];
}
export interface LanScanCompare {
  added: LanDevice[];
  removed: LanDevice[];
  changed: Array<{ device: LanDevice; diffs: string[] }>;
  unchanged: number;
}
export interface SpeedTestResult {
  at: string;
  downloadMbps: number;
  uploadMbps: number;
  latencyMs: number | null;
  jitterMs: number | null;
  server: string | null;
}
export interface WifiInfo {
  connection: { ssid: string; signalPct: number; channel: number | null; band: string; rxMbps: number | null; txMbps: number | null; security: string } | null;
  networks: Array<{ ssid: string; signalPct: number; channel: number | null; band: string; security: string }>;
  channels: Record<string, number>;
}
export type WifiBand = '2.4 GHz' | '5 GHz' | '6 GHz';
/** One access point a Wi-Fi scan sees (a router with two radios, or mesh nodes, show as several). */
export interface WifiAccessPoint {
  ssid: string;
  bssid: string;
  channel: number;
  band: WifiBand;
  signalDbm: number;
  signalPct: number;
  security: string;
  /** Part of the network this computer is on (same name): your router's other radios and mesh nodes. */
  mine: boolean;
  /** The very access point this computer is connected to. */
  connected: boolean;
}
export interface WifiChannelLoad {
  channel: number;
  /** Networks on exactly this channel (yours left out). */
  networks: number;
  /** How much the networks on and around it disturb it, louder ones counting more (0 is clear). */
  load: number;
  /** 5 GHz channels 52–144: shared with radar. */
  dfs: boolean;
  mine: boolean;
}
export interface WifiBandReport {
  band: WifiBand;
  channels: WifiChannelLoad[];
  /** The channel your network uses on this band. */
  mine: number | null;
  best: { channel: number; load: number; dfs: boolean } | null;
  /** What to do, in plain sentences. */
  advice: string[];
  /** Endpoint Ultra: the channel width to set. */
  width: { mhz: 20 | 40 | 80 | 160; why: string } | null;
}
export interface WifiChannelReport {
  at: string;
  connected: { ssid: string; channel: number | null; band: WifiBand | null; signalDbm: number | null } | null;
  points: WifiAccessPoint[];
  bands: WifiBandReport[];
  /** The router's address, to open its settings. */
  router: string | null;
  ultra: boolean;
  /** Endpoint Ultra: earlier scans since FBRX started, each band's channel loads in the order of its channels. */
  history: Array<{ at: string; loads: Partial<Record<WifiBand, number[]>> }> | null;
}
export interface BluetoothDevice {
  name: string;
  connected: boolean;
  kind: string;
  battery: number | null;
}
export interface PrinterInfo {
  name: string;
  status: string;
  isDefault: boolean;
  port: string;
  ip: string | null;
  jobs: number;
  driver: string;
  shared: boolean;
}
export const PRINTER_ACTIONS = ['test', 'queue', 'props', 'default', 'clear', 'spooler'] as const;
export interface DnsTest {
  name: string;
  addresses: string[];
  resolvers: Array<{ name: string; ip: string; ms: number | null; ok: boolean }>;
}
/** This PC: what the computer is made of (the This PC page, system.info). null where the system does not say. */
export interface SystemInventory {
  at: string;
  system: { manufacturer: string | null; model: string | null; version: string | null; serial: string | null; sku: string | null; kind: string | null; virtual: boolean };
  bios: { vendor: string | null; version: string | null; date: string | null };
  board: { manufacturer: string | null; model: string | null; serial: string | null };
  os: { name: string; version: string | null; build: string | null; arch: string | null; hostname: string; uptimeHours: number };
  cpu: { name: string; cores: number | null; threads: number | null; baseGHz: number | null; maxGHz: number | null; socket: string | null; virtualization: boolean | null };
  memory: {
    totalBytes: number;
    usedBytes: number;
    modules: Array<{ slot: string | null; bytes: number; type: string | null; mhz: number | null; formFactor: string | null; manufacturer: string | null; part: string | null }>;
    slots: number | null;
  };
  drives: Array<{ name: string; kind: string | null; bytes: number; interface: string | null; vendor: string | null; serial: string | null; health: string | null; temperatureC: number | null }>;
  volumes: Array<{ mount: string; fs: string | null; bytes: number; usedBytes: number }>;
  graphics: Array<{ name: string; vramMB: number | null; driver: string | null }>;
  displays: Array<{ name: string; main: boolean; connection: string | null; width: number | null; height: number | null; hz: number | null }>;
  network: Array<{ name: string; kind: string; mac: string; speedMbps: number | null; connected: boolean; ip: string | null }>;
  battery: { percent: number | null; charging: boolean; healthPct: number | null; cycles: number | null; designWh: number | null } | null;
}

/**
 * This PC → Devices (2.5.0): each kind of device with what it reports, and what looks wrong with the fix. Names come
 * from the devices themselves, so they are cleaned before the AI reads them.
 */
export interface DeviceReport {
  at: string;
  monitors: Array<{ name: string; vendor: string | null; model: string | null; serial: string | null; year: number | null; connection: string | null; builtin: boolean; main: boolean; width: number | null; height: number | null; bestWidth: number | null; bestHeight: number | null; hz: number | null }>;
  graphics: Array<{ name: string; vendor: string | null; vramMB: number | null; driver: string | null; temperatureC: number | null; loadPct: number | null; memoryUsedMB: number | null; memoryTotalMB: number | null; fanPct: number | null; driverPage: string | null }>;
  /** USB and Thunderbolt drives, and other removable ones. */
  externalDrives: Array<{ device: string; name: string; vendor: string | null; bytes: number; interface: string | null; health: string | null; mounts: Array<{ mount: string; fs: string | null; label: string | null; device: string | null }> }>;
  usb: Array<{ name: string; vendor: string | null; kind: string | null; maxPowerMa: number | null }>;
  /** The controllers with their hubs and devices on their ports ([] where the system does not say). */
  usbTree: UsbNode[];
  /** Ink or toner levels: null where the printer does not say. */
  printers: Array<{ name: string; model: string | null; status: string | null; local: boolean; isDefault: boolean; supplies: PrinterSupply[] | null }>;
  findings: DeviceFinding[];
}
/** A USB controller, hub or device, with what is plugged into it. */
export interface UsbNode {
  name: string;
  vendor: string | null;
  /** What it runs at now, in Mb/s (480 is USB 2, 5000 USB 3). */
  speedMbps: number | null;
  /** The USB version it is made for (3.2 for a USB 3 drive), where the system says. */
  usbVersion: number | null;
  maxPowerMa: number | null;
  hub: boolean;
  children: UsbNode[];
}
/** One ink, toner or other supply of a printer, as it reports it over IPP. */
export interface PrinterSupply {
  name: string;
  kind: 'ink' | 'toner' | 'drum' | 'waste' | 'other';
  /** "#00FFFF", where it says. */
  color: string | null;
  /** 0-100, or null where it only says "some left". */
  level: number | null;
  low: boolean;
}
/** A drive's quick speed test (This PC → Devices). */
export interface DriveSpeed {
  mount: string;
  sizeMB: number;
  writeMBps: number;
  readMBps: number;
  /** The read came partly from memory (this system cannot read past its cache there). */
  readCached: boolean;
  note: string | null;
}
export const MONITOR_FEATURES = ['brightness', 'contrast', 'input'] as const;
export type MonitorFeature = (typeof MONITOR_FEATURES)[number];
/** An external screen that answers over DDC/CI: what it is set to and what it takes. */
export interface MonitorControl {
  id: string;
  name: string;
  brightness: { value: number; max: number } | null;
  contrast: { value: number; max: number } | null;
  input: { value: number | null; options: Array<{ code: number; label: string }> } | null;
}
export interface MonitorControls {
  supported: boolean;
  /** Why nothing can be changed (no ddcutil, not on a Mac, no screen answered), or null. */
  why: string | null;
  monitors: MonitorControl[];
}
/** Remote desktop on a Linux computer (the system's xrdp), for any remote desktop (RDP) app. */
export interface XrdpStatus {
  /** Linux only; why not elsewhere (Windows and a Mac have their own). */
  supported: boolean;
  why: string | null;
  installed: boolean;
  running: boolean;
  enabled: boolean;
  port: number;
  /** The desktops it can open (none on a server until setting it up adds a light one). */
  desktops: string[];
  /** This computer's addresses on its local networks, to connect to. */
  addresses: string[];
  manager: 'apt' | 'dnf' | 'zypper' | null;
  canSetUp: boolean;
  /** FBRX runs as root here (a server): FBRX Command can set it up without anyone at the computer. */
  root: boolean;
}
export interface DeviceFinding {
  device: 'monitor' | 'graphics' | 'drive' | 'usb' | 'printer';
  level: 'info' | 'warning';
  title: string;
  detail: string;
  /** The maker's page for a driver, or an FBRX page ("network/printers"). */
  link: string | null;
}

/** The layers a full network check looks at, from the cable or radio up to the site the person wants. */
export const STACK_LAYERS = ['physical', 'link', 'ip', 'routing', 'dns', 'transport', 'application'] as const;
export type StackLayer = (typeof STACK_LAYERS)[number];
/** One layer of a full network check: what it found, how to look by hand, and what to do or call next. */
export interface StackStep {
  layer: StackLayer;
  title: string;
  status: 'ok' | 'warn' | 'fail' | 'skipped';
  /** The layer in one line: what works, or what is wrong. */
  headline: string;
  found: string[];
  /** What the person can type to see the same, on each system. */
  commands: { windows: string[]; mac: string[]; linux: string[] };
  /** What to do, first thing first; anything that changes the computer asks before it runs. */
  fix: string[];
  /** Tools that look further or fix what this layer found (only tools this FBRX has). */
  next: Array<{ tool: string; why: string; input?: Record<string, unknown> }>;
}
export interface StackReport {
  at: string;
  /** The site or address the person asked about, when they named one. */
  target: string | null;
  /** The first layer that fails, or null when none does. */
  breaksAt: StackLayer | null;
  summary: string;
  steps: StackStep[];
  /** The internet was not reached: an offline chat or a policy. Only this computer and the router were checked. */
  localOnly: boolean;
}
export interface NetAdapter {
  alias: string;
  description: string;
  status: string;
  mac: string;
  speed: string;
  dhcp: boolean;
  ipv4: Array<{ ip: string; prefix: number }>;
  gateway: string | null;
  dns: string[];
}
export interface NetEvent {
  reqId: string;
  type: 'hop' | 'progress' | 'speed' | 'done';
  hop?: TraceHop;
  done?: number;
  total?: number;
  phase?: string;
  mbps?: number;
}

// -------------------------------------------------------------------------------------------------- mesh

export interface MeshPermissions {
  /** See this computer's health and status. */
  status: boolean;
  /** Exchange chat messages. */
  chat: boolean;
  /** Ask this computer's agent to do something (it still follows this computer's policy). */
  ask: boolean;
  /** Approve or deny actions waiting for approval on this computer. */
  approve: boolean;
  /** Read and edit tasks and notes. */
  workspace: boolean;
  /** See alerts. */
  alerts: boolean;
  /** Locate, lock or put this computer to sleep. */
  control: boolean;
  /** Ask this computer's AI for help with its own work (Mesh Assist), under this computer's Mesh Assist settings. */
  assist: boolean;
  /**
   * Controller: when it runs as administrator, its requests for help run here without asking, may be urgent, and
   * may stop lower-priority help (they still follow this computer's policy).
   */
  command: boolean;
  /**
   * Network protection: its FBRX MiniDome (on an FBRX Server gate) may tell this computer about threats it sees
   * coming from it, and may see how this computer is protected (antivirus, threats found).
   */
  network: boolean;
  /**
   * FBRX Sync: keep projects, tasks, notes, snippets and FBRX calendar events the same on both computers, when either
   * starts a sync. It needs this on both computers, and is never part of a preset.
   */
  sync: boolean;
  /** See this computer's screen and use its mouse and keyboard, once the person here says yes each time. */
  remote: boolean;
  /** With remote: without asking, for one of your own computers (a banner shows here while it lasts). */
  unattended: boolean;
}

/** What an FBRX MiniDome saw coming from this computer, sent to it over FBRX Mesh. */
export interface MeshNetworkFinding {
  kind: string;
  severity: 'info' | 'warning' | 'serious' | 'critical';
  title: string;
  detail: string;
  subject: string | null;
  evidence: string[];
  at: string;
}

/** How a computer is protected, as it tells a MiniDome it allows to ask (Network protection). */
export interface MeshProtectionInfo {
  name: string;
  state: string;
  realtime: boolean | null;
  threats: number;
}

/** A paired FBRX computer, as the network sees it. */
export interface MeshNetworkComputer {
  id: string;
  name: string;
  online: boolean;
  addresses: string[];
  /** Null when it does not let this computer see its protection (or did not answer). */
  protection: MeshProtectionInfo | null;
}
export interface MeshDevice {
  id: string;
  name: string;
  kind: 'desktop' | 'mobile';
  platform: string;
  version: string;
  addr: string | null;
  port: number | null;
  online: boolean;
  lastSeen: string | null;
  fingerprint: string;
  pairedAt: string;
  permissions: MeshPermissions;
  /** "org": introduced by your organization (FBRX Command), which also decides what it may do here. */
  source?: 'paired' | 'org';
}
export interface MeshMessage {
  id: string;
  fromId: string;
  fromName: string;
  text: string;
  at: string;
  /** "all" (everyone on the mesh) or the other device's id (just the two of you). */
  conversation?: string;
  /** Your own messages: delivered, waiting for the device to come online, or not accepted. */
  state?: MessageState;
  error?: string;
}
export interface MeshPairing {
  code: string;
  expiresAt: string;
  url: string;
  qrDataUrl: string;
}
export interface MeshStatus {
  enabled: boolean;
  running: boolean;
  port: number;
  self: { id: string; name: string; fingerprint: string; addresses: string[] };
  devices: MeshDevice[];
  nearby: Array<{ id: string; name: string; addr: string }>;
  pairing: MeshPairing | null;
  error: string | null;
  /** Enrolled in FBRX Command: the organization's mesh (its computers are introduced, not paired). */
  organization?: { organization: string; enabled: boolean; peers: number; syncedAt: string; error: string | null } | null;
}
export interface MeshJob {
  jobId: string;
  status: 'waiting-approval' | 'running' | 'done' | 'denied' | 'error';
  text: string;
  error: string | null;
  tools: string[];
}
export const MESH_ACTIONS = ['notify', 'locate', 'lock', 'sleep'] as const;

// ----------------------------------------------------------------------------------------- AI coordination

export interface AiAppInfo {
  id: string;
  name: string;
  kind: 'desktop-app' | 'cli' | 'ide' | 'local-server';
  found: boolean;
  evidence: string | null;
  mcp: boolean;
  bridged: boolean;
  /** FBRX can open (start) the app. */
  launchable: boolean;
  /** What the app can and cannot do with FBRX, for apps without MCP. */
  note: string | null;
  /** A cloud API the app's maker offers, which can be added as a model for second opinions. */
  api?: { name: string; baseUrl: string; model: string; keyUrl: string };
}
/**
 * An AI agent's setup on this computer that FBRX OS can take over (Hermes Agent's ~/.hermes, or one of its profiles):
 * what would come over, before the person chooses. Secret values are never in it, only which servers have one.
 */
export interface AgentSetupPreview {
  app: 'hermes';
  name: string;
  folder: string;
  /** default, then Hermes' other profiles. */
  profiles: string[];
  profile: string;
  /** Its persona (SOUL.md): how long it is and how it starts. */
  personality: { chars: number; start: string } | null;
  /** What the agent remembers (MEMORY.md), one entry each. */
  memories: string[];
  /** What it knows about the person (USER.md). */
  aboutYou: string[];
  /** cut: longer than an FBRX skill holds, so its end is left out. */
  skills: Array<{ name: string; when: string; steps: number; cut: boolean }>;
  servers: Array<{ name: string; kind: 'command' | 'web'; what: string; secrets: string[] }>;
  /** What stays with the agent, in words. */
  stays: string[];
}

/** What to bring over: all of a kind, or the named skills and servers. */
export interface AgentAdoptChoice {
  profile?: string;
  personality: boolean;
  memories: boolean;
  aboutYou: boolean;
  skills: string[];
  servers: string[];
}

export interface AgentAdoptResult {
  brought: { personality: boolean; memories: number; aboutYou: number; skills: number; servers: number };
  /** What did not come over, and why, in words. */
  notBrought: string[];
}

export interface McpBridgeInfo {
  ready: boolean;
  reason: string | null;
  command: string;
  args: string[];
  snippet: string;
}

// ---------------------------------------------------------------------------------------------- contract

type Ok = { ok: true };
type Deleted = { deleted: boolean };

// ------------------------------------------------------------------------------------------ migration

export const MIGRATE_ENGINES = ['robocopy', 'rsync', 'builtin'] as const;
export type MigrateEngine = (typeof MIGRATE_ENGINES)[number];
/** copy: everything, keeping extra files at the destination; update: only new and changed files (never overwrites
 * newer ones); mirror: make the destination identical (deletes extras); move: copy, then delete the originals. */
export const MIGRATE_MODES = ['copy', 'update', 'mirror', 'move'] as const;
export type MigrateMode = (typeof MIGRATE_MODES)[number];

export interface MigrateRequest {
  engine: MigrateEngine;
  mode: MigrateMode;
  source: string;
  dest: string;
  /** Include subfolders (on by default). */
  subfolders?: boolean;
  /** Copy permissions (NTFS security / Unix modes and owners) as well as data, attributes and timestamps. */
  permissions?: boolean;
  /** Skip Thumbs.db, desktop.ini, ~$ Office lock files, temp files and the Recycle Bin. */
  skipJunk?: boolean;
  retries?: number;
  /** Robocopy multi-threading (1–64). */
  threads?: number;
  excludeFiles?: string[];
  excludeDirs?: string[];
  /** List what would happen without copying anything. */
  dryRun?: boolean;
}

export interface MigrateEngineInfo {
  id: MigrateEngine;
  name: string;
  available: boolean;
  note: string;
}

export interface MigrateJob {
  jobId: string;
  request: MigrateRequest;
  state: 'running' | 'done' | 'failed' | 'canceled';
  startedAt: string;
  finishedAt: string | null;
  files: number;
  bytes: number;
  errors: number;
  summary: string | null;
}

export type MigrateEvent =
  /** Output, a few times a second (a big copy prints a line per file). */
  | { jobId: string; type: 'lines'; lines: string[] }
  | { jobId: string; type: 'progress'; files: number; bytes: number; errors: number }
  | { jobId: string; type: 'done'; job: MigrateJob };

export interface ExtMethods {
  'notes.list': (p?: { projectId?: string; query?: string }) => Note[];
  'notes.save': (p: NoteInput) => Note;
  'notes.delete': (p: { id: string }) => Deleted;
  'tasks.list': (p?: { projectId?: string; status?: TaskStatus }) => Task[];
  'tasks.save': (p: TaskInput) => Task;
  'tasks.delete': (p: { id: string }) => Deleted;
  'projects.list': () => ProjectSummary[];
  'projects.save': (p: ProjectInput) => Project;
  'projects.delete': (p: { id: string; cascade?: boolean }) => Deleted;
  'snippets.list': (p?: { projectId?: string; query?: string }) => Snippet[];
  'snippets.save': (p: SnippetInput) => Snippet;
  'snippets.delete': (p: { id: string }) => Deleted;

  'sysinfo.static': () => SystemStatic;
  'sysinfo.live': () => { current: SystemLive | null; history: SystemLive[] };
  'processes.list': (p?: { sort?: 'cpu' | 'memory'; filter?: string; limit?: number }) => { total: number; list: ProcessInfo[] };
  'processes.kill': (p: { pid: number }) => { killed: boolean };
  'files.home': () => { home: string; places: Array<{ name: string; path: string }>; drives: string[] };
  'files.list': (p: { path: string; hidden?: boolean }) => { path: string; parent: string | null; items: FileEntry[] };
  'files.read': (p: { path: string }) => FilePreview;
  'files.write': (p: { path: string; content: string }) => Ok;
  'files.open': (p: { path: string }) => Ok;
  'files.search': (p: { root: string; pattern: string }) => { results: FileEntry[] };
  'terminal.run': (p: { command: string; cwd?: string; shell?: TerminalShell['id'] }) => { sessionId: string };
  'terminal.kill': (p: { sessionId: string }) => { killed: boolean };
  'terminal.shells': () => TerminalShell[];

  'spotlight.query': (p: { q: string }) => SpotlightItem[];
  'spotlight.files': (p: { q: string }) => SpotlightItem[];
  'spotlight.run': (p: { item: SpotlightItem; modifier?: 'reveal' | 'copy' }) => { ok: boolean; navigate?: string; ask?: string; message?: string };
  'spotlight.ask': (p: { q: string }) => { answer: string };

  'alerts.rules': () => AlertRuleInfo[];
  'alerts.inbox': (p?: { limit?: number; unreadOnly?: boolean }) => AlertItem[];
  'alerts.markRead': (p: { id: string }) => Ok;
  /** Acknowledges an alert from your organization (FBRX Command stops escalating it). */
  'alerts.acknowledge': (p: { id: string; note?: string }) => AlertItem;
  'alerts.delete': (p: { id: string }) => Ok;
  'alerts.test': (p: { channel: AlertChannel }) => { ok: boolean; result: string };
  'alerts.counts': () => { unread: number; critical: number };

  'storage.drives': () => DriveInfo[];
  'storage.disks': () => PhysicalDiskInfo[];
  'storage.cleanupInfo': () => CleanupInfo;
  'storage.cleanTemp': () => { freed: number; skipped: number };
  'storage.emptyRecycleBin': () => Ok;
  'storage.analyze': (p: { path: string }) => FolderUsage;
  'storage.space': (p: { path: string }) => SpaceMap;
  'storage.hogs': () => SpaceHog[];
  'storage.clearHog': (p: { id: string; path?: string }) => { freed: number; skipped: number };
  'storage.duplicates': (p: { path: string }) => SpaceDuplicates;
  'files.trash': (p: { paths: string[] }) => { trashed: number; failed: string[] };
  'storage.maintenance': (p: { action: (typeof STORAGE_ACTIONS)[number]; letter?: string; value?: string; disk?: number; partition?: number }) => ElevatedResult;

  'security.defender': () => DefenderStatus;
  'security.defenderPrefs': () => Record<string, unknown>;
  'security.setDefenderPref': (p: { name: string; value: boolean | number | string }) => ElevatedResult;
  'security.exclusion': (p: { kind: 'path' | 'ext' | 'process'; value: string; remove?: boolean }) => ElevatedResult;
  'security.threats': () => DefenderThreat[];
  'security.scan': (p: { type: 'quick' | 'full' | 'custom'; path?: string }) => { threatsFound: boolean; output: string };
  'security.updateSignatures': () => { ok: boolean; output: string };
  'security.removeThreats': () => ElevatedResult;
  'security.firewall': () => FirewallProfile[];
  'security.setFirewall': (p: { profile: string; enabled: boolean }) => ElevatedResult;
  'security.ports': () => ListeningPort[];
  'security.processAudit': () => AuditItem[];
  'security.startup': () => AuditItem[];
  'security.fileReport': (p: { path: string }) => FileReport;
  'security.linkCheck': (p: { url: string }) => LinkReport;
  'security.sandbox': (p: { url?: string; folder?: string; networking?: boolean }) => Ok;
  'security.open': (p: { page: string }) => Ok;

  'bugs.scan': (p?: { days?: number }) => BugReport;
  'bugs.fixes': () => FixInfo[];
  'bugs.events': (p: { log: 'System' | 'Application' | 'Setup'; days?: number; minLevel?: 'error' | 'warning' | 'information'; limit?: number }) => EventLogEntry[];
  'bugs.fix': (p: { id: string; target?: string }) => ElevatedResult;

  'winupdates.apps': () => WingetUpgrade[];
  'winupdates.upgradeApp': (p: { id: string; reqId: string }) => { ok: boolean; output: string };
  'winupdates.windows': () => WindowsUpdateItem[];
  'winupdates.drivers': () => DriverInfo[];
  'winupdates.hotfixes': () => HotfixInfo[];
  'winupdates.open': (p: { page: 'check' | 'history' | 'advanced' | 'optional' | 'store' }) => Ok;

  'lab.status': () => LabStatus;
  'lab.enableFeature': (p: { feature: (typeof LAB_FEATURES)[number] }) => ElevatedResult;
  'lab.vms': (p?: { elevated?: boolean }) => { vms: VmInfo[]; error: string | null };
  'lab.createVm': (p: VmSpec) => ElevatedResult;
  'lab.vmAction': (p: { name: string; action: (typeof VM_ACTIONS)[number]; arg?: string }) => ElevatedResult;
  'lab.openManager': () => Ok;
  /** Opens a VM's console window (Virtual Machine Connection). */
  'lab.openConsole': (p: { name: string }) => Ok;

  'net.context': () => NetContext;
  'net.publicIp': () => { ip: string | null; isp: string | null; location: string | null };
  'net.ping': (p: { host: string; count?: number }) => PingResult;
  'net.traceroute': (p: { host: string; reqId: string }) => { target: string; hops: TraceHop[] };
  'net.scan': (p: { reqId: string; subnet?: string; label?: string }) => LanScan;
  'net.scans': () => Array<Omit<LanScan, 'devices'> & { count: number }>;
  'net.scanGet': (p: { id: string }) => LanScan;
  'net.scanDelete': (p: { id: string }) => Deleted;
  'net.compare': (p: { a: string; b: string }) => LanScanCompare;

  /** FBRX VPN: tunnels to FBRX Gates (home from anywhere). */
  'vpn.status': () => VpnStatus;
  /** Keeps a gate's device settings: the text of the file DNS & VPN → Add a device gives, or the file itself. */
  'vpn.add': (p: { name: string; settings?: string; path?: string }) => VpnProfile;
  'vpn.remove': (p: { id: string }) => { removed: boolean };
  'vpn.connect': (p: { id: string }) => VpnStatus;
  'vpn.disconnect': () => VpnStatus;
  /** Installs the system's VPN tools when they are missing. */
  'vpn.install': () => VpnStatus;
  /** Pings the gate and the paired FBRX computers behind the tunnel, and asks those over FBRX Mesh. */
  'vpn.check': () => VpnCheck;
  'net.exportCsv': (p: { id: string; path: string }) => { path: string; rows: number };
  'net.speedTest': (p: { reqId: string }) => SpeedTestResult;
  'net.speedHistory': () => SpeedTestResult[];

  /**
   * A quick answer from the default model with no tools (it cannot change anything): for side panels that explain
   * code, logs or processes. Text streams as `ai.quick` events with the same reqId.
   */
  'ai.quick': (p: { reqId: string; prompt: string; context?: string; history?: Array<{ role: 'user' | 'assistant'; content: string }> }) => { answer: string; model: string };
  'ai.quickCancel': (p: { reqId: string }) => Ok;

  'events.logs': () => EventLogInfo[];
  'events.query': (p: EventQuery) => { entries: EventLogEntry[]; note: string | null };

  'codelab.list': () => CodeFile[];
  'codelab.read': (p: { name: string }) => { name: string; content: string };
  'codelab.save': (p: { name: string; content: string }) => CodeFile;
  'codelab.delete': (p: { name: string }) => Ok;
  'codelab.folder': () => { path: string };
  'codelab.editors': () => { vscode: boolean; ise: boolean; sandbox: boolean };
  /** Opens a file from the code lab in VS Code, PowerShell ISE, Notepad, or shows its folder. */
  'codelab.open': (p: { name: string; app: 'vscode' | 'ise' | 'notepad' | 'folder' }) => Ok;
  /** Runs a PowerShell or batch file inside Windows Sandbox: a throw-away Windows with no network and the code lab folder read-only. */
  'codelab.sandbox': (p: { name: string }) => Ok;

  // ------------------------------------------------------------------------------------------- voice
  /** Speech recognition models and whether they are on this computer. */
  'voice.models': () => VoiceModelStatus[];
  /** Downloads a model (progress arrives as voice.download events). */
  'voice.install': (p: { model: VoiceDownloadId }) => Ok;
  'voice.remove': (p: { model: VoiceDownloadId }) => Ok;
  'voice.cancel': () => Ok;

  'migrate.engines': () => MigrateEngineInfo[];
  /** The exact command a request would run, and warnings about it, without running anything. */
  'migrate.plan': (p: MigrateRequest) => { command: string; warnings: string[] };
  'migrate.start': (p: MigrateRequest) => { jobId: string; command: string };
  'migrate.cancel': (p: { jobId: string }) => Ok;
  'migrate.jobs': () => MigrateJob[];
  'net.wifi': () => WifiInfo;
  'net.wifiChannels': () => WifiChannelReport;
  'net.bluetooth': () => { adapters: string[]; devices: BluetoothDevice[] };
  'net.printers': () => PrinterInfo[];
  'net.printerAction': (p: { name: string; action: (typeof PRINTER_ACTIONS)[number] }) => Ok;
  'net.dns': (p: { name: string }) => DnsTest;
  /** This PC: model, serial, processor, memory modules, drives, graphics, screens, adapters, battery. */
  'pc.inventory': (p: { fresh?: boolean }) => SystemInventory;
  /** This PC → Devices (Pro and up). */
  'pc.deviceReport': (p: { fresh?: boolean }) => DeviceReport;
  /** Safely ejects an external drive from the Devices list (the person at the computer, Pro and up). */
  'pc.ejectDrive': (p: { device: string }) => { message: string };
  /** A quick read and write speed test of an external drive from the Devices list (the person at the computer, Pro). */
  'pc.driveSpeed': (p: { device: string }) => DriveSpeed;
  /** The external screens' brightness, contrast and input, over DDC/CI (Pro and up). */
  'pc.monitorControls': () => MonitorControls;
  /** Sets one of them (the person at the computer, Pro and up). */
  'pc.setMonitor': (p: { id: string; feature: MonitorFeature; value: number }) => { ok: true };
  'pc.xrdpStatus': () => XrdpStatus;
  'pc.setXrdp': (p: { on: boolean }) => XrdpStatus;
  'net.diagnose': (p: { target?: string }) => StackReport;
  /** How this computer opens remote desktop (RDP) and screen sharing (VNC). */
  'remote.viewers': () => RemoteViewer[];
  /** Opens one in this computer's viewer (which asks for the password); it is saved with the connections. */
  'remote.open': (p: { protocol: RemoteProtocol; host: string; port?: number; username?: string; label?: string }) => { viewer: string; bookmark: ConsoleBookmark };
  /**
   * FBRX View: a remote desktop drawn in the window. A ticket for the app's proxy, and the login to use: the one given,
   * or the one saved in the vault. The person at the computer only: never the AI.
   */
  'view.open': (p: { protocol: RemoteProtocol; host: string; port?: number; username?: string; password?: string; label?: string }) => ViewOpen;
  /** FBRX View's window: the connection FBRX Endpoint or FBRX Digger handed over since it last asked, if any. */
  'view.pending': () => ViewRequest | null;
  /** FBRX View's quick commands: saved commands typed into a console with one click (without Enter). */
  'view.snippets': () => ViewSnippet[];
  'view.saveSnippet': (p: { id?: string; name: string; text: string }) => ViewSnippet[];
  'view.removeSnippet': (p: { id: string }) => ViewSnippet[];
  /** FBRX View: saved connections from a Remote Desktop file (.rdp) or a Remote Desktop Manager export (base64). */
  'view.import': (p: { fileName: string; data: string }) => { added: number; skipped: number; bookmarks: ConsoleBookmark[] };
  /** FBRX View: remembers a remote desktop login that worked (encrypted in the vault). */
  'view.saveLogin': (p: { protocol: RemoteProtocol; host: string; port: number; username?: string; password: string }) => Ok;
  /** FBRX View: files sent to a remote desktop, for the audit log (refused when the organization turned files off). */
  'view.filesSent': (p: { host: string; port: number; files: Array<{ name: string; bytes: number }> }) => Ok;
  'net.port': (p: { host: string; port: number }) => { open: boolean; ms: number | null };
  'net.adapters': () => NetAdapter[];
  'net.setIp': (p: { alias: string; mode: 'dhcp' | 'static' | 'secondary' | 'removeSecondary'; ip?: string; prefix?: number | string; gateway?: string; dns?: string[] }) => ElevatedResult;
  'net.ssh': (p: { host: string; user?: string; port?: number }) => Ok;
  'net.vendorInfo': () => VendorDbInfo;
  'net.vendorUpdate': () => VendorDbInfo;
  'net.macLookup': (p: { mac: string }) => MacLookup;
  // Help desk (a computer in an organization): tickets to IT through FBRX Command.
  'helpdesk.status': () => HelpdeskStatus;
  'helpdesk.tickets': (p: { scope: HelpdeskScope; state?: 'open' | 'closed' | 'all' }) => TicketSummary[];
  'helpdesk.ticket': (p: { id: string }) => TicketDetail;
  'helpdesk.create': (p: { subject: string; body: string; category?: TicketCategory; priority?: TicketPriority; attachDiagnostics?: boolean }) => TicketDetail;
  'helpdesk.reply': (p: { id: string; body: string }) => TicketDetail;
  'helpdesk.update': (p: { id: string; status?: TicketStatus; priority?: TicketPriority; assignToMe?: boolean }) => TicketDetail;
  /** A receiver works on the asker's computer: diagnostics, a question for its AI, or a command. */
  'helpdesk.assist': (p: { ticketId: string; action: AssistAction; text?: string }) => AssistJob;
  /** Requests made from this computer for a ticket, newest first. */
  'helpdesk.assistJobs': (p: { ticketId: string }) => AssistJob[];
  /** What this computer is: its edition, organization kind and who uses it. */
  'edition.status': () => EditionStatus;
  /** Settings → Edition: anything up to what this computer may run (the person only). */
  'edition.choose': (p: { tier: Tier }) => EditionStatus;
  /** Starts this computer's free Pro trial and turns Pro on (once; the person only). */
  'edition.startTrial': () => EditionStatus;
  /** The Essentials walkthrough was finished or skipped; false shows it again (the person only). */
  'edition.tourDone': (p: { done: boolean }) => EditionStatus;
  'presenter.status': () => PresenterStatus;
  /** Turn presenter-safe mode on or off now (off also snoozes the automatic switch until the screen is unplugged). */
  'presenter.set': (p: { on: boolean }) => PresenterStatus;
  // Network environments (Endpoint Ultra): the UniFi console that runs the whole network.
  'netenv.list': () => NetEnvironment[];
  'netenv.probe': (p: { url: string; apiKey?: string; id?: string; fingerprint?: string | null }) => NetEnvProbe;
  'netenv.save': (p: NetEnvInput) => NetEnvironment;
  'netenv.remove': (p: { id: string }) => Deleted;
  'netenv.overview': (p: { id: string; siteId?: string }) => NetEnvOverview;
  'netenv.deviceStats': (p: { id: string; deviceId: string; siteId?: string }) => NetEnvDeviceStats & { device: NetEnvDevice | null };
  'netenv.deviceAction': (p: { id: string; deviceId: string; action: NetEnvDeviceAction; siteId?: string }) => Ok;
  'netenv.vouchers': (p: { id: string; siteId?: string }) => NetEnvVoucher[];
  'netenv.createVouchers': (p: { id: string; name: string; count?: number; timeLimitMinutes: number; guestLimit?: number; siteId?: string }) => NetEnvVoucher[];
  // Calendar: the FBRX calendar on this computer, with Outlook / Microsoft 365 accounts and calendar links beside it.
  'calendar.status': () => CalendarStatus;
  /** Events between two times (ISO), across the accounts that are turned on. */
  'calendar.events': (p: { from: string; to: string; accountId?: string }) => CalendarEvent[];
  /** Add a calendar link (an iCalendar address; webcal:// works too). */
  'calendar.addLink': (p: { name: string; url: string; color?: string }) => CalendarAccount;
  /** Start signing in to Outlook / Microsoft 365: open the returned address in the browser. */
  'calendar.signIn': () => CalendarSignIn;
  'calendar.cancelSignIn': () => Ok;
  'calendar.update': (p: { id: string; name?: string; color?: string; enabled?: boolean; calendars?: Array<{ id: string; enabled: boolean }> }) => CalendarAccount;
  'calendar.remove': (p: { id: string }) => Deleted;
  /** Fetch now (one account, or all of them). */
  'calendar.sync': (p?: { id?: string }) => CalendarStatus;
  /** Adds an event: to the FBRX calendar, or to the Outlook calendar named. */
  'calendar.create': (p: NewCalendarEvent) => CalendarEvent;
  /** Changes an FBRX calendar event (every occurrence, when it repeats). */
  'calendar.edit': (p: CalendarEventPatch) => CalendarEvent;
  /** Deletes an event (an FBRX event's every occurrence, when it repeats). */
  'calendar.delete': (p: { accountId: string; id: string }) => Deleted;
  // FBRX Time: an image of the whole computer.
  'imageBackup.status': () => ImageBackupStatus;
  /** Sets it up or changes it (asks for administrator once). password: for a network folder; null: none; left out: keep the saved one. */
  'imageBackup.configure': (p: ImageBackupConfig & { password?: string | null }) => ImageBackupStatus;
  'imageBackup.run': () => ImageBackupStatus;
  'imageBackup.remove': () => ImageBackupStatus;
  // Antivirus: what protects this computer, and FBRX Shield.
  'protection.status': (p?: { refresh?: boolean }) => ProtectionStatus;
  /** "auto", "shield", "defender" or "product:<id>". */
  'protection.setProvider': (p: { provider: string }) => ProtectionStatus;
  /** Starts a scan with the active antivirus, or with FBRX Shield for a second opinion. */
  'protection.scan': (p: { type: ScanType; path?: string; engine?: 'active' | 'shield' }) => ScanJob;
  'protection.cancelScan': () => Ok;
  /** The scan running now, or the last one. */
  'protection.job': () => ScanJob | null;
  'shield.detections': (p?: { limit?: number }) => ShieldDetection[];
  'shield.act': (p: { id: string; action: 'quarantine' | 'restore' | 'delete' | 'allow' }) => ShieldDetection;
  /** Trusts the findings picked, or every suspicious one still waiting (in one folder, if named). Never malware in bulk. */
  'shield.allowMany': (p: { ids?: string[]; folder?: string }) => { allowed: number };
  /** Looks at the findings still waiting again with today's rules, and clears the ones it no longer flags. */
  'shield.recheck': () => { cleared: number; gone: number };
  'shield.updateSignatures': () => { added: number; total: number };
  /** Adds fingerprints from a text file (one SHA-256 per line). */
  'shield.importSignatures': (p: { path: string }) => { added: number; total: number };
  'shield.check': (p: { path: string }) => { verdict: ShieldVerdict | null; sha256: string | null; detection: ShieldDetection | null };

  'console.connect': (p: ConsoleConnectInput) => ConsoleConnectResult;
  'console.write': (p: { id: string; data: string }) => Ok;
  /** FBRX View's Files (SSH consoles, over SFTP): a folder over there, from the home folder when no path is given. */
  'console.files.list': (p: { id: string; path?: string }) => RemoteListing;
  /** Saves a file from over there in Downloads → FBRX View. */
  'console.files.download': (p: { id: string; path: string }) => { saved: string };
  /** Sends a file from here (picked by the person) into a folder over there. */
  'console.files.upload': (p: { id: string; localPath: string; dir: string }) => { path: string };
  'console.files.mkdir': (p: { id: string; path: string }) => Ok;
  /** Removes a file, or an empty folder (never a folder with things in it). */
  'console.files.remove': (p: { id: string; path: string }) => Ok;
  'console.resize': (p: { id: string; cols: number; rows: number }) => Ok;
  'console.close': (p: { id: string }) => Ok;
  'console.list': () => ConsoleSession[];
  'console.transcript': (p: { id: string }) => { text: string };
  'console.logins': () => ConsoleLogin[];
  /** Saved connections, most recently used first. */
  'console.bookmarks': () => ConsoleBookmark[];
  /** Adds a device to Saved connections, or changes one (id). */
  'console.saveBookmark': (p: { id?: string; label?: string; host: string; port?: number; protocol: ConnectionProtocol; username?: string | null; profileId?: string | null; notes?: string }) => ConsoleBookmark;
  /** Removes one; forgetPassword also deletes its saved password. */
  'console.removeBookmark': (p: { id: string; forgetPassword?: boolean }) => Ok;
  'console.forgetLogin': (p: { host: string; port: number; username: string }) => Ok;
  'console.forgetHostKey': (p: { host: string; port: number }) => Ok;

  'fun.trophies': () => TrophyState;
  'fun.unlock': (p: { id: string }) => { unlocked: boolean; golden: boolean };

  'ai.hardStop': () => { cancelledRuns: number; deniedApprovals: number };
  'ai.resume': () => Ok;

  'cli.exec': (p: { session: string; line: string }) => CliResult;
  'cli.complete': (p: { session: string; line: string }) => { completions: string[] };

  'aicoord.test': (p: { appId: string }) => { ok: boolean; message: string; tools: number; durationMs: number };

  'mesh.status': () => MeshStatus;
  'mesh.setEnabled': (p: { enabled: boolean }) => MeshStatus;
  'mesh.startPairing': () => MeshPairing;
  'mesh.cancelPairing': () => MeshStatus;
  'mesh.pair': (p: { code: string; host: string }) => MeshDevice;
  'mesh.removeDevice': (p: { id: string }) => MeshStatus;
  'mesh.setPermissions': (p: { id: string; permissions: Partial<MeshPermissions> }) => MeshDevice;
  'mesh.rename': (p: { name: string }) => MeshStatus;
  'mesh.peerInfo': (p: { id: string }) => unknown;
  'mesh.ask': (p: { id: string; prompt: string; reqId: string }) => MeshJob;
  /** To one paired device (`to`), or to every one allowed to chat. */
  'mesh.message': (p: { text: string; to?: string }) => { delivered: number; total: number; message: MeshMessage };
  /** FBRX Sync: the paired computers and how each last synced. */
  'sync.peers': () => SyncPeer[];
  /** FBRX Sync: syncs now with one paired computer (both must allow it), straight between the two. */
  'sync.now': (p: { id: string }) => SyncResult;
  'mesh.messages': (p?: { conversation?: string }) => MeshMessage[];

  /** Messages: your mesh and your organization in one list of conversations. */
  'messages.overview': () => MessagesOverview;
  'messages.unread': () => { unread: number };
  /** Every computer in the organization, to start a conversation with one. */
  'messages.directory': () => Array<{ id: string; title: string; subtitle: string; online: boolean }>;
  'messages.thread': (p: { id: string; before?: string; limit?: number }) => ThreadMessage[];
  'messages.send': (p: { id: string; text: string }) => ThreadMessage;
  'messages.resend': (p: { messageId: string }) => ThreadMessage;
  'messages.read': (p: { id: string }) => Ok;
  /** The conversation on screen (null when Messages is closed or the window hidden): no pop-ups for it. */
  'messages.focus': (p: { id: string | null }) => Ok;
  'mesh.action': (p: { id: string; action: (typeof MESH_ACTIONS)[number]; text?: string }) => Ok;
  /** Paired computers that could help right now, best first. */
  'mesh.assist.helpers': () => AssistOffer[];
  /** Help asked from here and help given here, newest first. */
  'mesh.assist.sessions': () => AssistSession[];
  /** Hands work to other computers' AI ("any": the best helper). */
  'mesh.assist.send': (p: { peerIds: string[] | 'any'; goal: string; priority?: AssistPriority; tools?: AssistTools }) => AssistSession[];
  /** Asks the same helper a follow-up in the same conversation. */
  'mesh.assist.followUp': (p: { sessionId: string; text: string }) => AssistSession;
  'mesh.assist.cancel': (p: { sessionId: string }) => AssistSession;
  /** Help given here: what runs and what waits, for its administrators. */
  'mesh.assist.queue': () => AssistQueue;
  /** An administrator stops a request (whoever asked), runs it next, or changes its priority. */
  'mesh.assist.manage': (p: { sessionId: string; action: 'cancel' | 'front' | 'priority'; priority?: AssistPriority }) => AssistSession;
  /** Pauses the queue (what runs goes on) or lets it go on. */
  'mesh.assist.pause': (p: { paused: boolean }) => AssistQueue;
  /** The log of requests, newest first, by computer, person, status, words and time. */
  'mesh.assist.log': (p: AssistLogQuery) => AssistLogEntry[];
  /** What each computer, or each person, asked for. */
  'mesh.assist.tally': (p: { by: 'device' | 'person'; direction?: 'in' | 'out'; since?: string }) => AssistTally[];
  /** The FBRX Server installer ISO, bundle and guides carried by this copy of FBRX. */
  'server.resources': () => ServerResourcesInfo;
  /** Recomputes a resource's SHA-256 and compares it with the one recorded at build time. */
  'server.verify': (p: { name: string }) => { ok: boolean; sha256: string; expected: string | null };
  /** Copies a resource to Downloads. */
  'server.copy': (p: { name: string }) => { path: string };
  'server.readDoc': (p: { name: string }) => { text: string };
  'server.saved': () => { servers: SavedServer[]; suggestions: ServerSuggestion[] };
  /** Adds or changes a saved server. "address" may be a host, host:port or a whole URL. */
  'server.save': (p: { id?: string; name?: string; address: string; port?: number; notes?: string }) => SavedServer;
  'server.remove': (p: { id: string }) => { ok: true };
  'server.check': (p: { id: string }) => ServerCheck;
  /** Trusts the certificate a saved server presents (compared with `fbrx-server fingerprint` on the server). */
  'server.trust': (p: { id: string; fingerprint: string }) => SavedServer;
  /** Lets Fabrix look at the server: an administrator signs in once; the server gives FBRX read-only access. */
  'server.fabrixConnect': (p: { id: string; username: string; password: string }) => SavedServer;
  'server.fabrixDisconnect': (p: { id: string }) => SavedServer;
  /**
   * Asks a paired computer to see its screen (or use it): it says yes there, unless it lets this one in without asking.
   */
  'screen.connect': (p: { peerId: string; mode: RemoteMode }) => RemoteSession;
  'screen.session': (p: { peerId: string; id: string }) => RemoteSession;
  /** The newest picture of that screen, or null when it has not changed since `after`. */
  'screen.frame': (p: { peerId: string; id: string; after?: number; display?: number; maxWidth?: number }) => RemoteFrame | null;
  'screen.input': (p: { peerId: string; id: string; events: RemoteInput[] }) => { ok: true };
  'screen.end': (p: { peerId: string; id: string }) => RemoteSession;
  /** Someone seeing this computer's screen now, and stopping them. */
  'screen.here': () => RemoteSession | null;
  'screen.stopHere': () => { ok: true };
  /** This computer in an FBRX directory (FBRX Server's directory role). */
  'directory.status': () => DirectoryMembership;
  /** Joins through a saved server with a join code from its console (Directory). */
  'directory.join': (p: { serverId: string; code: string }) => DirectoryMembership;
  /** Looks for changes now. */
  'directory.sync': () => DirectoryMembership;
  /** Applies the changes through the system's administrator prompt. */
  'directory.apply': () => DirectoryMembership;
  /** Leaves the directory; the accounts on this computer stay as they are. */
  'directory.leave': () => DirectoryMembership;
  /** What the server sees of the network now: FBRX Gate and FBRX MiniDome (for troubleshooting). */
  'server.networkReport': (p: { id?: string }) => ServerNetworkReport;
  'server.opened': (p: { id: string }) => { ok: true };
  /** Prefer Mesh: this computer's mesh networks, their MTU, and whether mesh traffic is marked for priority. */
  'mesh.network.status': () => MeshNetworkStatus;
  /** Which address each paired computer is reached on, the round trip, and (jumbo frames on) whether 9000-byte packets get through. */
  'mesh.network.test': (p?: { peerId?: string }) => MeshPathTest[];
  /** Marks (or stops marking) mesh traffic with the traffic class; needs administrator rights. */
  'mesh.network.applyQos': (p?: { remove?: boolean }) => MeshNetworkStatus;
  /** Paired FBRX computers with their addresses, and their protection where they allow it (FBRX MiniDome's device list). */
  'mesh.network.computers': () => MeshNetworkComputer[];
  /** Tells the paired computer at this address what FBRX MiniDome saw coming from it (when it allows Network protection). */
  'mesh.network.notify': (p: { address: string; finding: MeshNetworkFinding }) => { delivered: string | null };

  'aicoord.detect': () => AiAppInfo[];
  'aicoord.bridge': () => McpBridgeInfo;
  'aicoord.install': (p: { appId: string }) => { ok: boolean; path: string | null; message: string };
  'aicoord.remove': (p: { appId: string }) => { ok: boolean; message: string };
  'aicoord.launch': (p: { appId: string }) => { ok: boolean; message: string };
  'aicoord.consult': (p: { providerId: string; prompt: string; model?: string }) => { answer: string; providerId: string; model: string };
  /** Claude Code on this computer, usable for second opinions without an API key. */
  'aicoord.claudeCode': () => { available: boolean };
  /** Hermes Agent's setup on this computer (a profile of it), to take over: null when it has none here. */
  'aicoord.setup': (p?: { profile?: string }) => AgentSetupPreview | null;
  /** Brings what the person chose of it into FBRX OS: personality, memories, skills, MCP servers. */
  'aicoord.adopt': (p: AgentAdoptChoice) => AgentAdoptResult;
}

export interface ExtEvents {
  'workspace.changed': { kind: 'notes' | 'tasks' | 'projects' | 'snippets' };
  'sysinfo.live': SystemLive;
  'terminal.output': { sessionId: string; stream: 'out' | 'err'; text: string };
  'terminal.exit': { sessionId: string; code: number | null };
  'console.data': { id: string; data: string };
  'console.files.progress': { id: string; name: string; done: number; total: number; direction: 'download' | 'upload' };
  'console.changed': ConsoleSession;
  'fun.trophy': { id: string; name: string; at: string; golden: boolean };
  'ai.halted': { halted: boolean; at: string | null; by: string | null };
  'alerts.new': AlertItem;
  /** Unread counts after any inbox change (new, read, deleted). */
  'alerts.changed': { unread: number; critical: number };
  'net.event': NetEvent;
  'netenv.changed': NetEnvironment[];
  'calendar.changed': CalendarChange;
  'protection.changed': { state: ProtectionState };
  'protection.scan': ScanJob;
  'shield.detected': ShieldDetection;
  'presenter.changed': PresenterStatus;
  'helpdesk.changed': { ticketId: string; number: number; reason: 'created' | 'message' | 'updated'; subject: string };
  'helpdesk.assist': AssistJob;
  'migrate.event': MigrateEvent;
  'ai.quick': { reqId: string; delta: string };
  'voice.download': { model: VoiceDownloadId; received: number; total: number; done: boolean; error: string | null };
  'winupdates.event': { reqId: string; line: string };
  'mesh.changed': MeshStatus;
  'sync.done': SyncResult;
  'mesh.message': MeshMessage;
  'messages.changed': { threadId: string | null; message?: ThreadMessage; unread: number };
  'mesh.job': { reqId: string; job: MeshJob };
  'mesh.assist': AssistSession;
  'vpn.changed': { at: string };
}

/** Methods only a person at the workstation (never the Local API, a remote command or a mesh peer) may call. */
export const EXT_USER_ONLY: readonly (keyof ExtMethods)[] = [
  'view.open',
  'console.files.list',
  'console.files.download',
  'console.files.upload',
  'console.files.mkdir',
  'console.files.remove',
  'view.saveLogin',
  'view.filesSent',
  'view.import',
  'view.saveSnippet',
  'view.removeSnippet',
  'alerts.acknowledge',
  'pc.ejectDrive',
  'pc.driveSpeed',
  'pc.setMonitor',
  'pc.setXrdp',
  'vpn.add',
  'vpn.remove',
  'vpn.connect',
  'vpn.disconnect',
  'vpn.install',
  'edition.choose',
  'edition.startTrial',
  'edition.tourDone',
  'server.copy',
  'server.saved',
  'server.save',
  'server.remove',
  'server.check',
  'server.trust',
  'server.fabrixConnect',
  'server.fabrixDisconnect',
  'screen.connect',
  'screen.session',
  'screen.frame',
  'screen.input',
  'screen.end',
  'screen.stopHere',
  'directory.join',
  'directory.apply',
  'directory.leave',
  'server.opened',
  'helpdesk.assist',
  // Who asked what, and stopping or reordering it: for the people who run this computer, not its agent or plugins.
  'mesh.assist.queue',
  'mesh.assist.manage',
  'mesh.assist.pause',
  'mesh.assist.log',
  'mesh.assist.tally',
  'mesh.network.applyQos',
  'processes.kill',
  'files.write',
  'files.open',
  'terminal.run',
  'terminal.kill',
  'spotlight.run',
  'storage.cleanTemp',
  'storage.clearHog',
  'files.trash',
  'storage.emptyRecycleBin',
  'storage.maintenance',
  'security.setDefenderPref',
  'security.exclusion',
  'security.removeThreats',
  'security.setFirewall',
  'security.sandbox',
  'security.open',
  'bugs.fix',
  'winupdates.upgradeApp',
  'winupdates.open',
  'lab.enableFeature',
  'lab.createVm',
  'lab.vmAction',
  'lab.openManager',
  'lab.openConsole',
  'migrate.plan',
  'ai.quick',
  'ai.quickCancel',
  'codelab.list',
  'codelab.read',
  'codelab.save',
  'codelab.delete',
  'codelab.folder',
  'codelab.open',
  'codelab.sandbox',
  'voice.install',
  'voice.remove',
  'voice.cancel',
  'migrate.start',
  'migrate.cancel',
  'net.setIp',
  'net.printerAction',
  'net.exportCsv',
  'net.ssh',
  'net.vendorUpdate',
  'helpdesk.create',
  'helpdesk.reply',
  'helpdesk.update',
  'netenv.probe',
  'netenv.save',
  'netenv.remove',
  'netenv.deviceAction',
  'netenv.createVouchers',
  'imageBackup.configure',
  'imageBackup.run',
  'imageBackup.remove',
  'protection.setProvider',
  'protection.scan',
  'protection.cancelScan',
  'shield.act',
  'shield.allowMany',
  'shield.recheck',
  'shield.updateSignatures',
  'shield.importSignatures',
  'shield.check',
  'calendar.events',
  'calendar.addLink',
  'calendar.signIn',
  'calendar.cancelSignIn',
  'calendar.update',
  'calendar.remove',
  'calendar.sync',
  'calendar.create',
  'calendar.edit',
  'calendar.delete',
  'console.connect',
  'console.write',
  'console.resize',
  'console.close',
  'console.list',
  'console.transcript',
  'console.logins',
  'console.forgetLogin',
  'console.forgetHostKey',
  'console.bookmarks',
  'console.saveBookmark',
  'console.removeBookmark',
  'fun.unlock',
  'ai.resume',
  'cli.exec',
  'cli.complete',
  'aicoord.test',
  'mesh.setEnabled',
  'mesh.startPairing',
  'mesh.pair',
  'mesh.removeDevice',
  'mesh.setPermissions',
  'mesh.rename',
  'mesh.action',
  // FBRX Sync runs only when the person at the computer starts it.
  'sync.now',
  'aicoord.install',
  'aicoord.remove',
  'aicoord.launch',
];
