/**
 * The FBRX OS core API contract.
 *
 * One surface, many transports: the Electron renderer reaches it over IPC, local automations over the
 * authenticated Local API (HTTP + WebSocket), and the fleet agent maps remote commands onto it. Every
 * method is validated and audited by the core before it runs.
 */
import type { ViewRequest } from './view';
import type { LicenseStatus } from './license';
import type { AppId, AppStatus } from './apps';
import type { AgentComputers, ChatServerAgents } from './virtual';
import type { CliAgentStatus } from './cli-agents';
import type { AccountDevice, AccountStatus, InvitationPreview, LocalAccountStatus } from './accounts';
import type { CloudAiUsage, PromoRedeemed } from './cloud-ai';
import type { AttachmentInfo } from './attachments';
import type { Automation, AutomationInput, AutomationRun } from './automations';
import type { ScreenSnapshot } from './snapshots';
import type { Login, LoginInput, LoginSummary } from './passwords';
import type { CreatedFile } from './creations';
import type { SupportStatus } from './support';
import type { Bookmark, BrowserCheck, BrowserState, HistoryEntry } from './browser';
import type { MemoryCategory, MemoryEntry, MemoryStatus } from './memory';
import type { Skill } from './skills';
import type { ToolkitAction, ToolkitCommands, ToolkitInput, ToolkitSystem } from './toolkit';
import type { PersonaInfo, PersonalityStatus, SetupUse } from './personality';
import type { Policy, PolicyAction, PolicyRule, RiskLevel } from './policy';
import type { ThinkingBudget, ThinkingLevel } from './thinking';
import type { ExtEvents, ExtMethods } from './ext';
import type { Settings } from './settings';
import type { UpdateChannel } from './constants';
import type { ReleaseCheck } from './release';
import type { EditionStatus, Vertical } from './editions';
import type { BackupChoice, ChatAgentCheck, LearningStatus } from './learning';

export type DeepPartial<T> = T extends (infer U)[] ? U[] : T extends object ? { [K in keyof T]?: DeepPartial<T[K]> } : T;

export type ServiceState = 'stopped' | 'starting' | 'running' | 'degraded' | 'failed' | 'disabled';

export interface ServiceStatus {
  name: string;
  title: string;
  description: string;
  state: ServiceState;
  message: string | null;
  startedAt: string | null;
  restarts: number;
  dependsOn: string[];
  critical: boolean;
}

/**
 * Why the vault is locked: "password" = it asks for the vault password at every start (by choice); "moved" = the key
 * is still protected by a keychain FBRX no longer uses (the Mac Keychain before 1.8.1) and can be brought over;
 * "keychain" = this computer's keychain could not open it (use the recovery passphrase); "manual" = locked by hand;
 * "keyring" = the key is in the desktop's keyring (Linux), which this start of FBRX cannot reach because it was started
 * outside the desktop session (by another app, a terminal or a remote session): opening FBRX from the desktop unlocks.
 */
export type VaultLockReason = 'password' | 'moved' | 'keychain' | 'manual' | 'keyring';

export interface VaultStatus {
  state: 'uninitialized' | 'locked' | 'unlocked';
  keychain: 'available' | 'unavailable';
  /** What protects the key on this computer: the operating system's keychain or FBRX's own key file. */
  keychainKind: 'os' | 'file' | 'env' | 'memory';
  secretCount: number;
  managedCount: number;
  /** Sign-ins in the password keeper. */
  loginCount: number;
  hasRecovery: boolean;
  lockReason: VaultLockReason | null;
  /** The vault asks for its password every time FBRX OS starts. */
  passwordOnStart: boolean;
  /** Name of the old keychain the key can be brought over from (when lockReason is "moved"). */
  movedFrom: string | null;
}

export const SECRET_KINDS = ['api-key', 'password', 'token', 'certificate', 'connection-string', 'note', 'other'] as const;
export type SecretKind = (typeof SECRET_KINDS)[number];

export interface SecretMeta {
  name: string;
  kind: SecretKind;
  description: string;
  tags: string[];
  managed: boolean;
  version: number;
  createdAt: string;
  updatedAt: string;
  lastAccessedAt: string | null;
}

export type ToolSource = 'builtin' | 'plugin' | 'connector';

export interface ToolInfo {
  name: string;
  title: string;
  description: string;
  source: ToolSource;
  sourceId: string | null;
  risk: RiskLevel;
  enabled: boolean;
  inputSchema: Record<string, unknown>;
  policyAction: PolicyAction;
}

export interface ToolInvokeResult {
  ok: boolean;
  output: string;
  data?: unknown;
  error?: string;
  durationMs: number;
}

export interface GuardianFinding {
  severity: 'info' | 'warning' | 'critical';
  code: string;
  message: string;
}

export type InvocationOrigin = 'agent' | 'user' | 'api' | 'remote' | 'scheduler';

export interface ApprovalRequest {
  id: string;
  runId: string | null;
  tool: string;
  toolTitle: string;
  risk: RiskLevel;
  input: unknown;
  reason: string;
  origin: InvocationOrigin;
  requestedAt: string;
  expiresAt: string;
  findings: GuardianFinding[];
  /**
   * Asked by an FBRX Server's agent, in a chat this computer runs there: the answer goes to the server, once (what it
   * may do without asking is the server's policy).
   */
  server?: string;
}

export interface AuditEntry {
  seq: number;
  ts: string;
  category: string;
  action: string;
  actor: string;
  target: string | null;
  outcome: 'success' | 'failure' | 'denied' | 'info';
  details: unknown;
  prevHash: string;
  hash: string;
}

export interface AuditQuery {
  limit?: number;
  beforeSeq?: number;
  category?: string;
  outcome?: AuditEntry['outcome'];
  search?: string;
}

export interface AuditVerifyResult {
  ok: boolean;
  checked: number;
  brokenAtSeq: number | null;
  message: string;
}

export interface AuditStats {
  total: number;
  last24h: number;
  denied24h: number;
  failures24h: number;
  byCategory: Record<string, number>;
}

// ---------------------------------------------------------------------------------------------- AI

export interface ToolCallRecord {
  id: string;
  name: string;
  input: unknown;
  status: 'pending' | 'awaiting-approval' | 'running' | 'succeeded' | 'failed' | 'denied';
  output?: string;
  error?: string;
  durationMs?: number;
  findings?: GuardianFinding[];
  /** Files the call made (documents, pictures), shown under it in the chat. */
  files?: CreatedFile[];
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'tool' | 'system';
  content: string;
  toolCalls?: ToolCallRecord[];
  toolCallId?: string;
  toolName?: string;
  createdAt: string;
  providerId?: string;
  model?: string;
  /** What the model said it was thinking before this answer (a summary, when the provider shares one). */
  thinking?: string;
  /** Files and images the person attached to this message. */
  attachments?: AttachmentInfo[];
}

export interface ConversationSummary {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  messageCount: number;
  providerId: string | null;
  model: string | null;
  origin: InvocationOrigin;
  /** Offline chats ask before the agent uses an internet tool for the first time. */
  offline: boolean;
  /** The project this chat belongs to (Projects), or null. */
  projectId: string | null;
}

export interface Conversation extends ConversationSummary {
  messages: ChatMessage[];
}

/** Hermes Agent, as an agent behind the chat. */
export interface HermesAgentStatus {
  found: boolean;
  path: string | null;
  version: string | null;
  error: string | null;
  /** This computer's edition has it (Ultra and up). */
  allowed: boolean;
}

/** An FBRX Server paired over FBRX Mesh that this computer's chats can run on (its agent, tools and memory). */
export interface ChatServer {
  /** Its id in FBRX Mesh. */
  id: string;
  name: string;
  online: boolean;
}

/** A conversation as the chat opens it: its messages, and what the agent is doing in it right now. */
export interface OpenConversation extends Conversation {
  /** The FBRX Server this chat runs on, or null: it runs on this computer. */
  server?: { id: string; name: string } | null;
  /** FBRX Server: the agent on its Agents tab that this chat is with (2.8.0). */
  agent?: { id: string; name: string } | null;
  run: RunActivity | null;
  /**
   * The last answer in this chat failed, and why (until the next message): for a chat that is read rather than
   * followed live (FBRX Server's console, phones), so the person is told.
   */
  failed?: { error: string; at: string } | null;
}

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
}

/** How full a conversation is for the agent that answers it (the gauge under the chat). */
/** What the AI is told on every request here (the system prompt), and the checks an audit wants of it. */
export interface EffectiveInstructions {
  offline: boolean;
  system: string;
  sha256: string;
  /** sha256 of FBRX's core principles (CORE_PRINCIPLES). */
  coreSha256: string;
  /** The system prompt starts with the core principles, whole. */
  coreFirstAndWhole: boolean;
  /** The persona as the AI reads it (personality.md, filtered and cut to its budget), or null. */
  persona: string | null;
  /** The tools the AI may use here (a small model on this computer is offered the ones a conversation is about). */
  tools: string[];
}

export interface ContextReading {
  /** What the agent holds, in tokens. */
  windowTokens: number;
  /** What the last request took: as the provider counted it, or as FBRX estimates it before one. */
  usedTokens: number;
  /** Older requests folded into a digest so the conversation fits. */
  folded: number;
  /** Counted by FBRX (about 2.5 characters a token), not by the provider. */
  estimated: boolean;
  /** This month's cloud AI against the monthly budget, when one is set and the agent is a cloud model. */
  month: { used: number; budget: number } | null;
}

/** AI use on this computer this month (the AI usage page). Only counts are kept, never what was said. */
export interface AiUsageReport {
  month: string;
  inputTokens: number;
  outputTokens: number;
  runs: number;
  /** What the monthly budget counts: cloud models' tokens, read and written. */
  cloudTokens: number;
  /** Settings → Agent → Monthly cloud AI budget, in tokens (0: none). */
  budget: number;
  models: Array<{ providerId: string; providerName: string; model: string; cloud: boolean; inputTokens: number; outputTokens: number; runs: number }>;
  /** Each day of the month so far. */
  days: Array<{ day: string; inputTokens: number; outputTokens: number }>;
  /** The agent chats use now: its model and what it holds. */
  agent: { providerName: string; model: string; cloud: boolean; windowTokens: number; maxOutputTokens: number; maxSteps: number } | null;
  /** The FBRX account's FBRX Cloud AI this month, when one is signed in. */
  cloudAi: CloudAiUsage | null;
}

/** "mesh": another computer's agent is taking over or being consulted (Mesh Assist). */
export type AgentPhase = 'model' | 'thinking' | 'writing' | 'tool' | 'approval' | 'reading' | 'mesh';

/**
 * Events of a run carry its sequence number (seq, from 1), so what someone saw of a run can be put together exactly
 * from its RunActivity and the events after it.
 */
export type AgentEvent = { seq?: number } & (
  | { type: 'run.started'; runId: string; conversationId: string; providerId: string; model: string }
  | { type: 'message.delta'; runId: string; conversationId: string; messageId: string; delta: string }
  | { type: 'thinking.delta'; runId: string; conversationId: string; messageId: string; delta: string }
  /** What the agent is doing right now (shown while it works). */
  | { type: 'run.progress'; runId: string; conversationId: string; step: number; maxSteps: number; phase: AgentPhase; detail: string; usage: TokenUsage; context?: ContextReading }
  | { type: 'message.completed'; runId: string; conversationId: string; message: ChatMessage }
  | { type: 'tool.updated'; runId: string; conversationId: string; messageId: string; call: ToolCallRecord }
  | { type: 'run.completed'; runId: string; conversationId: string; steps: number; usage: TokenUsage; context?: ContextReading }
  | { type: 'run.failed'; runId: string; conversationId: string; error: string }
  | { type: 'run.cancelled'; runId: string; conversationId: string }
  | { type: 'mode.changed'; runId: string | null; conversationId: string; offline: boolean }
);

/** One step of a run, as the activity panel lists it. */
export interface RunStep {
  phase: AgentPhase;
  detail: string;
  at: number;
}

/**
 * What a run is doing right now: its steps, its thinking and the answer it is writing. The core keeps one for each run
 * while it works (foldRunActivity over the run's events), so a chat opened in the middle of a run shows it too.
 */
export interface RunActivity {
  runId: string;
  conversationId: string;
  /** The sequence number of the last event in it. */
  seq: number;
  startedAt: number;
  /** The steps so far, the current one last. */
  steps: RunStep[];
  step: number;
  maxSteps: number;
  usage: TokenUsage;
  /** The thinking behind the reply being written (it starts over with each reply). */
  thinking: string;
  thinkingFor: string | null;
  /** The reply being written, until it is complete. */
  reply: { messageId: string; text: string } | null;
}

export interface ProviderStatus {
  id: string;
  type: string;
  name: string;
  enabled: boolean;
  cloud: boolean;
  available: boolean;
  blockedByPolicy: boolean;
  message: string | null;
  defaultModel: string | null;
}

export interface ModelInfo {
  id: string;
  name: string;
  providerId: string;
  sizeBytes?: number;
  contextLength?: number;
  /** Short description such as "7.6B · Q4_K_M · qwen2". */
  details?: string;
  /** Why the model cannot be used right now (for example Ollama is not running), or absent when it can. */
  unavailable?: string;
}

export interface RuntimeStatus {
  state: 'not-installed' | 'no-model' | 'stopped' | 'starting' | 'running' | 'failed' | 'disabled';
  binaryPath: string | null;
  modelId: string | null;
  modelFile: string | null;
  port: number;
  pid: number | null;
  endpoint: string | null;
  message: string | null;
  /** Why the last start failed, so the right fix can be offered (download again, update the runtime…). */
  problem?: 'gpu-memory' | 'memory' | 'damaged' | 'unsupported' | 'other' | null;
  /** The model's context window in tokens (on Auto, what this computer gives the current model). */
  contextSize?: number | null;
  contextAuto?: boolean;
  /** A model being closed (switching models, quitting, Stop), while it lets go of its memory. */
  closing?: RuntimeClosing | null;
}

/**
 * Closing the local model: asked to stop (stopping), stopped by force when it does not in time (forcing), and stuck
 * when even that does not end it (the app then offers a kill switch and what else to try).
 */
export interface RuntimeClosing {
  modelName: string;
  pid: number | null;
  startedAt: string;
  stage: 'stopping' | 'forcing' | 'stuck';
  /** When this stage began. */
  stageAt: string;
  /** How long it is given to stop by itself before it is stopped by force, then to end once forced. */
  graceMs: number;
  forceMs: number;
  /** Stop it now was asked: no waiting for it to finish. */
  forced: boolean;
  /** quit: FBRX OS is quitting and waits for it. */
  why: 'quit' | null;
}

/** The model a new computer starts with, ready before the first question (small and quick: about 1 GB). */
export const STARTER_MODEL_ID = 'qwen2.5-1.5b-instruct-q4km';

/** Getting the AI ready on a new computer: the built-in runtime and the starter model (ai.starter). */
export interface StarterAiStatus {
  /** not-needed: someone chose an AI already (another model, another provider). */
  state: 'idle' | 'preparing' | 'ready' | 'failed' | 'not-needed';
  step: 'runtime' | 'model' | 'starting' | null;
  receivedBytes: number;
  totalBytes: number;
  message: string | null;
  modelId: string;
  modelName: string;
}

export interface CatalogModel {
  id: string;
  name: string;
  family: string;
  parameters: string;
  quantization: string;
  sizeBytes: number;
  contextLength: number;
  url: string;
  sha256: string | null;
  license: string;
  description: string;
  /** "server": for FBRX Server or a workstation with a lot of memory (the hive other computers call on). */
  tier: 'small' | 'medium' | 'large' | 'server';
  toolCalling: boolean;
  /** A mixture of experts: only a few billion of its parameters work at a time, so it answers quickly on processors. */
  moe?: boolean;
  /**
   * On Hugging Face: the repository and quantization whose files (one, or several parts for a big model) are looked up
   * when it downloads, with their checksums. `url` is then the repository's page.
   */
  hf?: { repo: string; quant: string };
  /** Added by someone from Hugging Face (not one of FBRX's own): it can be taken off the list again. */
  added?: boolean;
}

/** What this computer offers a model: memory, and a graphics card the runtime can use. */
export interface RuntimeHardware {
  memoryBytes: number;
  freeMemoryBytes: number;
  cpus: number;
  /** The graphics cards found; the runtime uses one through Vulkan (Metal on a Mac). */
  gpus: Array<{ name: string; vramBytes: number }>;
  /** Which runtime build suits it. */
  variant: 'cpu' | 'vulkan' | 'metal';
}

export type ModelFit = 'gpu' | 'memory' | 'tight' | 'too-big';

/**
 * The graphics memory a model can use: every card the runtime can run models on (2 GB or more) added up, since
 * llama.cpp spreads a model over all of them. None without the graphics-card build.
 */
export function graphicsMemory(hw: Pick<RuntimeHardware, 'gpus' | 'variant'>): number {
  if (hw.variant !== 'vulkan') return 0;
  return hw.gpus.filter((g) => g.vramBytes >= 2 * 1024 ** 3).reduce((sum, g) => sum + g.vramBytes, 0);
}

/**
 * Whether a model runs well here: all of it on the graphics card, in memory on the processor (slower, fine for a
 * server doing background work), only just, or not at all. The model needs its file size plus room for its context.
 */
export function modelFit(sizeBytes: number, hw: Pick<RuntimeHardware, 'memoryBytes' | 'gpus' | 'variant'>): ModelFit {
  const need = sizeBytes * 1.1 + 1.5e9;
  if (hw.variant === 'metal' ? need <= hw.memoryBytes * 0.7 : need <= graphicsMemory(hw)) return 'gpu';
  // Leave the operating system (and, on a server, its virtual machines) a quarter.
  if (need <= hw.memoryBytes * 0.75) return 'memory';
  if (need <= hw.memoryBytes * 0.9) return 'tight';
  return 'too-big';
}

/** The biggest dense model that answers at a comfortable speed on processors alone (the 8B class). */
const DENSE_ON_PROCESSORS_MAX_BYTES = 6e9;
/** Room a server keeps on its disk after a model (virtual machines, backups, updates). */
const DISK_TO_SPARE_BYTES = 20e9;

/**
 * The model a server picks for itself: the biggest one its graphics card runs, or, when processors do better (no card,
 * or a small one), a mixture of experts first and then dense models up to the 8B class (bigger ones are slow without
 * a card). Only models that call tools and that leave the disk room to spare; null when none does.
 */
export function bestModelFor(catalog: CatalogModel[], hw: RuntimeHardware, diskFreeBytes: number): CatalogModel | null {
  const usable = catalog.filter((m) => m.toolCalling && m.sizeBytes + DISK_TO_SPARE_BYTES <= diskFreeBytes);
  const biggest = (list: CatalogModel[]) => list.reduce<CatalogModel | null>((a, m) => (!a || m.sizeBytes > a.sizeBytes ? m : a), null);
  const onCard = biggest(usable.filter((m) => modelFit(m.sizeBytes, hw) === 'gpu'));
  const inMemory = usable.filter((m) => modelFit(m.sizeBytes, hw) === 'memory');
  const onProcessors = biggest(inMemory.filter((m) => m.moe)) ?? biggest(inMemory.filter((m) => m.sizeBytes <= DENSE_ON_PROCESSORS_MAX_BYTES));
  return onCard && (!onProcessors || onCard.sizeBytes >= onProcessors.sizeBytes) ? onCard : onProcessors;
}

export interface InstalledModel {
  id: string;
  name: string;
  file: string;
  sizeBytes: number;
  installedAt: string;
  sha256: string | null;
  source: 'catalog' | 'imported';
  active: boolean;
}

export interface DownloadProgress {
  modelId: string;
  receivedBytes: number;
  totalBytes: number;
  state: 'downloading' | 'verifying' | 'completed' | 'failed' | 'cancelled';
  error?: string;
}

// ------------------------------------------------------------------------------- plugins/connectors

export interface PluginInfo {
  id: string;
  name: string;
  version: string;
  description: string;
  author: string;
  enabled: boolean;
  state: 'running' | 'stopped' | 'failed' | 'incompatible';
  error: string | null;
  permissions: string[];
  tools: string[];
  path: string;
  installedAt: string;
}

export const CONNECTOR_TYPES = ['rest', 'mcp-stdio', 'mcp-http', 'webhook', 'fbrx-peer'] as const;
export type ConnectorType = (typeof CONNECTOR_TYPES)[number];

export interface ConnectorInfo {
  id: string;
  name: string;
  type: ConnectorType;
  enabled: boolean;
  state: 'connected' | 'disconnected' | 'error' | 'idle';
  message: string | null;
  tools: string[];
  config: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface ConnectorInput {
  name: string;
  type: ConnectorType;
  enabled?: boolean;
  config: Record<string, unknown>;
}

export interface ConnectorTypeInfo {
  type: ConnectorType;
  title: string;
  description: string;
  fields: Array<{
    key: string;
    label: string;
    kind: 'text' | 'url' | 'secret-ref' | 'textarea' | 'select' | 'json' | 'boolean';
    required: boolean;
    placeholder?: string;
    options?: string[];
    help?: string;
  }>;
}

// -------------------------------------------------------------------------------- backup / restore

export interface SnapshotHeader {
  format: number;
  snapshotId: string;
  createdAt: string;
  label: string | null;
  appVersion: string;
  schemaVersion: number;
  deviceName: string;
  hostname: string;
  platform: string;
  deviceId: string | null;
  includesModels: boolean;
  encryption: { cipher: 'aes-256-gcm'; kdf: 'scrypt'; N: number; r: number; p: number; salt: string; iv: string };
}

export interface SnapshotInfo {
  file: string;
  name: string;
  sizeBytes: number;
  header: SnapshotHeader | null;
  error: string | null;
}

export interface RestoreRequest {
  file: string;
  passphrase: string;
  /**
   * `migrate`: this machine becomes the same device (fleet identity moves with the snapshot).
   * `clone`: everything is restored except fleet identity; the machine enrolls as a new device.
   */
  mode: 'migrate' | 'clone';
}

// ------------------------------------------------------------------------------------ fleet/updates

export interface FleetStatus {
  state: 'unenrolled' | 'connecting' | 'online' | 'offline' | 'error';
  serverUrl: string | null;
  deviceId: string | null;
  tenantId: string | null;
  tenantName: string | null;
  groupName: string | null;
  configVersion: number;
  lastSyncAt: string | null;
  lastHeartbeatAt: string | null;
  message: string | null;
  lockedSettings: string[];
  policyManaged: boolean;
  managedSecrets: number;
  /** FBRX Command's certificate fingerprint this computer trusts, when FBRX Command uses its own certificate. */
  serverFingerprint: string | null;
}

/** What a computer sees of an FBRX Command address before joining it. */
export interface FleetProbe {
  /** The address as it will be used (https://host:port). */
  serverUrl: string;
  /** http:// on this same computer (no certificate involved). */
  local: boolean;
  /** The certificate it presents; trusted = the system already vouches for it, otherwise its fingerprint must be trusted. */
  certificate: { fingerprint: string; subject: string; issuer: string; validTo: string; trusted: boolean } | null;
}

export interface UpdateStatus {
  state: 'idle' | 'checking' | 'available' | 'not-available' | 'downloading' | 'downloaded' | 'error' | 'unsupported';
  currentVersion: string;
  availableVersion: string | null;
  progressPct: number | null;
  channel: UpdateChannel;
  feedUrl: string | null;
  message: string | null;
}

export interface LocalApiInfo {
  enabled: boolean;
  running: boolean;
  port: number;
  url: string;
  token: string | null;
  /** Switched on but not running: why, in words (the vault is locked, the port is taken…). */
  problem?: string | null;
  /** It waits for the vault: the Vault page unlocks it. */
  waitsForVault?: boolean;
}

export interface EffectiveSettings {
  settings: Settings;
  locked: string[];
}

/** The AI asking the person for a folder it may not use yet (Governance → Folders). */
export interface FolderRequest {
  id: string;
  /** The folder asked for, or null when the AI asks the person to pick one. */
  path: string | null;
  reason: string;
  at: string;
  agentName: string;
}

export interface FolderAccessStatus {
  /** Decided by the organization (FBRX Command → Governance): no changes here. */
  managed: boolean;
  /** The policy's entries, as written (${HOME}…), what they are on this computer, and a friendly name. */
  folders: Array<{ entry: string; path: string; label: string | null }>;
  readOnly: boolean;
  /** Requests from the AI waiting for an answer. */
  requests: FolderRequest[];
}

export interface EffectivePolicy {
  policy: Policy;
  source: 'default' | 'local' | 'managed';
  /** Rules created locally via "always allow" approvals. Appended after managed/local rules. */
  rememberedRules: PolicyRule[];
}

export interface SystemStatus {
  product: string;
  version: string;
  platform: string;
  arch: string;
  hostname: string;
  deviceName: string;
  dataDir: string;
  startedAt: string;
  uptimeSeconds: number;
  devMode: boolean;
  shell: 'desktop' | 'headless';
  services: ServiceStatus[];
  vault: VaultStatus;
  license: LicenseStatus;
  /** Endpoint Essentials, Pro or Ultra, or FBRX OS Education on a student computer; the organization kind and who uses it. */
  edition: EditionStatus;
  fleet: FleetStatus;
  runtime: RuntimeStatus;
  pendingApprovals: number;
  activeRuns: number;
  /** Emergency stop: the agent and other AI apps cannot run until someone resumes it. */
  aiHalt?: { at: string; by: string } | null;
  stats: { agentRuns24h: number; toolCalls24h: number; policyDenials24h: number; errors24h: number; lastBackupAt: string | null };
}

export interface LogLine {
  ts: string;
  level: 'debug' | 'info' | 'warn' | 'error';
  scope: string;
  message: string;
  data?: unknown;
}

export interface NotificationEvent {
  title: string;
  body: string;
  level: 'info' | 'success' | 'warning' | 'error';
  source: string;
  /** The page a click opens ("messages/mesh:…"). */
  open?: string;
}

/** Method name → (params) => result. Results may be returned as promises by implementations. */
export interface CoreMethods extends ExtMethods {
  'system.status': () => SystemStatus;
  'system.restartService': (p: { name: string }) => ServiceStatus;
  'logs.tail': (p: { lines?: number; level?: LogLine['level'] }) => LogLine[];

  'settings.get': () => EffectiveSettings;
  'settings.update': (p: { patch: DeepPartial<Settings> }) => EffectiveSettings;

  'vault.status': () => VaultStatus;
  'vault.initialize': (p: { recoveryPassphrase: string }) => VaultStatus;
  'vault.unlock': (p: { recoveryPassphrase: string }) => VaultStatus;
  'vault.lock': () => VaultStatus;
  'vault.list': () => SecretMeta[];
  'vault.set': (p: { name: string; value: string; kind?: SecretKind; description?: string; tags?: string[] }) => SecretMeta;
  'vault.reveal': (p: { name: string }) => { name: string; value: string };
  'vault.delete': (p: { name: string }) => { deleted: boolean };
  'vault.changeRecovery': (p: { current: string; next: string }) => VaultStatus;
  /** Brings the key over from the keychain an earlier version used (the Mac Keychain). */
  'vault.importMoved': () => VaultStatus;
  /** Ask for the vault password at every start (on), or unlock silently on this computer again (off). */
  'vault.passwordOnStart': (p: { enabled: boolean; passphrase: string }) => VaultStatus;
  /** Deletes every saved credential and starts a new, empty vault (FBRX OS restarts). */
  'vault.reset': (p: { confirm: 'DELETE' }) => VaultStatus;
  /** The password keeper's sign-ins, as lists show them (no passwords). */
  'passwords.list': () => LoginSummary[];
  /** The sign-ins for a web address (FBRX Browser offers these), the closest match first. */
  'passwords.query': (p: { url: string }) => LoginSummary[];
  /** A sign-in with its password, 2-step secret and notes. */
  'passwords.reveal': (p: { id: string }) => Login;
  /** Adds a sign-in, or changes one (id): only the fields given change. */
  'passwords.save': (p: { id?: string } & Partial<LoginInput>) => LoginSummary;
  'passwords.remove': (p: { id: string }) => { removed: boolean };
  /** What FBRX Browser types into a sign-in form: only for a page on one of the sign-in's sites. */
  'passwords.fill': (p: { id: string; url: string }) => { username: string; password: string };
  /**
   * Whether the Vault already has what was just typed into a site's sign-in form (FBRX Browser offers to save or
   * update it): a sign-in for that site and username with the same password, a different one, or none.
   */
  'passwords.verify': (p: { url: string; username: string; password: string }) => { found: 'none' | 'same' | 'changed'; id: string | null; title: string | null };
  /** The sign-in's 2-step code now, and for how many more seconds it is good. */
  'passwords.code': (p: { id: string }) => { code: string; remaining: number; period: number };
  /** Sign-ins from a CSV file another browser or password manager exported. */
  'passwords.import': (p: { csv: string }) => { added: number; updated: number; skipped: number };

  'ai.providers': () => ProviderStatus[];
  'ai.models': (p: { providerId: string }) => ModelInfo[];
  /** attachments: ids from ai.attachments.add, sent with this message. */
  /** `server`: a new chat runs on this FBRX Server (its Mesh id), or here (null); absent: Settings → Agent decides. */
  'ai.chat': (p: { conversationId?: string; message: string; providerId?: string; model?: string; offline?: boolean; attachments?: string[]; server?: string | null }) => { runId: string; conversationId: string };
  /** How full a chat is for the agent that answers it (estimated until a request is made): the gauge under the chat. */
  'ai.context': (p: { conversationId?: string; providerId?: string; model?: string }) => ContextReading;
  /** What the AI is told on every request on this computer, for audits and evaluations. */
  'ai.explain': (p: { offline?: boolean }) => EffectiveInstructions;
  /** This month's AI use on this computer, the monthly budget, and the FBRX account's FBRX Cloud AI. */
  'ai.usage': () => AiUsageReport;
  /** Hermes Agent on this computer, for the chat (Settings → Agent → Agents for the chat): found, and its version. */
  /** fresh: look now instead of the answer of the last minute (Look again, after an install). */
  'ai.hermes.status': (p?: { fresh?: boolean }) => HermesAgentStatus;
  /** Claude Code, Codex and Gemini CLI on this computer: installed, signed in, allowed behind the chat (2.8.0). */
  'ai.cliAgents.status': (p?: { fresh?: boolean }) => CliAgentStatus[];
  /** The FBRX Servers paired over FBRX Mesh that chats can run on. */
  'ai.servers': () => ChatServer[];
  /** Who answers this computer's chats on that FBRX Server, as the server says. */
  'ai.servers.agents': (p: { id: string }) => ChatServerAgents;
  /** FBRX Server's console: the computers whose chats Hermes Agent may answer, and for whom. */
  /** FBRX Server's console: which of its agents answers whose chats on the computers (2.8.0). */
  'ai.server.agents': (p: AgentComputers) => { ok: true };
  /** Attaches a file (its bytes in base64) for the next message; it is read and kept until sent or removed. */
  'ai.attachments.add': (p: { name: string; data: string; mime?: string }) => AttachmentInfo;
  /** Removes an attachment that was not sent. */
  'ai.attachments.remove': (p: { id: string }) => { removed: boolean };
  /** An attachment's bytes (base64), to show it again in the chat. */
  'ai.attachments.read': (p: { id: string }) => { mime: string; data: string };
  /** An attachment not sent yet, to put it in the composer (another page attached it). */
  'ai.attachments.get': (p: { id: string }) => AttachmentInfo;
  'automations.list': () => Automation[];
  'automations.create': (p: AutomationInput) => Automation;
  'automations.update': (p: { id: string } & Partial<AutomationInput>) => Automation;
  /** Deletes an automation and its runs (its chat stays in Conversations). */
  'automations.remove': (p: { id: string }) => { removed: boolean };
  /** Runs an automation now (it waits its turn behind one already running). */
  'automations.run': (p: { id: string; trigger?: 'manual' | 'hotkey' }) => Automation;
  'automations.runs': (p: { id: string; limit?: number }) => AutomationRun[];
  /** FBRX Snapshot: the newest screen snapshots in the snapshot folder. */
  'snapshots.list': () => ScreenSnapshot[];
  /** A snapshot's picture (base64): the PNG itself, or a small JPEG of it when `size` (its longest side) is given. */
  'snapshots.read': (p: { id: string; size?: number }) => { mime: string; data: string };
  /** Saves a snapshot (a PNG in base64): over the one named `id` (marked up), or as a new one. */
  'snapshots.save': (p: { data: string; id?: string }) => ScreenSnapshot;
  'snapshots.remove': (p: { id: string }) => { removed: boolean };
  /** Where snapshots are saved (the setting with its folder names filled in). */
  'snapshots.folder': () => { path: string };
  /** A picture the agent made (in the output folder or the workspace), to show in the chat. */
  'ai.files.preview': (p: { path: string }) => { mime: string; data: string };
  /** A file the agent made or was given (in the FBRX folder or the workspace), to download from FBRX Server's console. */
  'ai.files.read': (p: { path: string }) => { name: string; mime: string; data: string };
  /** Where what the agent makes is saved: the folder in use, the one chosen, and whether the AI may write there. */
  'ai.files.folder': () => { path: string; chosen: string; allowed: boolean };
  'ai.cancel': (p: { runId: string }) => { cancelled: boolean };
  /** What every run in progress is doing right now. */
  'ai.runs': () => RunActivity[];
  /** How much the agent does on one task (a thinking level): its whole work budget at once (thinking.ts). */
  'ai.setThinking': (p: { level: ThinkingLevel }) => ThinkingBudget;
  /** projectId: only that project's chats ("none": chats in no project). */
  'ai.conversations.list': (p?: { projectId?: string | 'none' }) => ConversationSummary[];
  'ai.conversations.get': (p: { id: string }) => OpenConversation;
  'ai.conversations.rename': (p: { id: string; title: string }) => ConversationSummary;
  'ai.conversations.delete': (p: { id: string }) => { deleted: boolean };
  /** Deletes several chats at once (a chat the agent is still answering in is skipped). */
  'ai.conversations.deleteMany': (p: { ids: string[] }) => { deleted: number; skipped: number };
  /**
   * Cleans up the history: deletes chats not touched for olderThanDays (0 = all), keeping chats in projects unless
   * includeProjects. dryRun only counts them.
   */
  'ai.conversations.cleanup': (p: { olderThanDays: number; includeProjects?: boolean; dryRun?: boolean }) => { deleted: number };
  /** Adds a chat to a project (null takes it out). */
  'ai.conversations.setProject': (p: { id: string; projectId: string | null }) => ConversationSummary;
  'ai.conversations.setOffline': (p: { id: string; offline: boolean }) => ConversationSummary;

  'runtime.status': () => RuntimeStatus;
  'runtime.start': () => RuntimeStatus;
  'runtime.stop': () => RuntimeStatus;
  /** Stop it now: the model being closed (or running) is stopped by force, its memory let go at once. */
  'runtime.forceStop': () => RuntimeStatus;
  /** Go on without waiting for a model that will not stop (FBRX stops it at the next start). */
  'runtime.giveUpClosing': () => { gaveUp: boolean };
  'runtime.catalog': () => CatalogModel[];
  /** Adds a model from Hugging Face to the catalog ("owner/name" with an optional ":QUANT"), after checking its files. */
  'runtime.addModel': (p: { source: string; name?: string }) => CatalogModel;
  /** Downloads the llama.cpp runtime for this OS/CPU; progress arrives as `runtime.download` with modelId "llama-runtime". */
  'runtime.installRuntime': () => { started: boolean };
  'runtime.installed': () => InstalledModel[];
  'runtime.download': (p: { modelId: string }) => { started: boolean };
  'runtime.cancelDownload': (p: { modelId: string }) => { cancelled: boolean };
  'runtime.importModel': (p: { path: string; name?: string }) => InstalledModel;
  'runtime.deleteModel': (p: { modelId: string }) => { deleted: boolean };
  /** Deletes a downloaded model's file (even the one in use) and downloads it again. */
  'runtime.redownload': (p: { modelId: string }) => { started: boolean };
  /** The runtime's last lines of output, for troubleshooting. */
  'runtime.logs': () => string[];
  'runtime.selectModel': (p: { modelId: string }) => RuntimeStatus;
  /** Memory and graphics cards, for choosing a model that fits. */
  'runtime.hardware': () => RuntimeHardware;
  /** Downloads under way (models and the runtime itself), and ones that finished in the last few minutes. */
  'runtime.downloads': () => DownloadProgress[];
  /** Makes a model this computer's AI: the built-in runtime on, the model selected, the local provider the default. */
  'runtime.useModel': (p: { modelId: string }) => RuntimeStatus;
  /** The AI ready on a new computer (the built-in runtime and the starter model). */
  'ai.starter': () => StarterAiStatus;
  /** Gets it ready now (again, after a failure, or after it was turned down). */
  'ai.prepareStarter': () => StarterAiStatus;
  /** Learning your computer: what FBRX is doing to get the AI ready for this computer, or did last. */
  /** The FBRX app family on this computer: installed or not, unlocked by the edition or not, where to get each. */
  'apps.list': () => AppStatus[];
  /** Opens an installed FBRX app (the person at the computer only). */
  'apps.open': (p: { id: AppId }) => { opened: AppId };
  /** Opens a connection in FBRX View (installed here): View opens, with its connect dialog filled in. */
  'apps.openInView': (p: ViewRequest) => { opened: AppId };
  /** Downloads the app's installer for this computer from its GitHub release, checks it and opens it. */
  'apps.get': (p: { id: AppId }) => { file: string; name: string };
  'learning.status': () => LearningStatus;
  /** Learns the computer now, on the full screen: at the end of setup, or again (Settings). */
  'learning.start': (p?: { reason?: 'setup' | 'manual' }) => LearningStatus;
  /** Goes on learning without the full screen (the person wants to get on). */
  'learning.background': () => LearningStatus;
  /** The backup AIs (AI models → If the model fails) and how each did when it practised taking over. */
  'learning.backups': () => BackupChoice[];
  'learning.chatAgents': () => Record<string, ChatAgentCheck>;
  /** Has a backup AI practise taking over again, on the full screen. */
  'learning.practise': (p: { key: string }) => LearningStatus;
  /** What the AI knows about this computer: the profile a model here reads, and the one a cloud AI reads. */
  'learning.profile': () => { learnedAt: string | null; agent: string | null; local: string | null; cloud: string | null };

  'tools.list': () => ToolInfo[];
  'tools.setEnabled': (p: { name: string; enabled: boolean }) => ToolInfo;
  'tools.invoke': (p: { name: string; input: unknown }) => ToolInvokeResult;

  'governance.policy': () => EffectivePolicy;
  'governance.updatePolicy': (p: { policy: Policy }) => EffectivePolicy;
  'governance.removeRememberedRule': (p: { id: string }) => EffectivePolicy;
  /** What the AI remembers about the person (Settings → Memory). */
  'memory.status': () => MemoryStatus;
  'memory.add': (p: { content: string; category?: MemoryCategory }) => MemoryEntry;
  'memory.update': (p: { id: string; content: string }) => MemoryEntry;
  'memory.forget': (p: { id: string }) => { ok: boolean };
  'memory.forgetAll': () => { forgotten: number };
  'skills.list': () => Skill[];
  'skills.save': (p: { id?: string; name: string; when: string; steps: string[] }) => Skill;
  'skills.setEnabled': (p: { id: string; enabled: boolean }) => Skill;
  'skills.remove': (p: { id: string }) => { removed: boolean };
  /** The AI Toolkit: every action, and the system this computer is (whose commands run here). */
  'toolkit.list': () => { actions: ToolkitAction[]; system: ToolkitSystem };
  'toolkit.save': (p: { id?: string; name: string; kit?: string; when?: string; commands?: ToolkitCommands; inputs?: ToolkitInput[]; ask?: boolean; admin?: ToolkitSystem[]; undo?: { commands: ToolkitCommands; seconds: number } | null }) => ToolkitAction;
  'toolkit.setEnabled': (p: { id: string; enabled: boolean }) => ToolkitAction;
  'toolkit.reset': (p: { id: string }) => ToolkitAction;
  'toolkit.remove': (p: { id: string }) => { removed: boolean };
  /** The AI's personality (personality.md): who it is, its options, the commands the person can type (Settings → Personality). */
  'personality.get': () => PersonalityStatus;
  'personality.set': (p: { text: string }) => PersonalityStatus;
  /** Back to FBRX's default (the version before is kept). */
  'personality.reset': () => PersonalityStatus;
  /** The version before the last change, back in place (the one it replaces is kept, so an undo can be undone). */
  'personality.undo': () => PersonalityStatus;
  /** The personality.md from before FBRX took its principles out (see PersonalityStatus.notice), or null. */
  'personality.previous': () => { text: string | null };
  /** The person has seen the notice. */
  'personality.dismissNotice': () => PersonalityStatus;
  /** The ready-made personas, the one in use marked. */
  'personality.personas': () => PersonaInfo[];
  /** Puts a ready-made persona in personality.md (Who I am, How I talk, the option values); the rest is kept, and Undo brings the one before back. */
  'personality.usePersona': (p: { id: string }) => PersonalityStatus;
  /** What FBRX can be used for, as the first start asks. */
  'setup.uses': () => SetupUse[];
  /** The first start's answer: the persona for the first use picked, and the AI Toolkit kits for all of them. */
  'setup.apply': (p: { uses: string[] }) => { persona: string; kits: string[] };
  'governance.folders': () => FolderAccessStatus;
  /** Lets the AI use a folder (picked by the person). */
  'governance.addFolder': (p: { path: string }) => FolderAccessStatus;
  'governance.removeFolder': (p: { entry: string }) => FolderAccessStatus;
  /** Answers the AI's request: a folder (the one asked for, or another), or null to say no. */
  'governance.answerFolder': (p: { id: string; path: string | null }) => FolderAccessStatus;
  'approvals.list': () => ApprovalRequest[];
  'approvals.resolve': (p: { id: string; decision: 'approve' | 'deny'; remember?: boolean }) => { resolved: boolean };

  'audit.query': (p: AuditQuery) => AuditEntry[];
  'audit.verify': () => AuditVerifyResult;
  'audit.stats': () => AuditStats;

  'plugins.list': () => PluginInfo[];
  'plugins.install': (p: { path: string }) => PluginInfo;
  'plugins.uninstall': (p: { id: string }) => { uninstalled: boolean };
  'plugins.setEnabled': (p: { id: string; enabled: boolean }) => PluginInfo;
  'plugins.reload': (p: { id: string }) => PluginInfo;

  'connectors.types': () => ConnectorTypeInfo[];
  'connectors.list': () => ConnectorInfo[];
  'connectors.create': (p: ConnectorInput) => ConnectorInfo;
  'connectors.update': (p: { id: string; patch: Partial<ConnectorInput> }) => ConnectorInfo;
  'connectors.delete': (p: { id: string }) => { deleted: boolean };
  'connectors.test': (p: { id: string }) => { ok: boolean; message: string; tools: string[] };

  'backup.list': () => SnapshotInfo[];
  'backup.create': (p: { passphrase?: string; label?: string; includeModels?: boolean }) => SnapshotInfo;
  'backup.inspect': (p: { file: string }) => SnapshotHeader;
  'backup.restore': (p: RestoreRequest) => { restored: boolean; restartRequired: boolean };
  'backup.delete': (p: { file: string }) => { deleted: boolean };

  'fleet.status': () => FleetStatus;
  /** audience "student" makes this a student computer (FBRX OS Education), whatever the token says. */
  /** fingerprint: trust FBRX Command's own certificate (home and school networks without a public one). */
  'fleet.enroll': (p: { serverUrl: string; token: string; deviceName?: string; audience?: 'staff' | 'student' | 'parent' | 'child'; fingerprint?: string }) => FleetStatus;
  /** Looks at an FBRX Command address before joining: whether its certificate is trusted, and its fingerprint. */
  'fleet.probe': (p: { serverUrl: string }) => FleetProbe;
  'fleet.unenroll': () => FleetStatus;
  'fleet.sync': () => FleetStatus;

  'license.status': () => LicenseStatus;
  'license.activate': (p: { key: string }) => LicenseStatus;
  'license.remove': () => LicenseStatus;
  'account.status': () => AccountStatus;
  /** Signs in to an FBRX account (or makes one, `create`), and turns on what it bought. */
  'account.signIn': (p: { server?: string; fingerprint?: string; email: string; password: string; name?: string; create?: boolean }) => AccountStatus;
  'account.signOut': () => AccountStatus;
  'account.refresh': () => AccountStatus;
  /** A page to buy Pro or Ultra (Stripe Checkout), to open in the browser. */
  'account.checkout': (p: { productId: string }) => { url: string };
  /** The billing portal: change the plan or the card, invoices, cancel. */
  'account.portal': () => { url: string };
  /** Extra computers past those the account's edition covers, on its Stripe plan (0 removes them). */
  'account.setExtraComputers': (p: { extra: number }) => AccountStatus;
  /** Joins this computer to an organization the account belongs to, at the edition it gives the account. */
  'account.join': (p: { tenantId: string }) => AccountStatus;
  /** Where the account is signed in: computers, phones and browsers (`current` is this computer). */
  'account.devices': () => AccountDevice[];
  /** Signs the account out somewhere else. */
  'account.signOutDevice': (p: { id: string }) => { ok: true };
  /** Sends the email that confirms the account's address again. */
  'account.resendConfirmation': () => { sent: boolean };
  /** The account's FBRX Cloud AI this month: its allowance, what it used, extra tokens, and whether it takes chats. */
  'account.cloudAi': () => CloudAiUsage;
  /** Uses a promo code on the account (extra FBRX Cloud AI tokens, an edition for some days) and turns its edition on. */
  'account.redeemPromo': (p: { code: string }) => { redeemed: PromoRedeemed; status: AccountStatus; ai: CloudAiUsage };
  /** Emails a link to choose a new password (it opens on the website). */
  'account.forgotPassword': (p: { email: string; server?: string; fingerprint?: string }) => { ok: true };
  /** Starts an FBRX Command for the person's organization (in the cloud); answers with its console's address. */
  'account.startOrganization': (p: { name: string; kind: Vertical }) => { consoleUrl: string; tenantId: string };
  /** What an invitation code from an organization is for (its name, the email and edition), before using it. */
  'account.previewInvitation': (p: { code: string; server?: string; fingerprint?: string }) => InvitationPreview;
  /**
   * Uses an invitation code: makes the FBRX account (or, when the email has one, signs in to it with its password),
   * joins the organization at the edition it gives, and signs in here.
   */
  'account.acceptInvitation': (p: { code: string; server?: string; fingerprint?: string; name?: string; password: string }) => AccountStatus;

  /** The offline, local-only FBRX account on this computer (works with no cloud; see accounts.ts). */
  'localAccount.status': () => LocalAccountStatus;
  'localAccount.create': (p: { name: string; email?: string; password?: string }) => LocalAccountStatus;
  'localAccount.update': (p: { name?: string; email?: string | null }) => LocalAccountStatus;
  /** Turn the start password on (with a password) or off; and unlock FBRX at start with it. */
  'localAccount.setPassword': (p: { password: string; current?: string }) => LocalAccountStatus;
  'localAccount.clearPassword': (p: { current: string }) => LocalAccountStatus;
  'localAccount.unlock': (p: { password: string }) => LocalAccountStatus;
  'localAccount.remove': (p: { confirm: 'DELETE' }) => LocalAccountStatus;

  /**
   * Support mode (troubleshooting): a signed pass elevates this computer; the resume phrase or expiry restores it.
   * `support.activate` also takes the resume phrase (ends support).
   */
  'support.status': () => SupportStatus;
  'support.activate': (p: { pass: string }) => SupportStatus;
  'support.end': () => SupportStatus;

  /** FBRX Browser: what the browser window needs that lives in the core (bookmarks, history, policy, homepage). */
  'browser.state': () => BrowserState;
  'browser.check': (p: { input: string }) => BrowserCheck;
  'browser.bookmark': (p: { url: string; title: string }) => Bookmark[];
  'browser.removeBookmark': (p: { id: string }) => Bookmark[];
  'browser.history': (p?: { limit?: number; query?: string }) => HistoryEntry[];
  'browser.visited': (p: { url: string; title: string }) => { ok: true };
  'browser.clearHistory': (p?: { since?: string }) => { cleared: number };
  'browser.setHomepage': (p: { url: string }) => BrowserState;
  'browser.addBlocked': (p: { host: string }) => BrowserState;
  'browser.removeBlocked': (p: { host: string }) => BrowserState;

  'updates.status': () => UpdateStatus;
  'updates.check': () => UpdateStatus;
  'updates.install': () => UpdateStatus;

  /** New versions published in the FBRX repository (release.json), offered to the person. */
  'release.status': () => ReleaseCheck;
  'release.check': () => ReleaseCheck;
  'release.skip': (p: { version: string }) => ReleaseCheck;
  /** Downloads the new version into the folder FBRX was installed from and starts its installer. */
  'release.install': () => ReleaseCheck;
  /** macOS and Linux, installed from an FBRX folder: opens the uninstaller in a terminal window (it asks first). */
  'release.uninstall': () => { message: string };

  'localapi.info': (p: { revealToken?: boolean }) => LocalApiInfo;
  'localapi.rotateToken': () => LocalApiInfo;
}

export type CoreMethod = keyof CoreMethods;
export type CoreParams<M extends CoreMethod> = Parameters<CoreMethods[M]> extends [infer P] ? P : undefined;
export type CoreResult<M extends CoreMethod> = ReturnType<CoreMethods[M]>;

export interface CoreEvents extends ExtEvents {
  agent: AgentEvent;
  /** The runs in progress, each time one starts or ends. */
  'agent.runs': Array<Pick<RunActivity, 'runId' | 'conversationId'>>;
  'approval.requested': ApprovalRequest;
  'approval.resolved': { id: string; decision: 'approve' | 'deny' | 'expired'; by: string };
  'service.changed': ServiceStatus;
  'vault.changed': VaultStatus;
  'audit.appended': AuditEntry;
  'runtime.changed': RuntimeStatus;
  'runtime.download': DownloadProgress;
  'ai.starter': StarterAiStatus;
  'learning.changed': LearningStatus;
  'settings.changed': EffectiveSettings;
  'policy.changed': EffectivePolicy;
  'governance.folderRequest': FolderRequest & { state: 'open' | 'closed' };
  /** The AI's memory of the person changed (how many facts it holds now). */
  'memory.changed': { count: number };
  'skills.changed': { count: number };
  /** personality.md changed (by the person, the AI with their yes, or FBRX's newer default). */
  'personality.changed': { isDefault: boolean };
  'toolkit.changed': { count: number };
  'plugins.changed': PluginInfo[];
  'connectors.changed': ConnectorInfo[];
  'tools.changed': ToolInfo[];
  'fleet.changed': FleetStatus;
  'license.changed': LicenseStatus;
  'account.changed': AccountStatus;
  'automations.changed': Automation[];
  'snapshots.changed': { id: string };
  /** Fabrix asked to open the Save to Vault window, filled in, for the person to type the password. */
  'passwords.saveRequested': { title: string; url: string; username: string };
  'support.changed': SupportStatus;
  'localAccount.changed': LocalAccountStatus;
  'browser.changed': BrowserState;
  'updates.changed': UpdateStatus;
  'release.changed': ReleaseCheck;
  /** FBRX View: FBRX Endpoint or FBRX Digger asked it to open a connection. */
  'view.request': ViewRequest;
  notification: NotificationEvent;
}
export type CoreEventName = keyof CoreEvents;

/** Methods available to Local API tokens with the restricted `agent` scope. */
export const AGENT_SCOPE_METHODS: readonly CoreMethod[] = [
  'system.status',
  'ai.providers',
  'ai.models',
  'ai.chat',
  'ai.cancel',
  'ai.runs',
  'ai.conversations.list',
  'ai.conversations.get',
  'tools.list',
  'tools.invoke',
  'approvals.list',
];
