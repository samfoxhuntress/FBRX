import { chmodSync, existsSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { cpus, freemem, hostname, loadavg, userInfo, platform as osPlatform, arch as osArch, totalmem, uptime as osUptime } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import {
  APP_IDS,
  type ChatServer,
  DIGGER_ONLY_TOOLS,
  FBRX_APPS,
  LICENSE_FILE_NAME,
  decodeLicenseUnverified,
  PRODUCT_NAME,
  ProvisioningFileSchema,
  addressAs,
  funEnabled,
  shouldNotify,
  essentialsNotifies,
  TIER_NAMES,
  ESSENTIALS_LOCAL_AI,
  EDITION_PLANS,
  formatPrice,
  homeBoard,
  notesFor,
  atLeast,
  chatAgentKey,
  type CliAgent,
  type OutsideAgent,
  type AiUsageReport,
  type ConnectionProtocol,
  type DeviceCommand,
  type Heartbeat,
  type NotificationEvent,
  type PresenterStatus,
  type RuntimeStatus,
  type Audience,
  type DeviceEdition,
  type EditionStatus,
  type Vertical,
  VERTICAL_AUDIENCES,
  isLearner,
  productNameFor,
  parseTier,
  parseSemver,
  type Tier,
  type SystemStatus,
  type UpdateStatus,
  type OrgMeshRoster,
  type ComputerFacts,
  type LearningAgent,
  PERSONALITY_LIMITS,
  type AgentAdoptChoice,
  type AgentAdoptResult,
  type AgentSetupPreview,
  VIEW_REQUEST_FILE,
  type ViewRequest,
  DIRECTORY_USER_RE,
  type ChatServerAgents,
  type AgentComputers,
  type AgentRunSpec,
  type NodeRelayRequest,
} from '@fbrx/shared';
import { AppRegistry, HANDOVER_FILE } from './apps/app-registry';
import { ComputerLearning } from './ai/learning';
import { systemInventory } from './system/inventory';
import { setXrdp, xrdpStatus } from './system/xrdp';
import { CoreError, errorMessage, toCoreError } from './errors';
import { EventBus } from './events';
import { LogSink, Logger } from './logger';
import { ensureDataDirs, resolveDataPaths, type DataPaths } from './paths';
import type { PlatformAdapter } from './platform';
import { Db } from './storage/db';
import { MIGRATIONS } from './storage/migrations';
import { MetaStore } from './storage/meta';
import { SettingsService } from './settings/settings-service';
import { Vault } from './vault/vault';
import { Passwords } from './vault/passwords';
import { AuditLog } from './audit/audit-log';
import { PolicyEngine } from './governance/policy-engine';
import { FolderAccess } from './governance/folder-access';
import { KnowledgeBase } from './knowledge/knowledge-base';
import { MemoryService } from './ai/memory';
import { SkillStore } from './ai/skills';
import { PersonalityStore } from './ai/personality';
import { TOOLKIT_SOURCE_ID, ToolkitStore } from './ai/toolkit';
import { ModelLine } from './ai/model-line';
import { runDoctor, type DoctorFinding } from './knowledge/doctor';
import { fbrx1Commands } from './cli/fbrx1';
import { expandPathVars } from './governance/path-guard';
import { Guardian } from './governance/guardian';
import { ApprovalQueue } from './governance/approvals';
import { Redactor } from './governance/redactor';
import { RateLimiter } from './governance/rate-limiter';
import { ToolGate } from './governance/tool-gate';
import { checkUrl } from './governance/network-guard';
import { LicenseService } from './license/license-service';
import { ToolRegistry } from './tools/registry';
import { fbrxTools, folderTools, fsTools, knowledgeTools, memoryTools, netTools, shellTools, serverTools, skillTools, personalityTools, systemTools, toolkitTools, diskFreeGb } from './tools/builtin';
import { pcTools, workspaceTools } from './tools/builtin/command-center-tools';
import { WorkspaceStore } from './workspace/workspace-store';
import { SystemMonitor } from './system/system-monitor';
import { Migrator } from './system/migrate';
import { CodeLab } from './system/codelab';
import { VoiceModels } from './ai/voice-models';
import { FileBrowser, TerminalSessions } from './system/files';
import { Spotlight } from './spotlight/spotlight';
import { AlertEngine } from './alerts/alert-engine';
import { NetDiag } from './network/netdiag';
import { LinuxVpnDriver, MacVpnDriver, VpnService, WindowsVpnDriver, type VpnDriver } from './network/vpn';
import { Trophies } from './fun/trophies';
import { Fbrx1Cli } from './cli/fbrx1';
import { VendorDb } from './network/vendors';
import { DeviceConsoles } from './network/device-console';
import { ConsoleFiles } from './network/console-files';
import { deviceConsoleTools } from './tools/builtin/device-console-tools';
import { netEnvTools } from './tools/builtin/netenv-tools';
import { calendarTools } from './tools/builtin/calendar-tools';
import { CalendarService } from './calendar/calendar-service';
import { Shield } from './protection/shield';
import { ProtectionService } from './protection/protection-service';
import { ImageBackupService } from './time/image-backup';
import { elevated as runElevated, exec, ps as runPs } from './windows/ps';
import { shieldTools } from './tools/builtin/shield-tools';
import { helpdeskTools } from './tools/builtin/helpdesk-tools';
import { NetEnvironments } from './network/environments';
import { Helpdesk } from './fleet/helpdesk';
import { HelpdeskAssistHost } from './fleet/helpdesk-assist';
import { Messages } from './messages/messages';
import { sleep } from './util/misc';
import { MeshService } from './mesh/mesh-service';
import { SyncService } from './sync/sync-service';
import { generateKeyPair, type KeyPair } from './mesh/mesh-crypto';
import { AssistLog } from './mesh/assist-log';
import { MeshAssist, runsElevated } from './mesh/mesh-assist';
import { ServerChatHost } from './mesh/server-chat';
import { ModelLender } from './mesh/model-lending';
import { DIGGER_PEER, DiggerLinkServer, VIEW_PEER, diggerLinkCall, diggerLinkPresent } from './mesh/digger-link';
import { RemoteProxy } from './view/remote-proxy';
import { MeshNetwork } from './mesh/mesh-network';
import { ServerResources } from './system/server-resources';
import { SavedServers } from './system/saved-servers';
import { ScreenHost } from './remote/screen-host';
import { DirectoryClient } from './system/directory-client';
import { readAccountsHere, runHere } from './system/directory-apply';
import { OrgMesh } from './mesh/org-mesh';
import { meshTools } from './tools/builtin/mesh-tools';
import { scriptureTools } from './tools/builtin/scripture-tools';
import { Scripture } from './scripture/scripture';
import { AiCoordination } from './aicoord/aicoord';
import { hermesHome, previewOf, readHermes, secretName } from './aicoord/agent-import';
import { HermesConnection } from './ai/hermes-runner';
import { CliAgentConnection } from './ai/cli-agents';
import { hermesOverSocket } from './ai/hermes-socket';
import { NodeRelayConnection, type NodeRelayEvent } from './ai/node-relay';
import { forwardToProvider } from './ai/provider-forward';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { ConversationStore } from './ai/conversations';
import { AttachmentStore } from './ai/attachments';
import { OutputFolder } from './docs/output-folder';
import { AutomationService } from './automations/automation-service';
import { ScreenSnapshots } from './snapshots/screen-snapshots';
import { createTools } from './tools/builtin/create-tools';
import { webTools } from './tools/builtin/web-tools';
import { passwordTools } from './tools/builtin/password-tools';
import { ModelManager } from './ai/runtime/model-manager';
import { StarterAi } from './ai/runtime/starter';
import { LocalRuntime } from './ai/runtime/local-runtime';
import { ProviderManager } from './ai/provider-manager';
import { AgentRuntime, outsideName } from './ai/agent';
import { tokensFor } from './ai/context-budget';
import { UsageLedger, usageReport } from './ai/usage-ledger';
import type { ProviderMessage } from './ai/providers/types';
import { installModelReviewer } from './ai/guardian-reviewer';
import { PluginHost } from './plugins/plugin-host';
import { ConnectorHub } from './connectors/hub';
import { BackupService } from './backup/backup-service';
import { applyStagedRestore, stageRestore } from './backup/snapshot';
import { AccountService } from './account/account-service';
import { LocalAccountService } from './account/local-account-service';
import { SupportService } from './support/support-service';
import { BrowserService } from './browser/browser-service';
import { FleetAgent } from './fleet/fleet-agent';
import { deviceFacts } from './fleet/machine';
import { LocalApiServer } from './localapi/local-api';
import { ServiceManager } from './services/service-manager';
import { buildCoreApi, isReadOnly, isUserOnly, scrubParams, type CallContext } from './api/core-api';
import { buildExtApi } from './api/ext-api';
import { installConsoleGuard } from './windows/hide-consoles';
import { INSTALL_SOURCE_FILE, ReleaseChecker } from './updates/release-check';
import { pinnedAgent, pinnedFetch } from './util/pinned-tls';

export interface KernelOptions {
  dataDir: string;
  platform: PlatformAdapter;
  logToConsole?: boolean;
  logLevel?: 'debug' | 'info' | 'warn' | 'error';
  /** Extra locations to look for an fbrx-provision.json (e.g. next to the installer). */
  provisioningFiles?: string[];
  /** FBRX Server's own core (the ai role): its AI sets itself up with the best model the server runs well. */
  server?: boolean;
}

const LOCAL_API_TOKEN = 'fbrx.localapi.token';
const LOCAL_API_AGENT_TOKEN = 'fbrx.localapi.agentToken';
const MESH_KEY = 'fbrx.mesh.key';
/** Mesh Assist's queue is paused (kept across restarts). */
const ASSIST_PAUSED = 'fbrx.assist.paused';
/** FBRX Server: the computers whose chats Hermes Agent may answer, and for whom (from the server's console). */
/** FBRX Server: which of its agents answers whose chats on the computers (the console says; 2.8.0). */
const SERVER_AGENTS = 'fbrx.server.agents';

/** The system user FBRX runs as (null when the system will not say). */
function systemUser(): string | null {
  try {
    return userInfo().username || null;
  } catch {
    return null;
  }
}
/** Where the MCP bridge finds the Local API address and agent token (readable by this user only). */
const AGENT_TOKEN_FILE = 'localapi-agent.json';

/** The alerts FBRX Digger raises (see AlertEngineDeps.allow). */
const DIGGER_ALERTS = new Set(['new_device', 'update_available', 'approval_waiting']);
/** The alerts FBRX View raises. */
const VIEW_ALERTS = new Set(['update_available', 'approval_waiting']);
const NET_ALERTS = new Set(['net_down', 'net_restored']);

/**
 * The FBRX OS kernel: owns storage and every service, exposes the single core API surface used by the
 * desktop UI (IPC), the Local API, and the fleet agent. Shell-agnostic: the Electron app and the headless
 * runner both host the same kernel.
 */
export class Kernel {
  readonly events = new EventBus();
  readonly logSink: LogSink;
  readonly log: Logger;
  readonly paths: DataPaths;
  readonly platform: PlatformAdapter;
  /** FBRX Server's own core (KernelOptions.server). */
  readonly server: boolean;
  /**
   * FBRX Digger: the Network Center on its own. None of FBRX Endpoint's background work runs (no local AI, backups,
   * antivirus, organization, mesh or account); its AI is FBRX Endpoint's, while Endpoint runs on this computer.
   */
  readonly digger: boolean;
  /** FBRX View: the remote desktop app. Like Digger, none of FBRX Endpoint's background work, and Endpoint's AI. */
  readonly view: boolean;
  /** FBRX Digger or FBRX View: an app of the family beside FBRX Endpoint, which borrows its license and its AI. */
  readonly sideApp: boolean;
  /** FBRX Endpoint on a desktop: the link FBRX Digger and FBRX View on this computer find its AI by. */
  private readonly diggerLink: DiggerLinkServer | null;
  /** FBRX View's proxy to the remote desktops drawn in its window (started when first used). */
  private viewProxyInstance: RemoteProxy | null = null;
  readonly startedAt = new Date();

  readonly db: Db;
  readonly meta: MetaStore;
  /** Hermes Agent on this computer, as an agent behind the chat (Settings → Agent → Agents for the chat). */
  /** Claude Code, Codex and Gemini CLI on this computer, behind the chat (2.8.0). */
  readonly cliAgents = new CliAgentConnection();
  /** Hermes Agent; on FBRX Server in an account of its own, through the socket its service unit names (2.7.1). */
  readonly hermes = new HermesConnection(process.env.FBRX_HERMES_SOCKET ? { runner: { spawn: hermesOverSocket(process.env.FBRX_HERMES_SOCKET) } } : {});
  /** AI Nodes on FBRX Server (2.8.0): their chats go to FBRX Virtual, through the socket the service unit names. */
  readonly nodeRelay = process.env.FBRX_NODE_RELAY_SOCKET ? new NodeRelayConnection({ socketPath: process.env.FBRX_NODE_RELAY_SOCKET }) : null;
  /** AI use on this computer by month (the AI usage page and the monthly cloud AI budget). */
  readonly usage: UsageLedger;
  readonly settings: SettingsService;
  readonly audit: AuditLog;
  readonly vault: Vault;
  /** The Vault's password keeper: sign-ins sealed with the vault key. */
  readonly passwords: Passwords;
  readonly policy: PolicyEngine;
  readonly guardian = new Guardian();
  readonly approvals: ApprovalQueue;
  /** The folders the AI may use, and its requests for more (Governance → Folders). */
  readonly folders: FolderAccess;
  /** FBRX's own guides, playbooks and commands, in a local search database (fbrx.help). */
  readonly knowledge: KnowledgeBase;
  /** What the AI remembers about the person, on this computer only (Settings → Memory). */
  readonly memory: MemoryService;
  /** Fabrix's skills: starter ones, learned ones (each approved by the person) and the person's own. */
  readonly skills: SkillStore;
  /** The AI Toolkit: FBRX's library of actions, the ones Fabrix built (approved) and the person's own. */
  readonly toolkit: ToolkitStore;
  /** The AI's personality (personality.md in the data folder): who it is, its options and the person's commands. */
  readonly personality: PersonalityStore;
  /** The line in front of the built-in model: this computer's own requests first (mesh.assist.hostFirst). */
  readonly modelLine: ModelLine;
  readonly redactor = new Redactor();
  /** Bible verses word for word, offline (the texts ship with FBRX OS). */
  readonly scripture = new Scripture(() => (this.platform.resourcesDir ? join(this.platform.resourcesDir, 'scripture') : null));
  readonly limiter: RateLimiter;
  readonly license: LicenseService;
  readonly registry: ToolRegistry;
  readonly gate: ToolGate;
  readonly conversations: ConversationStore;
  readonly attachments: AttachmentStore;
  /** Where what the agent makes is saved. */
  readonly output: OutputFolder;
  /** FBRX Snapshot's folder of screen snapshots. */
  readonly snapshots: ScreenSnapshots;
  readonly automations: AutomationService;
  readonly models: ModelManager;
  readonly starter: StarterAi;
  readonly runtime: LocalRuntime;
  readonly providers: ProviderManager;
  readonly agent: AgentRuntime;
  /** Learning your computer: what the AI knows about it, learned after setup and for each new AI. */
  readonly learning: ComputerLearning;
  private learningTimer: NodeJS.Timeout | null = null;
  readonly plugins: PluginHost;
  readonly connectors: ConnectorHub;
  readonly backup: BackupService;
  readonly fleet: FleetAgent;
  readonly account: AccountService;
  readonly localAccount: LocalAccountService;
  readonly support: SupportService;
  readonly browser: BrowserService;
  readonly localApi: LocalApiServer;
  readonly services: ServiceManager;
  readonly workspace: WorkspaceStore;
  readonly monitor: SystemMonitor;
  readonly files: FileBrowser;
  readonly terminal: TerminalSessions;
  readonly spotlight: Spotlight;
  readonly alerts: AlertEngine;
  readonly net: NetDiag;
  /** FBRX VPN: this computer's tunnel to an FBRX Gate. */
  readonly vpn: VpnService;
  readonly netenv: NetEnvironments;
  readonly calendar: CalendarService;
  readonly shield: Shield;
  readonly protection: ProtectionService;
  /** FBRX Time on this computer: whole-computer images (Windows). */
  readonly imageBackup: ImageBackupService;
  readonly helpdesk: Helpdesk;
  /** The help desk working on this computer from a ticket it sent. */
  readonly helpdeskAssist: HelpdeskAssistHost;
  readonly messages: Messages;
  readonly vendors: VendorDb;
  readonly consoles: DeviceConsoles;
  /** FBRX View's Files for SSH consoles (SFTP on the console's connection). */
  readonly consoleFiles: ConsoleFiles;
  readonly trophies: Trophies;
  readonly migrator: Migrator;
  readonly codelab: CodeLab;
  readonly voice: VoiceModels;
  readonly release: ReleaseChecker;
  /** The FBRX app family on this computer: which apps are installed, which the edition unlocks, opening one. */
  readonly apps: AppRegistry;
  readonly cli: Fbrx1Cli;
  readonly mesh: MeshService;
  /** This computer's screen for remote view and control (own computers over Mesh, FBRX Command administrators). */
  readonly screen: ScreenHost;
  /** FBRX Sync: projects, tasks, notes, snippets and calendar events between two paired computers, over the mesh. */
  readonly sync: SyncService;
  readonly orgMesh: OrgMesh;
  readonly assist: MeshAssist;
  /** What Mesh Assist served and asked, by computer and by person. */
  readonly assistLog: AssistLog;
  /** This computer's own AI, lent to the paired computers' agents that think with it. */
  readonly lender: ModelLender;
  /** FBRX Server only: the chats its paired computers run on its agent (null elsewhere). */
  readonly serverChat: ServerChatHost | null;
  /** Prefer Mesh: mesh networks, priority marking and path tests. */
  readonly meshNetwork: MeshNetwork;
  /** FBRX Server resources (installer ISO, bundle, guides) shipped inside the app. */
  readonly serverResources: ServerResources;
  readonly servers: SavedServers;
  /** This computer in an FBRX directory (every FBRX Server keeps one). */
  readonly directory: DirectoryClient;
  readonly aicoord: AiCoordination;
  private readonly api: Record<string, (p: any, ctx: CallContext) => unknown>;
  private disposers: Array<() => void> = [];
  private started = false;
  private restoredThisBoot = false;
  private provisioningFiles: string[];

  constructor(opts: KernelOptions) {
    this.platform = opts.platform;
    this.server = !!opts.server;
    this.digger = opts.platform.flavor === 'digger';
    this.view = opts.platform.flavor === 'view';
    this.sideApp = this.digger || this.view;
    this.paths = resolveDataPaths(opts.dataDir);
    ensureDataDirs(this.paths);
    this.logSink = new LogSink({ dir: this.paths.logs, console: opts.logToConsole, level: opts.logLevel ?? (opts.platform.devMode ? 'debug' : 'info') });
    this.log = new Logger(this.logSink, 'core');
    this.provisioningFiles = [join(this.paths.root, 'fbrx-provision.json'), ...(opts.provisioningFiles ?? [])];
    if (process.env.FBRX_PROVISION_FILE) this.provisioningFiles.push(process.env.FBRX_PROVISION_FILE);

    // A restore staged before the last restart is swapped in before the database is opened.
    try {
      this.restoredThisBoot = applyStagedRestore(this.paths, (m, d) => this.log.warn(m, d));
    } catch (err) {
      this.log.error('Failed to apply staged restore; continuing with existing data', err);
    }

    this.db = new Db(this.paths.db);
    const mig = this.db.migrate(MIGRATIONS);
    if (mig.from !== mig.to) this.log.info('Database migrated', mig);
    this.meta = new MetaStore(this.db);
    this.usage = new UsageLedger(this.meta);
    if (!this.meta.get('install.id')) {
      this.meta.set('install.id', randomBytes(8).toString('hex'));
      this.meta.set('install.createdAt', new Date().toISOString());
    }

    const L = (s: string) => this.log.child(s);
    this.settings = new SettingsService(this.db, this.events);
    this.audit = new AuditLog(this.db, this.meta, this.events);
    this.vault = new Vault(this.db, this.platform.keychain, L('vault'), this.events, this.platform.movedKeychain ?? null);
    this.passwords = new Passwords(this.db, this.vault);
    this.policy = new PolicyEngine(
      this.db,
      () => ({
        ...this.platform.specialDirs(),
        workspace: this.paths.workspace,
        data: this.paths.root,
        // The other FBRX apps' data folders, beside this one's.
        appData: this.platform.shell === 'desktop' && this.platform.appsDir ? APP_IDS.map((id) => join(this.platform.appsDir!, FBRX_APPS[id].folder)) : [],
      }),
      this.events,
    );
    this.approvals = new ApprovalQueue(this.events);
    this.folders = new FolderAccess({
      policy: this.policy,
      events: this.events,
      audit: this.audit,
      expand: (entry) => expandPathVars(entry, { ...this.platform.specialDirs(), workspace: this.paths.workspace, data: this.paths.root }),
      agentName: () => this.settings.get().ai.agentName,
      notify: (title, body) => this.notify({ title, body, level: 'warning', source: 'governance', open: 'governance' }),
      timeoutSeconds: () => this.policy.policy.approvals.timeoutSeconds,
    });
    this.skills = new SkillStore({ meta: this.meta, events: this.events });
    this.personality = new PersonalityStore({ file: join(this.paths.root, 'personality.md'), meta: this.meta, events: this.events, log: (m) => this.log.info(m) });
    try {
      this.personality.ensure();
    } catch (err) {
      this.log.warn('personality.md could not be written; FBRX’s default is used', { error: (err as Error).message });
    }
    this.toolkit = new ToolkitStore({ meta: this.meta, events: this.events, approvals: this.approvals, timeoutSeconds: () => this.policy.policy.shell.timeoutSeconds, workspace: this.paths.workspace });
    // The AI Toolkit's actions are tools of their own: a changed action is in the agent's hands at once.
    this.events.on('toolkit.changed', () => {
      this.registry.unregisterSource('builtin', TOOLKIT_SOURCE_ID);
      this.registry.registerMany(this.toolkit.tools());
    });
    this.memory = new MemoryService({ db: this.db, settings: () => this.settings.get().memory, learner: () => this.edition().learner, events: this.events });
    this.guardian.setPrivateValues(() => this.memory.privateValues());
    this.knowledge = new KnowledgeBase({ file: join(this.paths.root, 'knowledge.db'), appVersion: this.platform.appVersion, commands: fbrx1Commands, log: L('knowledge') });
    this.limiter = new RateLimiter(() => this.policy.policy.rateLimits.toolCallsPerMinute);
    this.license = new LicenseService(this.meta, this.platform.licensePublicKeys, this.platform.appVersion, this.platform.devMode, this.events);
    // The edition a computer starts in: a new one opens in Essentials (with its walkthrough); one set up before
    // Essentials existed keeps what it had (up to what it may run now). One set up before 2.0 starts its Pro trial
    // (Pro is bought from 2.0).
    const setUpBefore = this.meta.get<Tier>('edition.chosen') != null || this.settings.get().general.onboardingComplete;
    if (this.meta.get<Tier>('edition.chosen') == null) {
      const tried = this.platform.devMode ? parseTier(process.env.FBRX_EDITION) : null;
      this.meta.set('edition.chosen', this.platform.devMode ? (tried ?? 'blackhole') : this.settings.get().general.onboardingComplete ? 'ultra' : 'essentials');
      if (this.settings.get().general.onboardingComplete) this.meta.set('edition.tourDone', true);
    }
    this.license.beginV2(setUpBefore && !this.platform.devMode);
    this.registry = new ToolRegistry(this.db);
    this.gate = new ToolGate({
      registry: this.registry,
      policy: this.policy,
      guardian: this.guardian,
      approvals: this.approvals,
      redactor: this.redactor,
      audit: this.audit,
      license: this.license,
      limiter: this.limiter,
      log: L('gate'),
      agentToolsBlocked: () => (this.edition().learner ? 'The learning helper on student computers does not use tools' : null),
    });
    this.conversations = new ConversationStore(this.db);
    this.attachments = new AttachmentStore({ db: this.db, root: join(this.paths.workspace, 'Attachments'), log: L('attachments') });
    const dirs = () => ({ ...this.platform.specialDirs(), workspace: this.paths.workspace, data: this.paths.root });
    this.output = new OutputFolder({ settings: this.settings, policy: this.policy, workspace: this.paths.workspace, dirs });
    this.snapshots = new ScreenSnapshots({ folder: () => expandPathVars(this.settings.get().snapshot.folder, dirs()), events: this.events, log: L('snapshots'), images: () => this.platform.images });
    this.models = new ModelManager(this.db, this.paths.models, () => this.settings.get().runtime.modelId, L('models'), this.events, {
      meta: this.meta,
      diskFree: async () => ((await diskFreeGb(this.paths.root)) ?? Infinity) * 1024 ** 3,
      // A server keeps room for its virtual machines, backups and updates.
      spareBytes: this.server ? 20e9 : 2e9,
    });
    this.runtime = new LocalRuntime({
      settings: this.settings,
      models: this.models,
      runtimeDir: this.paths.runtime,
      resourcesDir: this.platform.resourcesDir,
      log: L('runtime'),
      events: this.events,
      server: this.server,
    });
    this.starter = new StarterAi({
      models: this.models,
      runtime: this.runtime,
      settings: () => this.settings.get(),
      meta: this.meta,
      events: this.events,
      log: L('starter-ai'),
      use: (id) => this.useLocalModel(id),
      server: this.server,
      // Models go in the data folder, which is there from the first start (the models folder may not be yet).
      diskFree: async () => ((await diskFreeGb(this.paths.root)) ?? 0) * 1024 ** 3,
    });
    // This computer's own requests go to its built-in model before work for other computers on FBRX Mesh.
    this.modelLine = new ModelLine({ capacity: () => 1, hostFirst: () => this.settings.get().mesh.assist.hostFirst });
    this.providers = new ProviderManager({
      settings: this.settings,
      vault: this.vault,
      policy: this.policy,
      license: this.license,
      runtime: this.runtime,
      line: this.modelLine,
      mesh: {
        call: (peerId, method, params, timeoutMs) => this.mesh.call(peerId, method, params, timeoutMs),
        name: (peerId) => this.mesh.devices().find((d) => d.id === peerId)?.name ?? null,
        localOnly: () => this.localOnlyAi(),
      },
      cloud: {
        access: () => this.account.cloudAccess(),
        usage: (signal) => this.account.cloudAi(signal),
        learner: () => this.license.status().ceilingReason === 'learner',
      },
      ...(this.sideApp && this.platform.endpointDataDir ? { endpoint: { call: diggerLinkCall(this.platform.endpointDataDir, this.view ? 'view' : 'digger'), present: () => diggerLinkPresent(this.platform.endpointDataDir!) } } : {}),
    });
    this.agent = new AgentRuntime({
      store: this.conversations,
      providers: this.providers,
      gate: this.gate,
      registry: this.registry,
      policy: this.policy,
      approvals: this.approvals,
      license: this.license,
      settings: this.settings,
      audit: this.audit,
      events: this.events,
      log: L('agent'),
      workspace: this.paths.workspace,
      allowedRoots: () => this.policy.allowedRoots(),
      attachments: this.attachments,
      usage: this.usage,
      halt: () => this.aiHalt(),
      learner: () => {
        const e = this.edition();
        return e.learner ? { vertical: e.vertical } : null;
      },
      onConcern: (category) => this.reportConcern(category),
      memory: { context: (o) => this.memory.context(o), learn: (text) => this.memory.learn(text) },
      skills: { context: (text) => this.skills.context(text) },
      toolkit: { context: (text) => this.toolkit.context(text) },
      personality: { prompt: () => this.personality.prompt(), command: (text) => this.personality.command(text) },
      computer: (cloud) => this.learning?.profile(cloud) ?? null,
      assist: {
        canHandoff: (trigger) => this.assist.canHandoff(trigger),
        handoff: (h) => this.assist.handoff(h),
      },
      onServer: this.server,
      // An AI Node's core (FBRX Server Node: its setup says so): it runs the agent its server's chats name.
      onNode: this.server && process.env.FBRX_NODE === '1',
      localOnly: () => this.localOnlyAi(),
      // Hermes Agent behind the chat: its session for each chat is kept here, to carry on in.
      hermes: {
        run: (o) => this.hermes.run(o),
        session: (conversationId) => this.meta.get<string>(`hermes.session.${conversationId}`),
        remember: (conversationId, sessionId) => this.meta.set(`hermes.session.${conversationId}`, sessionId),
      },
      // Claude Code, Codex and Gemini CLI behind the chat: the same, each app with its own session for each chat.
      cli: {
        run: (app, o) => this.cliAgents.run(app, o),
        session: (app, conversationId) => this.meta.get<string>(`cli.session.${app}.${conversationId}`),
        remember: (app, conversationId, sessionId) => this.meta.set(`cli.session.${app}.${conversationId}`, sessionId),
      },
      brief: () => this.outsideBrief(),
      // Agents in AI Nodes (FBRX Server): FBRX Virtual has the node answer; the node's chat for each chat is kept here.
      ...(this.server && this.nodeRelay
        ? {
            nodes: {
              run: (r: NodeRelayRequest, o: { signal: AbortSignal; onEvent: (e: NodeRelayEvent) => void }) => this.nodeRelay!.run(r, o),
              session: (agentId: string, conversationId: string) => this.meta.get<string>(`node.session.${agentId}.${conversationId}`),
              remember: (agentId: string, conversationId: string, sessionId: string) => this.meta.set(`node.session.${agentId}.${conversationId}`, sessionId),
            },
          }
        : {}),
      // Chats on an FBRX Server: FBRX Endpoint only (a server, Digger and View chat here).
      ...(this.server || this.sideApp
        ? {}
        : {
            server: {
              name: (id: string) => this.chatServers().find((x) => x.id === id)?.name ?? null,
              call: <T>(id: string, method: string, params: unknown, timeoutMs?: number) => this.mesh.call<T>(id, method, params, timeoutMs),
              link: (conversationId: string) => this.meta.get<{ server: string; chat: string | null }>(`serverchat.link.${conversationId}`),
              setLink: (conversationId: string, link: { server: string; chat: string | null }) => this.meta.set(`serverchat.link.${conversationId}`, link),
              person: () => this.chatPerson(),
            },
          }),
    });
    this.learning = new ComputerLearning({
      events: this.events,
      log: L('learning'),
      meta: this.meta,
      agent: () => this.learningAgent(),
      // The desktop app once set up; FBRX Server and FBRX Digger have no persona or setup to learn after.
      enabled: () => this.platform.shell === 'desktop' && !this.server && !this.sideApp && this.settings.get().general.onboardingComplete,
      read: {
        inventory: () => systemInventory(true),
        network: () => this.learnNetwork(),
        fbrx: () => this.learnFbrx(),
        user: () => userInfo().username || null,
      },
      prepare: (agent, report, signal) => this.prepareAgent(agent, report, signal),
      warm: (report, signal) => this.agent.warmUp({ signal, onReading: (read, of) => of > 0 && report(`Reading its instructions and tools (${Math.min(100, Math.round((read / of) * 100))}%)`) }),
      // The backup AIs (AI models → Who answers your chats → Change) practise taking over once each, when they are
      // chosen.
      backups: () => this.backupAgents().flatMap((b) => (b.agent ? [b.agent] : [])),
      prepareBackup: async (agent, report, signal) => {
        const { provider, config } = this.providers.resolve(agent.providerId, agent.model || undefined);
        if (config.type === 'local-runtime' && !this.runtime.isRunning) {
          report('Starting the model on this computer');
          const st = await this.runtime.start();
          if (st.state !== 'running') throw new Error(st.message ?? 'The model did not start');
          return;
        }
        report(`Checking that ${agent.label} answers`);
        const h = await provider.health(signal);
        if (!h.ok) throw new Error(h.message ?? `${agent.label} did not answer`);
      },
      warmBackup: (agent, report, signal) =>
        this.agent.warmUp({ signal, providerId: agent.providerId, model: agent.model, onReading: (read, of) => of > 0 && report(`Reading its instructions and tools (${Math.min(100, Math.round((read / of) * 100))}%)`) }),
      rehearse: (agent, report, signal) => this.agent.rehearseHandover({ providerId: agent.providerId, model: agent.model, signal, onStatus: report }),
      // The agents from outside behind the chat, each checked on its first go (Sam, 2026-12-08).
      chatAgents: () => this.outsideAgents().map((c) => ({ key: chatAgentKey(c), providerId: c.kind, model: c.model ?? '', label: outsideName(c.kind), where: 'this computer', cloud: true })),
      findChatAgent: async (a) => {
        const s = a.providerId === 'hermes' ? await this.hermes.status(undefined, { fresh: true }) : await this.cliAgents.status(a.providerId as CliAgent, { fresh: true });
        if (!s.found || (s.error && !('signedIn' in s))) throw new Error(s.error ?? `${a.label} is not on this computer`);
        // Its version, with its name when the version does not say it ("2.1.337 (Claude Code)" does).
        return s.version?.toLowerCase().includes(a.label.toLowerCase()) ? s.version : [a.label, s.version].filter(Boolean).join(', ');
      },
      chatAgentSignedIn: async (a) => {
        if (a.providerId === 'hermes') return 'Hermes Agent uses its own setup and keys';
        const s = await this.cliAgents.status(a.providerId as CliAgent);
        if (s.signedIn === false) throw new Error(s.error ?? `${a.label} is not signed in`);
        return s.signedIn ? `Signed in with ${s.account ?? 'its own account'}` : 'It did not say: FBRX asks it a first question to see';
      },
      askChatAgent: async (a, signal) => {
        const prompt = [this.outsideBrief(), 'FBRX is checking that you can answer its chat. Without running anything or changing anything, in one or two sentences: which computer are you on, and what is FBRX?'].filter(Boolean).join('\n\n');
        const started = Date.now();
        const o = { prompt, cwd: this.paths.workspace, signal, onEvent: () => undefined };
        const r = a.providerId === 'hermes' ? await this.hermes.run(o) : await this.cliAgents.run(a.providerId as CliAgent, { ...o, model: a.model || null });
        if (!r.ok) throw new Error(r.error ?? `${a.label} did not answer`);
        return { text: r.text, seconds: (Date.now() - started) / 1000 };
      },
    });
    this.automations = new AutomationService({
      db: this.db,
      agent: this.agent,
      events: this.events,
      log: L('automations'),
      audit: this.audit,
      notify: (n) => this.notify(n),
      blocked: () => {
        const e = this.edition();
        if (e.learner) return 'Automations are not on student computers';
        return e.tier === 'essentials' ? 'Automations come with FBRX Endpoint Pro (Settings → Edition)' : null;
      },
      takenHotkeys: () => {
        const s = this.settings.get();
        return [s.spotlight.hotkey, s.clipboard.hotkey, s.presenter.hotkey, s.snapshot.hotkey, s.snapshot.printScreen ? 'PrintScreen' : '', ...s.keyMacros.map((m) => m.hotkey)].filter(Boolean);
      },
    });
    const urlCheck = (u: string) => checkUrl(u, this.policy.policy.network);
    this.plugins = new PluginHost({
      db: this.db,
      pluginsDir: this.paths.plugins,
      pluginDataDir: this.paths.pluginData,
      tmpDir: this.paths.tmp,
      workerPath: this.platform.pluginWorkerPath,
      sandbox: this.platform.sandboxPlugins,
      appVersion: this.platform.appVersion,
      registry: this.registry,
      vault: this.vault,
      audit: this.audit,
      checkUrl: urlCheck,
      notify: (title, body, source) => this.notify({ title, body, level: 'info', source }),
      log: L('plugins'),
      calendar: (from, to) =>
        this.calendar.events(from, to).map((e) => ({ title: e.title, start: e.start, end: e.end, allDay: e.allDay, location: e.location, showAs: e.showAs, cancelled: e.cancelled, calendar: e.calendarName })),
      events: this.events,
    });
    this.connectors = new ConnectorHub({
      db: this.db,
      registry: this.registry,
      vault: this.vault,
      audit: this.audit,
      license: this.license,
      log: L('connectors'),
      events: this.events,
      appVersion: this.platform.appVersion,
    });
    this.backup = new BackupService({
      db: this.db,
      meta: this.meta,
      paths: this.paths,
      vault: this.vault,
      keychain: this.platform.keychain,
      settings: this.settings,
      audit: this.audit,
      log: L('backup'),
      appVersion: this.platform.appVersion,
      device: () => ({ name: this.deviceName(), hostname: hostname(), platform: osPlatform(), deviceId: this.fleet?.deviceId ?? null }),
      notify: (title, body, level) => this.notify({ title, body, level, source: 'backup' }),
      requestRestart: (reason) => this.platform.requestRestart(reason),
      canSchedule: () => this.license.has('backup.scheduled'),
    });
    this.screen = new ScreenHost({
      share: () => this.platform.screenShare ?? null,
      audit: (action, outcome, details) => this.audit.append({ category: 'security', action, actor: String(details.who ?? 'remote'), outcome, details }),
      notify: (title, body) => this.notify({ title, body, level: 'info', source: 'screen' }),
    });
    this.fleet = new FleetAgent({
      screen: this.screen,
      db: this.db,
      meta: this.meta,
      vault: this.vault,
      settings: this.settings,
      policy: this.policy,
      license: this.license,
      audit: this.audit,
      events: this.events,
      log: L('fleet'),
      tmpDir: this.paths.tmp,
      updates: this.platform.updates,
      facts: () => deviceFacts(this.platform.appVersion, this.deviceName(), this.meta.get<string>('install.id') ?? undefined),
      heartbeatStatus: () => this.heartbeatStatus(),
      executeCommand: (cmd) => this.executeRemoteCommand(cmd),
      onMessage: (msg) => {
        this.helpdesk.onPush(msg);
        this.messages.onPush(msg);
        if (msg.type === 'mesh.roster') void this.orgMesh.sync();
        if (msg.type === 'org.alert') this.alerts.fromOrganisation(msg.alertId, msg.alert, msg.acknowledged);
      },
    });
    this.account = new AccountService({
      meta: this.meta,
      vault: this.vault,
      license: this.license,
      audit: this.audit,
      events: this.events,
      log: L('account'),
      defaultServer: this.platform.accountServer ?? '',
      device: () => ({
        name: this.deviceName(),
        kind: 'computer',
        platform: ({ win32: 'Windows', darwin: 'macOS', linux: 'Linux' } as Record<string, string>)[process.platform] ?? process.platform,
        appVersion: this.platform.appVersion,
        installId: this.meta.get<string>('install.id') ?? undefined,
      }),
      enroll: (serverUrl, token, fingerprint, actor) => this.fleet.enroll(serverUrl, token, undefined, actor, undefined, fingerprint ?? undefined),
      enrolled: () => this.fleet.enrolled,
      fleetDevice: () => this.fleet.credentials(),
      syncFleet: () => this.fleet.sync(),
    });
    this.localAccount = new LocalAccountService(this.meta, this.audit, this.events);
    // Support mode: a signed pass elevates this computer; the license and settings services read its state.
    this.support = new SupportService({
      meta: this.meta,
      license: this.license,
      publicKeys: this.platform.licensePublicKeys,
      audit: this.audit,
      events: this.events,
      log: L('support'),
      installId: () => this.meta.get<string>('install.id') ?? '',
      allowed: () => !this.fleet.enrolled || this.settings.get().support.allowOnManaged,
      report: (message, data) => this.fleet.enrolled && this.fleet.reportEvent({ kind: 'alert', severity: 'warning', message, data, at: new Date().toISOString() }),
      tenantId: () => (this.fleet.enrolled ? (this.meta.get<string>('fleet.tenantId') ?? null) : null),
      appMajor: parseSemver(this.platform.appVersion)?.major ?? 0,
    });
    this.settings.setSupportActive(() => this.support.status().active);
    this.settings.onChange(() => this.support.settingsChanged());
    this.browser = new BrowserService(
      this.meta,
      this.events,
      () => this.settings.get(),
      () => this.settings.get().protection.provider === 'shield',
      () => this.edition().learner,
    );
    this.helpdesk = new Helpdesk({
      fleet: this.fleet,
      events: this.events,
      log: L('helpdesk'),
      requesterName: () => this.settings.get().profile.name || this.deviceName(),
      diagnostics: () => this.ticketDiagnostics(),
      notify: (title, body) => this.notify({ title, body, level: 'info', source: 'helpdesk' }),
    });
    this.helpdeskAssist = new HelpdeskAssistHost({
      mode: () => this.settings.get().helpdesk.assist,
      approvals: this.approvals,
      approvalSeconds: () => Math.max(this.policy.policy.approvals.timeoutSeconds, 180),
      diagnostics: async () => {
        // All at once: each one asks the system (PowerShell on Windows), which takes seconds.
        const [base, top, prot] = await Promise.all([
          this.ticketDiagnostics(),
          this.monitor.processes({ sort: 'cpu', limit: 8 }).catch(() => null),
          // Protection as it is now (a few seconds at most: the antivirus is asked again).
          Promise.race([this.protection.status().catch(() => null), sleep(5000).then(() => null)]),
        ]);
        return {
          ...base,
          busiestApps: top?.list.map((x) => ({ name: x.name, pid: x.pid, cpuPct: x.cpu, memoryMb: Math.round(x.memBytes / 1048576) })) ?? [],
          protection: prot ? { name: prot.active.name, state: prot.state, realtime: prot.realtime, threats: prot.threats } : this.protection.summary(),
          checkedAt: new Date().toISOString(),
        };
      },
      ask: async (prompt, actor) => {
        const r = await this.agent.runToCompletion({ message: prompt, origin: 'remote', actor });
        return { status: r.status, answer: r.answer, error: r.error };
      },
      run: async (command, actor, consent) => {
        const r = await this.gate.invoke('shell.run', { command }, { origin: consent === 'approved' ? 'user' : 'remote', actor });
        return { ok: r.ok, status: r.status, output: r.output, error: r.error };
      },
      notify: (title, body) => this.notify({ title, body, level: 'info', source: 'helpdesk', open: 'approvals' }),
      agentName: () => this.settings.get().ai.agentName,
    });
    this.localApi = new LocalApiServer({
      call: (m, p, ctx) => this.call(m, p, ctx),
      events: this.events,
      tokens: () => this.localApiTokens(),
      settings: this.settings,
      log: L('localapi'),
      appVersion: this.platform.appVersion,
      // FBRX Server (2.8.0): AI Nodes' apps reach their AI provider through FBRX Virtual, with the key added here.
      ...(this.server
        ? {
            forward: async (o: { providerId: string; path: string; req: IncomingMessage; res: ServerResponse; signal: AbortSignal }) => {
              const provider = this.providers.configs().find((x) => x.id === o.providerId);
              if (!provider) {
                o.res.writeHead(404, { 'content-type': 'application/json' });
                return void o.res.end(JSON.stringify({ error: { type: 'fbrx_forward', message: `This server has no AI provider ${o.providerId}` } }));
              }
              const key = provider.apiKeySecret && this.vault.isUnlocked ? (this.vault.get(provider.apiKeySecret) ?? null) : null;
              await forwardToProvider({ provider, key, block: this.providers.blockReason(provider), path: o.path, req: o.req, res: o.res, signal: o.signal });
            },
          }
        : {}),
    });
    this.services = new ServiceManager(L('services'), this.events, () => this.audit);

    // Command center
    this.workspace = new WorkspaceStore(this.db, this.events);
    this.monitor = new SystemMonitor(this.events, L('monitor'));
    this.files = new FileBrowser(() => this.platform.specialDirs());
    this.terminal = new TerminalSessions(this.events, () => this.platform.specialDirs().home);
    this.spotlight = new Spotlight({
      meta: this.meta,
      workspace: this.workspace,
      webSearch: () => this.settings.get().spotlight.webSearch,
      fileSearch: () => this.settings.get().spotlight.fileSearch,
      easterEggs: () => funEnabled(this.settings.get(), this.license.status().tier),
    });
    this.vendors = new VendorDb({
      builtinFile: this.platform.vendorDbFile ?? null,
      userFile: join(this.paths.root, 'oui-vendors.tsv.gz'),
      legacyFile: join(this.paths.root, 'oui-vendors.txt'),
      internet: () => this.internetAllowed(),
    });
    this.net = new NetDiag({ db: this.db, events: this.events, vendors: this.vendors, internet: () => this.internetAllowed() });
    const vpnDriver: VpnDriver =
      process.platform === 'win32'
        ? new WindowsVpnDriver({ run: exec, elevate: (script) => runElevated(script, { workDir: this.paths.tmp }) })
        : process.platform === 'darwin'
          ? new MacVpnDriver({ run: exec })
          : new LinuxVpnDriver({ run: exec, root: process.getuid?.() === 0 });
    this.vpn = new VpnService({
      db: this.db,
      meta: this.meta,
      vault: this.vault,
      events: this.events,
      dir: join(this.paths.tmp, 'vpn'),
      driver: vpnDriver,
      ping: async (host) => {
        const r = await this.net.ping(host, 2, 1500);
        return { ok: r.received > 0, ms: r.avg };
      },
      computers: async () => (await this.mesh.networkComputers()).map((c) => ({ id: c.id, name: c.name, addresses: c.addresses, roles: this.mesh.rolesOf(c.id) })),
      meshAnswers: (id) => this.mesh.hello(id).then(() => true),
    });
    this.netenv = new NetEnvironments({ meta: this.meta, vault: this.vault, events: this.events, log: L('netenv'), unavailable: () => this.blackHoleOnly('Network environments') });
    this.calendar = new CalendarService({
      db: this.db,
      vault: this.vault,
      events: this.events,
      log: L('calendar'),
      settings: () => this.settings.get().calendar,
      locked: () => this.settings.effective().locked,
      builtInClientId: this.platform.microsoftClientId ?? null,
      internet: () => this.internetAllowed(),
      notify: (title, body) => this.notify({ title, body, level: 'info', source: 'calendar' }),
      sources: {
        projects: () => this.workspace.listProjects(),
        tasks: () => this.workspace.listTasks(),
        note: (id) => {
          try {
            return this.workspace.getNote(id);
          } catch {
            return null;
          }
        },
        task: (id) => {
          try {
            return this.workspace.getTask(id);
          } catch {
            return null;
          }
        },
        automations: () => this.automations.list(),
      },
    });
    this.shield = new Shield({
      db: this.db,
      meta: this.meta,
      dir: join(this.paths.root, 'shield', 'quarantine'),
      log: L('shield'),
      settings: () => this.settings.get().protection.shield,
      ultra: () => !this.ultraOnly('FBRX Shield extras'),
      internet: () => this.internetAllowed(),
      secret: (name) => {
        try {
          return this.vault.isUnlocked ? this.vault.get(name) : undefined;
        } catch {
          return undefined;
        }
      },
      // FBRX's own folders: its data, where it is installed and its update cache, and its whole-computer image files.
      skip: () => [this.paths.root, ...(this.platform.ownDirs?.() ?? []), ...(process.platform === 'win32' ? [join(process.env.ProgramData ?? 'C:\\ProgramData', 'FBRX')] : [])],
      landing: () => {
        const d = this.platform.specialDirs();
        // Never the home folder itself (some systems report it as Downloads).
        return [d.downloads, d.desktop].filter((x) => x && x !== d.home);
      },
      onDetection: (d) => this.protection.onDetection(d),
    });
    this.protection = new ProtectionService({
      shield: this.shield,
      meta: this.meta,
      events: this.events,
      log: L('protection'),
      settings: () => this.settings.get().protection,
      locked: () => this.settings.effective().locked,
      setProvider: (provider) => void this.settings.update({ protection: { provider } }),
      dirs: () => this.platform.specialDirs(),
      alert: (rule, title, body, key) => void this.alerts.fire(rule, title, body, { key }).catch((err) => this.log.debug('Alert failed', { rule, error: errorMessage(err) })),
      settle: (rule, keys) => void this.alerts.settle(rule, keys),
      resolve: (ids) => ids.forEach((id) => this.alerts.resolve('shield_threat', id)),
      notify: (title, body) => this.notify({ title, body, level: 'info', source: 'alerts' }),
    });
    this.imageBackup = new ImageBackupService({
      platform: process.platform,
      dir: join(process.env.ProgramData ?? 'C:\\ProgramData', 'FBRX', 'Time'),
      ps: (script, timeoutMs) => runPs(script, timeoutMs),
      elevated: (script, o) => runElevated(script, { timeoutMs: o?.timeoutMs }),
      audit: (action, outcome, details) => this.audit.append({ category: 'system', action, actor: 'user', outcome, details }),
      log: L('time'),
    });
    this.trophies = new Trophies({ meta: this.meta, events: this.events, enabled: () => funEnabled(this.settings.get(), this.license.status().tier) });
    this.migrator = new Migrator({
      events: this.events,
      log: L('migrate'),
      audit: (action, outcome, details) => this.audit.append({ category: 'files', action, actor: 'user', outcome, details }),
    });
    this.codelab = new CodeLab(join(this.paths.root, 'codelab'));
    this.voice = new VoiceModels({ dir: join(this.paths.root, 'voice'), events: this.events, log: L('voice'), internet: () => this.internetAllowed() });
    this.release = new ReleaseChecker({
      appVersion: this.platform.appVersion,
      dataRoot: this.paths.root,
      settings: () => this.settings.get(),
      skip: (version) => this.settings.update({ updates: { skipVersion: version } }),
      events: this.events,
      log: L('release'),
      internet: () => this.internetAllowed(),
      notify: (title, body, version) => this.alerts.fire('update_available', title, body, { key: version }),
      flavor: this.platform.flavor,
      quiet: () => !this.presenterStatus().active && this.agent.activeCount === 0 && this.idleSeconds() >= 300,
    });
    this.apps = new AppRegistry({
      self: this.digger ? 'digger' : this.view ? 'view' : 'os',
      dataDir: this.paths.root,
      appsDir: this.platform.shell === 'desktop' ? (this.platform.appsDir ?? null) : null,
      version: this.platform.appVersion,
      exec: this.platform.shell === 'desktop' ? (this.platform.appExec ?? null) : null,
      tier: () => this.license.status().tier,
      releases: () => this.release.apps(),
      dirs: this.platform.shell === 'desktop' ? { downloads: this.platform.specialDirs().downloads, home: this.platform.specialDirs().home } : undefined,
      log: (msg, meta) => L('apps').info(msg, meta),
    });
    // One license: FBRX Digger and FBRX View run at the edition FBRX Endpoint's license gives this computer (both come
    // with Ultra).
    if (this.sideApp) this.license.borrowFrom(() => this.apps.endpointLicense());
    // FBRX/1 runs every command through the same API as the app, as the person at the computer (cli.exec is user-only).
    this.cli = new Fbrx1Cli({
      call: (method, params) => this.call(method, params ?? {}, { origin: 'user', actor: 'fbrx1' }),
      user: () => {
        try {
          return userInfo().username;
        } catch {
          return 'user';
        }
      },
      host: () => this.deviceName().replace(/\s+/g, '-'),
    });
    this.consoles = new DeviceConsoles({
      events: this.events,
      meta: this.meta,
      vault: this.vault,
      home: () => this.platform.specialDirs().home,
      audit: (action, outcome, details) => this.audit.append({ category: 'console', action, actor: 'user', outcome, details }),
    });
    this.consoleFiles = new ConsoleFiles({
      sftp: (id) => this.consoles.sftp(id),
      saveDir: () => join(this.platform.specialDirs().downloads, 'FBRX View'),
      allowed: () => this.settings.get().view.files,
      target: (id) => {
        const s = this.consoles.list().find((c) => c.id === id);
        return s ? `sftp://${s.username ? `${s.username}@` : ''}${s.host}:${s.port}` : id;
      },
      audit: (action, target, details) => this.audit.append({ category: 'console', action, actor: 'user', target, outcome: 'success', details }),
      progress: (p) => this.events.emit('console.files.progress', p),
    });
    this.mesh = new MeshService(this.db, this.events, L('mesh'), {
      screen: this.screen,
      appVersion: this.platform.appVersion,
      ultra: () => !this.ultraOnly('Mesh extras'),
      deviceName: () => this.deviceName(),
      settings: () => this.settings.get().mesh,
      keyPair: () => this.meshKeyPair(),
      mobileDir: this.platform.meshMobileDir ?? null,
      status: () => this.meshStatusSummary(),
      home: () => this.meshHome(),
      models: async () => ({ current: this.settings.get().runtime.modelId || null, installed: this.models.installed().map((m) => ({ id: m.id, name: m.name, sizeBytes: m.sizeBytes })) }),
      useModel: async (id, by) => {
        if (!this.models.installed().some((m) => m.id === id)) throw new CoreError('NOT_FOUND', 'That model is not on this computer');
        await this.useLocalModel(id);
        this.audit.append({ category: 'user', action: 'runtime.useModel', actor: by, target: id, outcome: 'success' });
        return { current: id };
      },
      approvals: () => this.approvals.list(),
      resolveApproval: (id, decision, by) => this.approvals.resolve(id, decision, by),
      requestApproval: async (deviceName, prompt, deviceId) => {
        const r = await this.approvals.request(
          {
            runId: null,
            tool: 'mesh.ask',
            toolTitle: `Request from ${deviceName}`,
            risk: 'execute',
            input: { deviceId, prompt },
            reason: `${deviceName} asks ${this.settings.get().ai.agentName} to do something on this computer`,
            origin: 'remote',
            findings: [],
          },
          this.policy.policy.approvals.timeoutSeconds,
        );
        return r.decision === 'approve';
      },
      runAsk: async (prompt, deviceName, onTool) => {
        const off = this.events.on('agent', (e) => {
          if (e.type === 'tool.updated' && e.call.status === 'running') onTool(e.call.name);
        });
        try {
          const r = await this.agent.runToCompletion({ message: prompt, origin: 'remote', actor: `mesh:${deviceName}` });
          return { answer: r.answer, status: r.status, error: r.error };
        } finally {
          off();
        }
      },
      tasks: () => this.workspace.listTasks(),
      saveTask: (t) => this.workspace.saveTask(t),
      notes: () => this.workspace.listNotes(),
      saveNote: (n) => this.workspace.saveNote(n),
      alerts: () => this.alerts.inbox({ limit: 50 }),
      notify: (title, body) => this.notify({ title, body, level: 'info', source: 'mesh' }),
      system: (cmd) => this.spotlight.system(cmd),
      audit: (action, actor, outcome, details) => this.audit.append({ category: 'mesh', action, actor, outcome, details }),
      assist: (device, method, params) => this.assist.handle(device, method, params),
      lend: (device, method, params) => this.lender.handle(device, method, params),
      ...(this.server ? { serverChat: (device: Parameters<ServerChatHost['handle']>[0], method: string, params: unknown) => this.serverChat!.handle(device, method, params) } : {}),
      sync: (device, method, params) => this.sync.handle(device, method, params),
      // A gate's FBRX MiniDome saw something coming from this computer: an alert here (critical when it is serious).
      networkFinding: (device, f) =>
        void this.alerts
          .fire('network_threat', f.title, `${f.detail}${f.evidence.length ? `\n\n${f.evidence.slice(0, 3).join('\n')}` : ''}\n\nSeen by FBRX MiniDome on ${device.name}. A quick scan with your antivirus is a good next step.`, { key: `${f.kind}:${f.subject ?? ''}`, severity: f.severity === 'serious' || f.severity === 'critical' ? 'critical' : f.severity === 'info' ? 'info' : 'warning' })
          .catch(() => undefined),
      protection: () => this.protection.summary(),
      acceptMessages: () => this.settings.get().messages.enabled,
    });
    this.sync = new SyncService({
      db: this.db,
      events: this.events,
      log: L('sync'),
      device: (id) => this.mesh.devices().find((x) => x.id === id),
      devices: () => this.mesh.devices(),
      call: (id, method, params, timeoutMs) => this.mesh.call(id, method, params, timeoutMs),
      deviceName: () => this.deviceName(),
      audit: (action, actor, outcome, details) => this.audit.append({ category: 'mesh', action, actor, outcome, details }),
    });
    this.messages = new Messages({
      db: this.db,
      events: this.events,
      log: L('messages'),
      mesh: this.mesh,
      fleet: this.fleet,
      settings: () => this.settings.get().messages,
      meshOn: () => this.settings.get().mesh.enabled && this.mesh.running,
      myName: () => this.settings.get().profile.name || this.deviceName(),
      notify: (title, body, open) => this.notify({ title, body, level: 'info', source: 'messages', open }),
    });
    this.serverResources = new ServerResources(this.platform.resourcesDir, () => this.platform.specialDirs().downloads);
    this.orgMesh = new OrgMesh({
      enrolled: () => this.fleet.enrolled,
      roster: () => this.fleet.request<OrgMeshRoster>('GET', '/v1/device/mesh/roster'),
      syncPeers: (peers) => this.mesh.syncOrg(peers),
      meshEnabled: () => this.settings.get().mesh.enabled,
      enableMesh: () => {
        try {
          this.settings.update({ mesh: { enabled: true } });
          this.audit.append({ category: 'mesh', action: 'org.enabled', actor: 'fleet', outcome: 'success', details: {} });
          return true;
        } catch {
          return false;
        }
      },
      log: L('org-mesh'),
    });
    // Joining or leaving an organization, or reconnecting to it: look at its mesh again, and when the signed-in FBRX
    // account is a member there, make this computer theirs (it then runs the edition they were given).
    this.events.on('fleet.changed', (f) => {
      if (f.state === 'online' || f.state === 'unenrolled') void this.orgMesh.sync();
      if (f.state === 'online') void this.account.claim().catch(() => undefined);
    });
    this.servers = new SavedServers({
      meta: this.meta,
      vault: this.vault,
      audit: (action, details) => this.audit.append({ category: 'server', action, actor: 'user', outcome: 'success', details }),
      meshServers: () =>
        this.mesh
          .devices()
          .filter((d) => d.kind === 'desktop')
          .map((d) => ({ name: d.name, host: this.mesh.addressFor(d.id) ?? '', roles: this.mesh.rolesOf(d.id) }))
          .filter((d) => d.host && d.roles.length),
    });
    const dirOs = osPlatform() === 'win32' ? 'windows' : osPlatform() === 'darwin' ? 'mac' : osPlatform() === 'linux' ? 'linux' : null;
    this.directory = new DirectoryClient({
      meta: this.meta,
      vault: this.vault,
      servers: this.servers,
      audit: (action, details) => this.audit.append({ category: 'user', action, actor: 'user', outcome: 'success', details }),
      os: dirOs,
      me: () => userInfo().username,
      computerName: () => this.deviceName(),
      // So the server knows this computer on FBRX Mesh too (for whose chats its Hermes Agent answers).
      meshId: () => {
        try {
          return this.settings.get().mesh.enabled ? this.mesh.identity().fingerprint : null;
        } catch {
          return null;
        }
      },
      readAccounts: (groups) => readAccountsHere(dirOs!, groups),
      run: (plan, local, workDir) => runHere(dirOs!, plan, local, workDir),
      tmpDir: this.paths.tmp,
      notify: (title, body) => this.notify({ title, body, level: 'info', source: 'directory', open: 'settings/directory' }),
    });
    this.meshNetwork = new MeshNetwork({
      settings: () => this.settings.get().mesh.network,
      port: () => this.settings.get().mesh.port,
      peers: () => this.mesh.devices().filter((d) => d.kind === 'desktop').map((d) => ({ id: d.id, name: d.name, address: this.mesh.addressFor(d.id) })),
      hello: (id) => this.mesh.hello(id),
      elevated: () => runsElevated(),
    });
    this.assistLog = new AssistLog(this.db);
    // Requests the last run left unfinished are written down as such.
    this.assistLog.interrupted();
    this.assist = new MeshAssist({
      settings: () => this.settings.get().mesh.assist,
      ultra: () => !this.ultraOnly('Mesh controllers'),
      modelLine: () => {
        const { capacity: _c, ...st } = this.modelLine.status();
        return st;
      },
      meshRunning: () => this.mesh.running,
      agentName: () => this.settings.get().ai.agentName,
      devices: () => this.mesh.devices(),
      call: (peerId, method, params, timeoutMs) => this.mesh.call(peerId, method, params, timeoutMs),
      agentReady: () => this.assistReady(),
      load: () => {
        const live = this.monitor.current;
        return { cpu: live?.cpu ?? null, memUsedPct: live ? Math.round((live.memUsed / live.memTotal) * 100) : null };
      },
      runHelp: (p) =>
        this.agent.start({
          message: p.message,
          conversationId: p.conversationId ?? undefined,
          title: p.title,
          origin: 'remote',
          actor: `mesh-assist:${p.peerName}`,
          limits: { maxSteps: p.maxSteps, tools: p.tools, assist: false },
        }),
      onTool: (runId, cb) =>
        this.events.on('agent', (e) => {
          if (e.type === 'tool.updated' && e.runId === runId && e.call.status === 'running') cb(e.call.name);
        }),
      cancelRun: (runId) => void this.agent.cancel(runId),
      approve: async (p) => {
        const r = await this.approvals.request(
          { runId: null, tool: 'mesh.assist', toolTitle: p.title, risk: 'execute', input: p.input, reason: p.reason, origin: 'remote', findings: [] },
          this.policy.policy.approvals.timeoutSeconds,
          p.signal,
        );
        return r.decision === 'approve';
      },
      audit: (action, actor, outcome, details) => this.audit.append({ category: 'mesh', action, actor, outcome, details }),
      emit: (session) => this.events.emit('mesh.assist', session),
      record: (session) => this.assistLog.record(session),
      whoAmI: () => {
        const a = this.account.status();
        return { name: a.signedIn ? a.name : null, email: a.signedIn ? a.email : null, user: systemUser() };
      },
      paused: { get: () => this.meta.get<boolean>(ASSIST_PAUSED) ?? false, set: (v) => this.meta.set(ASSIST_PAUSED, v) },
      log: L('mesh'),
    });
    this.lender = new ModelLender({
      // FBRX Digger and FBRX View on this computer are the person's own apps: they think with this computer's AI
      // without asking.
      accepts: (peer) => (peer.id === DIGGER_PEER.id || peer.id === VIEW_PEER.id ? { mode: 'auto', reason: null } : this.assist.acceptance(peer, false)),
      resolve: (model) => this.providers.resolve(undefined, model),
      models: (providerId) => this.providers.models(providerId),
      reasoning: () => this.settings.get().ai.localThinking,
      approve: async (p) => {
        const r = await this.approvals.request(
          { runId: null, tool: 'mesh.assist', toolTitle: p.title, risk: 'execute', input: p.input, reason: p.reason, origin: 'remote', findings: [] },
          this.policy.policy.approvals.timeoutSeconds,
        );
        return r.decision === 'approve';
      },
      agentName: () => this.settings.get().ai.agentName,
      audit: (action, actor, outcome, details) => this.audit.append({ category: 'mesh', action, actor, outcome, details }),
    });
    this.serverChat = this.server
      ? new ServerChatHost({
          agentName: () => this.settings.get().ai.agentName,
          unavailable: () => {
            if (this.aiHalt()) return `${this.settings.get().ai.agentName} is on emergency stop on this server`;
            try {
              this.providers.resolve();
              return null;
            } catch (err) {
              return errorMessage(err);
            }
          },
          start: (p) => {
            const h = this.agent.start({ message: p.message, conversationId: p.conversationId ?? undefined, offline: p.offline, origin: 'remote', actor: p.actor, ...(p.agent ? { agent: p.agent } : {}) });
            if (p.agent) this.setChatAgent(h.conversationId, p.agent);
            return h;
          },
          exists: (id) => this.conversations.exists(id),
          setOffline: (id, offline) => void this.conversations.setOffline(id, offline),
          owner: (id) => this.meta.get<string>(`serverchat.owner.${id}`),
          setOwner: (id, peerId) => this.meta.set(`serverchat.owner.${id}`, peerId),
          onAgentEvent: (cb) => this.events.on('agent', cb),
          approvals: () => this.approvals.list(),
          resolveApproval: (id, decision, by) => this.approvals.resolve(id, decision, by),
          cancel: (runId) => void this.agent.cancel(runId),
          mayApprove: (peer) => this.mesh.may(peer, 'approve'),
          agentFor: (peer, person) => {
            const c = this.meta.get<AgentComputers>(SERVER_AGENTS);
            // The console has not said yet (a server just updated): the server's own agent, as before.
            if (!c) return undefined;
            const id = (person ? c.devices[peer.id]?.[person] : undefined) ?? c.all;
            return id ? (c.agents[id] ?? null) : null;
          },
          agents: () => this.settings.get().ai.agents.map((a) => a.kind).filter((k): k is 'hermes' | 'fbrx' => k === 'hermes' || k === 'fbrx'),
          audit: (action, actor, outcome, details) => this.audit.append({ category: 'mesh', action, actor, outcome, details }),
        })
      : null;
    this.diggerLink =
      !this.sideApp && !this.server && this.platform.shell === 'desktop'
        ? new DiggerLinkServer({
            dir: this.paths.root,
            handle: async (method, params, app) => {
              if (this.aiHalt()) throw new CoreError('FORBIDDEN', 'The AI is stopped on FBRX Endpoint (emergency stop)');
              return this.lender.handle(app === 'view' ? VIEW_PEER : DIGGER_PEER, method, params);
            },
            log: L('digger-link'),
          })
        : null;
    this.alerts = new AlertEngine({
      db: this.db,
      meta: this.meta,
      events: this.events,
      log: L('alerts'),
      settings: () => this.settings.get(),
      monitor: this.monitor,
      workspace: this.workspace,
      notify: (title, body, level, ruleId) => this.notify({ title, body, level, source: ruleId === 'update_available' ? 'updates' : 'alerts', open: ruleId === 'update_available' ? (this.sideApp ? 'settings/updates' : 'updates/fbrx') : 'alerts' }),
      toMobile: (a) => this.mesh.pushAlert(a),
      // The FBRX Alert itself rides along, so FBRX Command keeps one problem from its alert to its all-clear.
      toOrganisation: (a, v) => {
        if (!this.fleet.enrolled) return false;
        const over = v.state === 'resolved';
        this.fleet.reportEvent({ kind: 'alert', severity: over ? 'info' : a.severity, message: `${over ? 'All clear: ' : ''}${a.title}: ${a.body}`.slice(0, 2000), data: { ruleId: a.ruleId, fbrxAlert: v }, at: v.sentAt });
        return true;
      },
      secret: (name) => (this.vault.isUnlocked ? this.vault.get(name) : undefined),
      meshPeers: () => (this.mesh.running ? this.mesh.peers() : []),
      editionNotice: () => this.trialNotice(),
      // FBRX Digger tells about the network only; the internet connection too where FBRX OS is not on this computer
      // (so it is said once). Drives, processor, memory, battery and security are FBRX OS's to tell.
      // FBRX View tells only about itself (a new version, an approval waiting).
      allow: this.digger ? (id) => DIGGER_ALERTS.has(id) || (NET_ALERTS.has(id) && !this.apps.installed().includes('os')) : this.view ? (id) => VIEW_ALERTS.has(id) : undefined,
      app: this.digger ? 'fbrx-digger' : this.view ? 'fbrx-view' : 'fbrx-os',
    });
    this.aicoord = new AiCoordination({
      shim: () => {
        const s = this.platform.mcpShim;
        return s ? { command: s.command, args: s.args, env: { ...(s.env ?? {}), FBRX_DATA_DIR: this.paths.root } } : null;
      },
      localApiRunning: () => this.localApi.running,
    });

    this.api = { ...buildCoreApi(this), ...buildExtApi(this) };
    this.registerServices();
    this.wire();
  }

  static async create(opts: KernelOptions): Promise<Kernel> {
    // Before anything starts a process: no console windows flashing up on Windows.
    installConsoleGuard();
    return new Kernel(opts);
  }

  deviceName(): string {
    return this.settings.get().general.deviceName || hostname();
  }

  private notify(n: NotificationEvent) {
    this.events.emit('notification', n);
  }

  // ------------------------------------------------------------------------------- presenter-safe mode

  private externalDisplay = false;
  /** Turned off by hand while the automatic switch had it on; cleared when the extra screen goes away. */
  private presenterSnoozed = false;
  private lastPresenter = '';

  presenterStatus(): PresenterStatus {
    const p = this.settings.get().presenter;
    const auto = p.auto && this.externalDisplay && !this.presenterSnoozed;
    const active = p.enabled || auto;
    return { active, reason: p.enabled ? 'manual' : auto ? 'display' : null, externalDisplay: this.externalDisplay, hideNotifications: p.hideNotifications, maskClipboard: p.maskClipboard, blurPrivate: p.blurPrivate };
  }

  /** Emits presenter.changed when what presenter-safe mode does has changed. */
  private presenterChanged() {
    const st = this.presenterStatus();
    const key = JSON.stringify(st);
    if (key === this.lastPresenter) return;
    this.lastPresenter = key;
    this.events.emit('presenter.changed', st);
  }

  /** The desktop shell reports whether a second screen or projector is connected. */
  setExternalDisplay(on: boolean): void {
    if (on === this.externalDisplay) return;
    this.externalDisplay = on;
    if (!on) this.presenterSnoozed = false;
    this.presenterChanged();
  }

  async setPresenting(on: boolean, actor: string): Promise<PresenterStatus> {
    const was = this.presenterStatus();
    if (on) {
      this.presenterSnoozed = false;
      if (!was.active) await this.settings.update({ presenter: { enabled: true } });
    } else {
      if (this.settings.get().presenter.enabled) await this.settings.update({ presenter: { enabled: false } });
      if (was.reason === 'display' || (this.settings.get().presenter.auto && this.externalDisplay)) this.presenterSnoozed = true;
    }
    this.audit.append({ category: 'settings', action: on ? 'presenter.on' : 'presenter.off', actor, outcome: 'success' });
    this.presenterChanged();
    return this.presenterStatus();
  }

  private wire() {
    this.disposers.push(
      this.events.on('notification', (n) => {
        try {
          // Notifications switched off, all of them or this kind (Alerts → Notifications).
          if (!shouldNotify(this.settings.get().notifications, n.source)) return;
          // Endpoint Essentials (the AI on its own): nothing about pages it does not have.
          const e = this.edition();
          if (e.tier === 'essentials' && !e.learner && !essentialsNotifies(n.source)) return;
          // Presenting: nothing private pops up on the projector. Urgent ones still say that something needs a look.
          const p = this.presenterStatus();
          if (p.active && p.hideNotifications) {
            if (n.level === 'error') this.platform.notify({ ...n, title: 'FBRX needs your attention', body: 'Open FBRX when you have finished presenting.' });
            return;
          }
          this.platform.notify(n);
        } catch {
          /* headless */
        }
      }),
      this.events.on('settings.changed', () => this.presenterChanged()),
      this.events.on('settings.changed', () => this.calendar.schedule()),
      this.events.on('settings.changed', () => this.protection.applyWatch()),
      // Turned off by the organization: what is open in the Terminal closes too.
      this.events.on('settings.changed', () => {
        if (!this.terminalOff()) return;
        this.terminal.killAll();
        this.consoles.closeAll();
      }),
    );
    this.disposers.push(this.vault.onChange(() => this.updateRedaction()));
    // Licensed features (plugins, connectors, …) start or stop as soon as a license is activated, pushed or revoked.
    this.disposers.push(
      this.events.on('license.changed', () => {
        if (this.started) void this.services.reconcile();
      }),
    );
    this.disposers.push(
      this.registry.onChange(() => {
        this.events.emit('tools.changed', this.registry.list().map((t) => this.gate.describe(t)));
      }),
    );
    this.disposers.push(
      this.settings.onChange((next, prev) => {
        if (!prev || !this.started) return;
        const rt = JSON.stringify(next.settings.runtime) !== JSON.stringify(prev.runtime);
        // A model loading counts: it is stopped too, so the new one does not wait on it (or run beside it).
        if (rt && this.runtime.loadedOrLoading) void this.services.restart('runtime');
        if (JSON.stringify(next.settings.localApi) !== JSON.stringify(prev.localApi)) void this.services.restart('localapi');
      }),
    );
    this.platform.updates?.onStatus((s) => this.events.emit('updates.changed', s));
    this.disposers.push(
      this.settings.onChange((next, prev) => {
        if (!prev || !this.started) return;
        const m = next.settings.mesh;
        if (m.enabled !== prev.mesh.enabled) void this.services.reconcile();
        else if (m.enabled && m.port !== prev.mesh.port) void this.services.restart('mesh');
      }),
    );
    this.disposers.push(
      this.events.on('approval.requested', (a) => {
        if (a.tool !== 'mesh.ask') void this.alerts.fire('approval_waiting', `${a.toolTitle} is waiting for approval`, a.reason.slice(0, 300), { key: a.id });
      }),
    );
    installModelReviewer(this);
  }

  private registerServices() {
    const s = this.services;
    s.register({
      name: 'storage',
      title: 'Storage',
      description: 'SQLite database (WAL) holding local state; secrets inside it are vault-encrypted',
      critical: true,
      start: () => undefined,
      stop: () => undefined,
      health: async () => {
        this.db.get('SELECT 1');
        return { state: 'running' };
      },
    });
    s.register({
      name: 'audit',
      title: 'Audit log',
      description: 'Tamper-evident, hash-chained record of every action',
      critical: true,
      dependsOn: ['storage'],
      start: () => {
        this.audit.append({ category: 'system', action: 'started', actor: 'system', outcome: 'info', details: { version: this.platform.appVersion, shell: this.platform.shell } });
        if (this.restoredThisBoot) {
          this.restoredThisBoot = false;
          this.audit.append({ category: 'backup', action: 'restored', actor: 'system', outcome: 'success', details: { ...(this.meta.get<object>('restore.last') ?? {}), hostname: hostname() } });
        }
      },
      stop: () => {
        this.audit.append({ category: 'system', action: 'stopped', actor: 'system', outcome: 'info' });
      },
    });
    s.register({
      name: 'vault',
      title: 'Credential vault',
      description: 'AES-256-GCM envelope-encrypted secrets bound to the OS keychain',
      critical: true,
      dependsOn: ['storage', 'audit'],
      start: async () => {
        await this.vault.open();
        this.updateRedaction();
      },
      stop: () => undefined,
      health: async () => {
        if (this.vault.isUnlocked) return { state: 'running' };
        const v = this.vault.status();
        // Locked on purpose until the person enters the vault password: not a problem worth an alert.
        if (v.lockReason === 'password' || v.lockReason === 'manual') return { state: 'running', message: 'Locked until you enter the vault password' };
        return {
          state: 'degraded',
          message:
            v.lockReason === 'moved'
              ? `Saved credentials are still in ${v.movedFrom}: open the Vault page to bring them over`
              : v.lockReason === 'keyring'
                ? 'Locked: FBRX OS was started outside the desktop session and cannot reach the keyring. Quit it and open it from the desktop'
                : 'Locked: enter the recovery passphrase on the Vault page',
        };
      },
    });
    s.register({
      name: 'governance',
      title: 'Governance',
      description: 'Policy engine, guardian reviewer, approvals and rate limits for every tool call',
      critical: true,
      dependsOn: ['storage', 'audit'],
      start: () => {
        this.policy.effective();
      },
      stop: () => this.approvals.denyAll('shutdown'),
      health: async () => ({ state: 'running', message: `${this.policy.effective().source} policy, ${this.policy.policy.mode} mode` }),
    });
    s.register({
      name: 'tools',
      title: 'Tool registry',
      description: 'Built-in, plugin and connector tools available to the agent',
      dependsOn: ['governance'],
      start: () => {
        const ws = this.paths.workspace;
        this.registry.registerMany([
          ...fsTools({ workspace: ws, maxFileBytes: () => this.policy.policy.filesystem.maxFileBytes }),
          ...shellTools({ workspace: ws, timeoutSeconds: () => this.policy.policy.shell.timeoutSeconds }),
          ...netTools({ checkUrl: (u) => checkUrl(u, this.policy.policy.network) }),
          ...systemTools({ workspace: ws, notify: (title, body) => this.notify({ title, body, level: 'info', source: 'agent' }), agentName: () => this.settings.get().ai.agentName }),
          ...memoryTools(this.memory),
          ...skillTools(this.skills),
          ...toolkitTools(this.toolkit),
          ...personalityTools(this.personality, () => this.registry.list()),
          ...serverTools(this.servers),
          ...this.toolkit.tools(),
          ...passwordTools({ passwords: this.passwords, offerSave: (d) => this.events.emit('passwords.saveRequested', d) }),
          ...folderTools(this.folders),
          ...knowledgeTools({ kb: this.knowledge, doctor: () => this.doctor(), fix: (id) => this.applyFix(id) }),
          // Bible verses from the texts shipped with FBRX OS (resources/scripture); hidden where they are not.
          ...scriptureTools({ scripture: this.scripture }),
          ...fbrxTools({ status: () => this.status(), recentAudit: (n) => this.audit.query({ limit: n }) }),
          ...workspaceTools(this.workspace),
          // Device consoles and network environments are FBRX Digger's (2.5.0): only its Fabrix has their tools; FBRX
          // View's Fabrix has the consoles' too, for the sessions open in View.
          ...(this.sideApp ? deviceConsoleTools(this.consoles) : []),
          ...(this.digger ? netEnvTools(this.netenv, () => this.blackHoleOnly('Network environments')) : []),
          ...calendarTools(this.calendar, () => this.workspace.listProjects()),
          ...shieldTools(this.protection, this.shield),
          ...meshTools(this.assist, () => {
            const a = this.settings.get().mesh.assist;
            if (!this.mesh.running) return 'The mesh is off';
            return a.agentMayConsult && a.request !== 'off' ? null : 'Mesh Assist does not let the agent consult other computers';
          }),
          ...helpdeskTools(this.helpdesk, () => (this.fleet.enrolled ? null : 'This computer is not part of an organization, so there is no help desk to send to')),
          ...pcTools({ monitor: this.monitor, net: this.net, networkTools: () => this.networkTools(), alerts: this.alerts, virustotalKey: () => (this.vault.isUnlocked ? this.vault.get('VIRUSTOTAL_API_KEY') : undefined), hasTool: (n) => this.registry.get(n) != null }).filter(
            (t) => this.digger || !DIGGER_ONLY_TOOLS.includes(t.name),
          ),
          ...createTools({
            output: this.output,
            renderer: () => this.platform.renderer ?? null,
            images: () => this.settings.get().ai.images,
            imagesEndpoint: (id) => this.providers.endpoint(id),
          }),
          ...webTools({ checkUrl: (u) => checkUrl(u, this.policy.policy.network), search: () => this.settings.get().ai.webSearch, appVersion: this.platform.appVersion }),
        ]);
      },
      stop: () => undefined,
    });
    s.register({
      name: 'plugins',
      title: 'Plugin host',
      description: 'Sandboxed worker processes running third-party plugins',
      dependsOn: ['tools', 'vault'],
      enabled: () => this.license.has('plugins'),
      start: () => this.plugins.startAll(),
      stop: () => this.plugins.stopAll(),
      health: async () => {
        const failed = this.plugins.list().filter((p) => p.enabled && p.state === 'failed');
        return failed.length ? { state: 'degraded', message: `${failed.length} plugin(s) failed: ${failed.map((p) => p.name).join(', ')}` } : { state: 'running' };
      },
    });
    s.register({
      name: 'connectors',
      title: 'Connector hub',
      description: 'Connections to other applications (REST, MCP, webhooks, FBRX peers)',
      dependsOn: ['tools', 'vault'],
      start: () => this.connectors.startAll(),
      stop: () => this.connectors.stopAll(),
      health: async () => {
        const bad = this.connectors.list().filter((c) => c.enabled && c.state === 'error');
        return bad.length ? { state: 'degraded', message: `${bad.length} connection(s) failing` } : { state: 'running' };
      },
    });
    s.register({
      name: 'runtime',
      title: 'Local AI runtime',
      description: 'Built-in llama.cpp model server (127.0.0.1 only)',
      dependsOn: ['storage'],
      enabled: () => !this.sideApp && this.settings.get().runtime.enabled,
      start: async () => {
        const st = this.runtime.status();
        if (this.runtimeWanted() && st.state === 'stopped') {
          // Model loading can take minutes; don't block boot on it.
          void this.runtime.start().catch((err) => this.log.warn('Local runtime did not start', { error: errorMessage(err) }));
        }
      },
      stop: () => this.runtime.stop().then(() => undefined),
      health: async () => {
        const st = this.runtime.status();
        if (st.state === 'failed') return { state: 'failed', message: st.message };
        if (st.state === 'running') {
          const h = await this.runtime.health();
          return h.ok ? { state: 'running', message: st.modelId } : { state: 'failed', message: h.message };
        }
        return { state: 'degraded', message: st.message ?? st.state };
      },
    });
    s.register({
      name: 'agent',
      title: 'AI agent',
      description: 'Governed agent loop with streaming, tool use and conversation memory',
      dependsOn: ['tools', 'governance'],
      start: () => undefined,
      stop: () => void this.agent.cancelAll(),
    });
    s.register({
      name: 'backup',
      title: 'Backup',
      description: 'Encrypted snapshots, scheduled backups and restore',
      dependsOn: ['storage', 'vault'],
      enabled: () => !this.sideApp,
      start: () => this.backup.start(),
      stop: () => this.backup.stop(),
    });
    s.register({
      name: 'directory',
      title: 'FBRX directory',
      description: 'The accounts an FBRX Server directory keeps on this computer',
      dependsOn: ['vault'],
      enabled: () => !this.sideApp,
      start: () => this.directory.start(),
      stop: () => this.directory.stop(),
      health: async () => {
        const d = this.directory.status();
        if (!d.joined) return { state: 'running', message: 'Not in a directory' };
        return d.error ? { state: 'degraded', message: d.error } : { state: 'running', message: d.directory ?? 'Joined' };
      },
    });
    s.register({
      name: 'fleet',
      title: 'Fleet agent',
      description: 'Real-time link to the FBRX control plane',
      dependsOn: ['vault', 'governance'],
      enabled: () => !this.sideApp,
      start: () => this.fleet.start(),
      stop: () => this.fleet.stop(),
      health: async () => {
        const f = this.fleet.status();
        if (f.state === 'unenrolled') return { state: 'running', message: 'Not enrolled' };
        if (f.state === 'online') return { state: 'running', message: f.tenantName };
        return { state: 'degraded', message: f.message ?? f.state };
      },
    });
    s.register({
      name: 'monitor',
      title: 'System monitor & alerts',
      description: 'Live performance metrics and background alert rules',
      dependsOn: ['storage'],
      start: () => {
        this.monitor.start();
        this.alerts.start();
      },
      stop: () => {
        this.alerts.stop();
        this.monitor.stop();
      },
    });
    s.register({
      name: 'protection',
      title: 'Antivirus',
      description: 'FBRX Shield download checks, threat database updates, scheduled scans and the antivirus status',
      dependsOn: ['storage'],
      enabled: () => !this.sideApp,
      start: () => this.protection.start(),
      stop: () => this.protection.stop(),
    });
    s.register({
      name: 'calendar',
      title: 'Calendar',
      description: 'Outlook / Microsoft 365 and calendar links: syncing and meeting reminders',
      dependsOn: ['storage'],
      enabled: () => !this.sideApp,
      // An account that cannot be updated says so on the Calendar page; it is not a problem with this computer.
      start: () => this.calendar.start(),
      stop: () => this.calendar.stop(),
    });
    s.register({
      name: 'mesh',
      title: 'Mesh',
      description: 'Encrypted link to your other FBRX computers and your phone',
      dependsOn: ['vault', 'tools'],
      enabled: () => !this.sideApp && this.settings.get().mesh.enabled,
      start: async () => {
        if (!this.vault.isUnlocked) throw new CoreError('LOCKED', 'Vault is locked');
        await this.mesh.start();
      },
      stop: () => this.mesh.stop(),
      health: async () => (this.mesh.running ? { state: 'running', message: `${this.mesh.devices().length} paired device(s)` } : { state: 'failed', message: 'Not listening' }),
    });
    s.register({
      name: 'localapi',
      title: 'Local API',
      description: 'Authenticated automation API for scripts, apps and FBRX peers',
      dependsOn: ['vault'],
      enabled: () => !this.sideApp && this.settings.get().localApi.enabled && this.license.has('localapi'),
      start: async () => {
        if (!this.vault.isUnlocked) throw new CoreError('LOCKED', 'Vault is locked');
        this.ensureLocalApiTokens();
        await this.localApi.start();
        this.writeAgentTokenFile();
      },
      stop: async () => {
        rmSync(join(this.paths.root, AGENT_TOKEN_FILE), { force: true });
        await this.localApi.stop();
      },
      health: async () => (this.localApi.running ? { state: 'running' } : { state: 'failed', message: 'Not listening' }),
    });
  }

  /** "Install FBRX OS --no-ai" (its own test runs, for one) leaves the AI to whoever opens the app. */
  private starterAiWanted(): boolean {
    try {
      return (JSON.parse(readFileSync(join(this.paths.root, INSTALL_SOURCE_FILE), 'utf8')) as { starterAi?: boolean }).starterAi !== false;
    } catch {
      return true;
    }
  }

  async start(): Promise<void> {
    await this.services.startAll();
    this.services.startWatchdog();
    this.started = true;
    this.log.info(`${PRODUCT_NAME} ${this.platform.appVersion} started`, { dataDir: this.paths.root, shell: this.platform.shell });
    this.applyLicenseFile();
    // Look for new versions in the FBRX repository (the desktop app only; servers and tests don't).
    if (this.platform.shell === 'desktop') this.release.start();
    // The other FBRX apps on this computer learn that this one is installed, and how to open it.
    if (this.platform.shell === 'desktop') {
      this.apps.announce();
      // FBRX Endpoint shares its license with them, now and whenever it changes.
      if (!this.sideApp) {
        this.apps.shareLicense(this.license.shared());
        this.disposers.push(this.events.on('license.changed', () => this.apps.shareLicense(this.license.shared())));
        // Its saved connections and network environments go to FBRX Digger (2.5.0), without passwords or keys.
        // Its saved FBRX Servers go to FBRX View (2.6.0): where they are and the certificate trusted, no sign-ins.
        this.apps.share(HANDOVER_FILE, {
          connections: this.consoles.bookmarks().map(({ passwordSaved: _p, ...b }) => b),
          environments: this.netenv.exportSaved(),
          servers: this.servers.list().map((s) => ({ name: s.name, host: s.host, port: s.port, notes: s.notes, fingerprint: s.fingerprint })),
        });
      } else {
        // Never in the way of Digger starting: what could not be taken in stays in Endpoint.
        try {
          this.adoptFromEndpoint();
        } catch (err) {
          this.log.warn('Could not bring saved connections over from FBRX Endpoint', { error: errorMessage(err) });
        }
      }
      // FBRX View: the connections FBRX Endpoint and FBRX Digger hand over ("Open in View").
      if (this.view) this.watchViewRequests();
    }
    // FBRX Digger and FBRX View leave out what is FBRX Endpoint's (its AI, messages, organization, account, support,
    // automations).
    if (!this.sideApp) this.startEndpoint();
    this.audit.prune(365);
    void this.attachments.sweep().catch((err) => this.log.warn('Could not tidy old attachments', { error: errorMessage(err) }));
  }

  /** Looks at what needs learning a moment after a change (a model choice is often several settings at once). */
  private learnSoon(ms = 800) {
    if (this.learningTimer) clearTimeout(this.learningTimer);
    this.learningTimer = setTimeout(() => {
      this.learningTimer = null;
      if (this.started) this.learning.check();
    }, ms);
    this.learningTimer.unref?.();
  }

  /** An AI as Learning your computer names it: where it runs and what to call it. */
  private describeAi(r: ReturnType<ProviderManager['resolve']>): Omit<LearningAgent, 'key' | 'persona'> {
    const { config, model } = r;
    const near = (url?: string) => /^https?:\/\/(localhost|127\.|\[?::1)/i.test(url ?? '');
    const where: LearningAgent['where'] = config.cloud ? 'the cloud' : config.type === 'local-runtime' ? 'this computer' : config.type === 'mesh' ? 'another of your computers' : near(config.baseUrl) ? 'this computer' : 'your network';
    const label = config.type === 'local-runtime' ? (this.models.get(model)?.name ?? model) : model && config.type !== 'mesh' ? `${model} (${config.name})` : config.name;
    return { providerId: config.id, model, label, where, cloud: !!config.cloud };
  }

  /**
   * The backup AIs (AI models → Who answers your chats → Change), each as the AI it is now (null when it cannot be used
   * now).
   */
  backupAgents(): Array<{ providerId: string; model: string; agent: LearningAgent | null }> {
    return (this.settings.get().ai.fallbacks ?? []).map((f) => {
      try {
        const r = this.providers.resolve(f.providerId, f.model || undefined);
        if (!r.config.enabled) return { ...f, agent: null };
        return { ...f, agent: { key: `${r.config.id}:${r.model}`, ...this.describeAi(r), persona: null } };
      } catch {
        return { ...f, agent: null };
      }
    });
  }

  /** The AI the agent uses now, for Learning your computer (null when there is none yet). */
  private learningAgent(): LearningAgent | null {
    const ai = this.settings.get().ai;
    let r: ReturnType<ProviderManager['resolve']>;
    try {
      r = this.providers.resolve();
    } catch {
      // The built-in runtime with no model yet, while the starter downloads it: learning waits for it.
      const cfg = ai.providers.find((p) => p.id === ai.defaultProvider);
      const st = this.starter.status();
      return cfg?.type === 'local-runtime' && st.state === 'preparing' ? { key: `${cfg.id}:starter`, providerId: cfg.id, model: '', label: st.modelName, where: 'this computer', cloud: false } : null;
    }
    const { config, model } = r;
    const { where, label } = this.describeAi(r);
    // A new agent is another AI or another persona: either way the AI is learned for again.
    let persona: string | null = null;
    try {
      const p = this.personality.personas().find((x) => x.current);
      persona = p?.name ?? 'your own';
    } catch {
      /* unreadable: no persona */
    }
    return { key: `${config.id}:${model}|${persona ?? ''}`, providerId: config.id, model, label, where, cloud: !!config.cloud, persona };
  }

  /**
   * Gets the AI ready to answer, for Learning your computer: the starter model downloaded, the model started, or one
   * elsewhere answering.
   */
  private async prepareAgent(agent: LearningAgent, report: (detail: string) => void, signal: AbortSignal): Promise<LearningAgent | null> {
    const cfg = this.providers.config(agent.providerId);
    if (cfg.type === 'local-runtime') {
      if (this.starter.status().state === 'preparing') {
        const line = (st: ReturnType<StarterAi['status']>) =>
          st.step === 'model' && st.totalBytes ? `Downloading ${st.modelName} (${Math.round((st.receivedBytes / st.totalBytes) * 100)}%)` : st.step === 'runtime' ? 'Getting the AI runtime' : `Starting ${st.modelName}`;
        report(line(this.starter.status()));
        const off = this.events.on('ai.starter', (st) => report(line(st)));
        try {
          await this.starter.prepare({ auto: true });
        } finally {
          off();
        }
        const after = this.starter.status();
        if (after.state === 'failed') throw new Error(after.message ?? 'The AI could not be downloaded');
      }
      if (signal.aborted) return null;
      if (!this.runtime.isRunning) {
        report('Starting the model on this computer (the first time takes a little while)');
        const st = await this.runtime.start();
        if (st.state !== 'running') throw new Error(st.message ?? 'The model did not start');
      }
    } else {
      report(`Checking that ${agent.label} answers`);
      const h = await this.providers.resolve().provider.health(signal);
      if (!h.ok) throw new Error(h.message ?? `${agent.label} did not answer`);
    }
    return this.learningAgent();
  }

  /** This computer's network, for Learning your computer: read here only (nothing is sent to find it out). */
  private async learnNetwork(): Promise<ComputerFacts['network']> {
    const ctx = await this.net.context();
    const primary = ctx.interfaces.find((i) => i.ip === ctx.ip) ?? ctx.interfaces.find((i) => i.up);
    const wifi = primary && /wireless|wi-?fi|wlan/i.test(`${primary.type} ${primary.name}`);
    let ssid: string | null = null;
    if (wifi) {
      const w = await Promise.race([this.net.wifi().catch(() => null), new Promise<null>((r) => setTimeout(() => r(null), 8000).unref?.())]);
      ssid = w?.connection?.ssid ?? null;
    }
    return {
      kind: !primary ? 'none' : wifi ? 'wifi' : /wired|ethernet/i.test(`${primary.type} ${primary.name}`) ? 'ethernet' : 'other',
      connected: !!primary?.up && !!ctx.ip,
      ssid,
      ip: ctx.ip,
      gateway: ctx.gateway,
      dns: ctx.dns,
      adapters: ctx.interfaces.filter((i) => i.up).length,
      vpn: ctx.interfaces.some((i) => i.up && /\b(tun|tap|wg|ppp|utun|vpn|wireguard|tailscale)/i.test(i.name)),
    };
  }

  /** FBRX's own setup, for Learning your computer. */
  private learnFbrx(): ComputerFacts['fbrx'] {
    const s = this.settings.get();
    const kits = [...new Set(this.toolkit.list().filter((a) => a.enabled && a.source === 'library').map((a) => a.kit))];
    let persona: string | null = null;
    try {
      persona = this.personality.personas().find((p) => p.current)?.name ?? 'your own';
    } catch {
      /* unreadable: left out */
    }
    return {
      version: this.platform.appVersion,
      edition: this.edition().productName,
      mode: s.general.mode === 'advanced' ? 'advanced' : 'simple',
      persona,
      kits,
      tools: this.agent.explain().tools.length,
      newChatsOffline: s.ai.newChatsOffline,
    };
  }

  /** What FBRX Endpoint (and FBRX Server) start besides the services; FBRX Digger runs none of it. */
  private startEndpoint() {
    // A new computer's AI, ready before the first question (the starter model, picked up or downloaded once); a
    // server's, the best model it runs well.
    if (this.server || (this.platform.shell === 'desktop' && this.starterAiWanted())) void this.starter.prepare({ auto: true });
    // Learning your computer: at once when nothing was learned yet (or for another AI), after the start settles when
    // it is only old; and again whenever another AI is picked.
    const need = this.learning.needed();
    this.learnSoon(need && !need.screen ? 120_000 : 1500);
    this.disposers.push(this.events.on('settings.changed', () => this.learnSoon()), this.events.on('personality.changed', () => this.learnSoon()));
    // FBRX Digger on this computer finds this AI through its link.
    void this.diggerLink?.start().catch((err) => this.log.warn('The link for FBRX Digger did not start', { error: errorMessage(err) }));
    this.messages.start();
    this.orgMesh.start();
    // The FBRX account's license, renewed now and every few hours (when someone signed in).
    this.account.start();
    this.support.start();
    this.automations.start();
    // A provisioning file (IT deployment) goes first; a license that names an FBRX Command tenant joins after it.
    void this.applyProvisioning()
      .catch((err) => this.log.error('Provisioning failed', { error: errorMessage(err) }))
      .then(() => this.joinLicenseTenant('license'));
  }

  /** FBRX's check-up of itself (fbrx.doctor). */
  doctor(): Promise<DoctorFinding[]> {
    const s = this.settings.get();
    const rt = this.runtime.status();
    const p = this.presenterStatus();
    const rel = this.release.status();
    const size = (f: string) => {
      try {
        return statSync(f).size;
      } catch {
        return 0;
      }
    };
    return runDoctor({
      services: () => this.services.list(),
      logs: () => this.logSink.tail(400, 'warn'),
      runtime: () => rt,
      modelBytes: () => (rt.modelId ? (this.models.get(rt.modelId)?.sizeBytes ?? null) : s.runtime.modelId ? (this.models.get(s.runtime.modelId)?.sizeBytes ?? null) : null),
      settings: () => s,
      scanRunning: () => this.protection.job()?.state === 'running',
      shieldWaiting: () => this.shield.status(null).open,
      databaseBytes: () => size(this.paths.db) + size(`${this.paths.db}-wal`),
      diskFreeGb: () => diskFreeGb(this.paths.root),
      halted: () => !!this.aiHalt(),
      vaultLocked: () => !this.vault.isUnlocked,
      presenting: () => p.active,
      updateAvailable: () => (rel.state === 'available' && rel.latest ? rel.latest.version : null),
      appVersion: this.platform.appVersion,
    });
  }

  /** Applies a fix fbrx.doctor offers (fbrx.fix, after the person agrees). Returns what happened. */
  async applyFix(id: string): Promise<string> {
    const svc = /^restart-service:([a-z0-9-]{1,40})$/.exec(id);
    if (svc) {
      if (!this.services.get(svc[1])) throw new CoreError('NOT_FOUND', `There is no service called ${svc[1]}`);
      const st = await this.services.restart(svc[1]);
      return `Restarted ${st.title}: it is ${st.state}${st.message ? ` (${st.message})` : ''}.`;
    }
    switch (id) {
      case 'cancel-scan':
        if (this.protection.job()?.state !== 'running') return 'No scan is running.';
        this.protection.cancel();
        return 'Stopped the scan. What it found so far is still in FBRX Shield.';
      case 'recheck-shield': {
        const r = await this.protection.recheck();
        return `Cleared ${r.cleared} finding${r.cleared === 1 ? '' : 's'} FBRX Shield no longer flags, and ${r.gone} whose file is gone.`;
      }
      case 'unload-model':
        await this.runtime.stop();
        return 'Unloaded the local AI model; its memory is free. It loads again the next time the AI is asked something.';
      case 'lower-context': {
        const ai = this.settings.get().ai;
        await this.settings.update({ runtime: { contextSize: 0 }, ...(ai.ollamaContext > 8192 ? { ai: { ollamaContext: 8192 } } : {}) });
        return 'Set the local model’s context window to Auto: as much as this computer holds comfortably. It takes effect the next time the model loads.';
      }
      case 'compact-database': {
        const before = statSync(this.paths.db).size;
        this.db.exec('PRAGMA wal_checkpoint(TRUNCATE); VACUUM;');
        const after = statSync(this.paths.db).size;
        return `Tidied FBRX’s database: ${(before / 1024 ** 2).toFixed(0)} MB → ${(after / 1024 ** 2).toFixed(0)} MB.`;
      }
      default:
        throw new CoreError('INVALID_ARGUMENT', `FBRX has no fix called ${id}`);
    }
  }

  async stop(): Promise<void> {
    this.knowledge.close();
    if (!this.started) {
      this.db.close();
      this.logSink.flush();
      return;
    }
    this.started = false;
    if (this.learningTimer) clearTimeout(this.learningTimer);
    this.learning.stop();
    this.screen.stop();
    await this.diggerLink?.stop();
    await this.viewProxyInstance?.close();
    if (this.viewRequestTimer) clearInterval(this.viewRequestTimer);
    this.release.stop();
    this.account.stop();
    this.support.stop();
    this.automations.stop();
    this.messages.stop();
    this.orgMesh.stop();
    this.lender.close();
    this.serverChat?.close();
    this.terminal.killAll();
    this.consoles.closeAll();
    this.migrator.cancelAll();
    this.spotlight.dispose();
    await this.services.stopAll();
    for (const d of this.disposers) d();
    this.disposers = [];
    this.events.removeAll();
    this.log.info('Stopped cleanly');
    this.db.close();
    this.logSink.flush();
  }

  /** What the output redactor scrubs: the vault's credentials and the password keeper's passwords. */
  private updateRedaction(): void {
    this.redactor.setSecrets([...this.vault.valuesForRedaction(), ...this.passwords.valuesForRedaction()]);
  }

  async onVaultUnlocked(): Promise<void> {
    this.updateRedaction();
    for (const name of ['localapi', 'plugins', 'connectors', 'mesh']) {
      const st = this.services.get(name);
      if (st && st.state !== 'disabled') await this.services.restart(name);
    }
    if (this.fleet.enrolled) {
      await this.fleet.stop();
      this.fleet.start();
    }
    // A license that names an FBRX Command tenant waits for the vault before it can join.
    void this.joinLicenseTenant('license');
  }

  /**
   * A license key that names an FBRX Command tenant joins this computer to it: once per license, and never while it
   * already belongs to a tenant. Leaving the tenant afterwards is respected (it does not join again by itself).
   */
  joinLicenseTenant(actor: string): Promise<{ joined: boolean; message: string | null }> {
    // One attempt at a time: start-up, a vault unlock and an activation can all ask at once.
    this.joining ??= this.joinLicenseTenantOnce(actor).finally(() => (this.joining = null));
    return this.joining;
  }

  private joining: Promise<{ joined: boolean; message: string | null }> | null = null;

  private async joinLicenseTenantOnce(actor: string): Promise<{ joined: boolean; message: string | null }> {
    const st = this.license.status();
    const key = this.meta.get<string>('license.local');
    const claims = st.state === 'valid' && st.source === 'local' && key ? decodeLicenseUnverified(key) : null;
    const command = claims?.command;
    if (!claims || !command) return { joined: false, message: null };
    if (this.fleet.enrolled) return { joined: false, message: null };
    if (this.meta.get<string>('license.joinedTenantFor') === claims.lid) return { joined: false, message: null };
    if (!this.vault.isUnlocked) return { joined: false, message: 'This computer joins your organization (FBRX Command) as soon as the vault is unlocked.' };
    try {
      const f = await this.fleet.enroll(command.url, command.enrollmentToken, undefined, actor, undefined, command.fingerprint);
      this.meta.set('license.joinedTenantFor', claims.lid);
      this.audit.append({ category: 'license', action: 'tenant.joined', actor, target: command.url, outcome: 'success', details: { licenseId: claims.lid, tenant: f.tenantName } });
      return { joined: true, message: `Joined ${f.tenantName ?? 'your organization'} on FBRX Command.` };
    } catch (err) {
      this.log.warn('Could not join the FBRX Command tenant from the license', { error: errorMessage(err) });
      return { joined: false, message: `The license is active, but joining FBRX Command failed: ${errorMessage(err)}. It tries again at the next start.` };
    }
  }

  // ----------------------------------------------------------------------------------- core API

  /** Dispatches a core API call with origin checks and auditing. */
  async call(method: string, params: unknown, ctx: CallContext): Promise<unknown> {
    const handler = this.api[method];
    if (!handler) throw new CoreError('NOT_FOUND', `Unknown method ${method}`);
    if (ctx.origin !== 'user' && isUserOnly(method)) {
      throw new CoreError('FORBIDDEN', `${method} can only be performed by a person at this workstation`);
    }
    const audited = !isReadOnly(method) && method !== 'ai.chat' && method !== 'ai.quick' && method !== 'agent.runToCompletion' && method !== 'tools.invoke';
    try {
      const result = await handler(params ?? {}, ctx);
      if (audited) this.audit.append({ category: 'api', action: method, actor: ctx.actor, outcome: 'success', details: { origin: ctx.origin, params: scrubParams(params) } });
      return result;
    } catch (err) {
      const e = toCoreError(err);
      if (audited) this.audit.append({ category: 'api', action: method, actor: ctx.actor, outcome: e.code === 'FORBIDDEN' || e.code === 'POLICY_DENIED' || e.code === 'MANAGED' ? 'denied' : 'failure', details: { origin: ctx.origin, error: e.message } });
      throw e;
    }
  }

  updateStatus(): UpdateStatus {
    return (
      this.platform.updates?.status() ?? {
        state: 'unsupported',
        currentVersion: this.platform.appVersion,
        availableVersion: null,
        progressPct: null,
        channel: this.settings.get().updates.channel,
        feedUrl: null,
        message: this.platform.shell === 'headless' ? 'Headless installs are updated by redeploying the package' : 'Updates are not available in development builds',
      }
    );
  }

  // ------------------------------------------------------------------------------------ emergency stop

  /** The emergency stop in force, if any. It survives restarts until someone resumes the AI. */
  /** This month's AI use on this computer, with the agent chats use now and the FBRX account's FBRX Cloud AI. */
  aiUsage(): Promise<AiUsageReport> {
    const s = this.settings.get();
    return usageReport({
      ledger: this.usage,
      providerName: (id) => s.ai.providers.find((p) => p.id === id)?.name ?? id,
      budget: s.ai.monthlyBudgetTokens,
      agent: () => {
        const { provider, config, model } = this.providers.resolve();
        return { providerName: config.name, model, cloud: !!config.cloud, windowTokens: tokensFor(provider.historyBudgetChars), maxOutputTokens: s.ai.maxOutputTokens, maxSteps: this.policy.policy.ai.maxStepsPerRun };
      },
      cloudAi: () => (this.account.cloudAccess() ? this.account.cloudAi(AbortSignal.timeout(5000)) : null),
    });
  }

  aiHalt(): { at: string; by: string } | null {
    return this.meta.get<{ at: string; by: string }>('ai.halt');
  }

  /**
   * Emergency stop: cancels every agent run, denies every pending approval, stops the local model, and refuses new
   * agent runs and tool calls from other AI apps (MCP / Local API) until resumed. The person at the workstation keeps
   * every non-AI feature.
   */
  async hardStop(by: string): Promise<{ cancelledRuns: number; deniedApprovals: number }> {
    const at = new Date().toISOString();
    this.meta.set('ai.halt', { at, by });
    const cancelledRuns = this.agent.cancelAll('Emergency stop');
    const deniedApprovals = this.approvals.size;
    this.approvals.denyAll('emergency-stop');
    await this.runtime.stop().catch((err) => this.log.warn('Could not stop the local runtime', { error: errorMessage(err) }));
    this.audit.append({ category: 'agent', action: 'emergency-stop', actor: by, outcome: 'info', details: { cancelledRuns, deniedApprovals } });
    this.log.warn('AI emergency stop', { by, cancelledRuns, deniedApprovals });
    this.events.emit('ai.halted', { halted: true, at, by });
    return { cancelledRuns, deniedApprovals };
  }

  async resumeAi(by: string): Promise<void> {
    if (!this.aiHalt()) return;
    this.meta.delete('ai.halt');
    this.audit.append({ category: 'agent', action: 'emergency-stop.resumed', actor: by, outcome: 'info' });
    this.events.emit('ai.halted', { halted: false, at: null, by });
    if (this.runtimeWanted()) void this.runtime.start().catch((err) => this.log.warn('Local runtime did not start', { error: errorMessage(err) }));
  }

  /**
   * Whether to load the local model ahead of time: only when it is set to start automatically and it answers first.
   * Otherwise it would sit in memory next to Ollama or a cloud model, and also when new chats run on an FBRX Server or
   * Hermes Agent answers first (2.7.1, asked for by Sam). It still loads on demand when a chat ends up using it.
   */
  runtimeWanted(): boolean {
    const s = this.settings.get();
    if (!s.runtime.enabled || !s.runtime.autoStart) return false;
    if (!this.server && s.ai.server) return false;
    if (s.ai.agents?.[0] && s.ai.agents[0].kind !== 'fbrx') return false;
    return s.ai.providers.find((p) => p.id === s.ai.defaultProvider)?.type === 'local-runtime';
  }

  /**
   * What Hermes Agent or a command-line app is told at the start of a chat (Sam, 2026-12-08): where it answers, FBRX's
   * tools, and what FBRX learned about this computer, as a cloud AI reads it (without what identifies the computer or
   * the person). Nothing before FBRX has learned the computer; nothing on FBRX Server, where the console says it all.
   */
  /**
   * The agents from outside behind this computer's chat that may answer it: Hermes Agent and the command-line apps, in
   * Ultra and up, on FBRX Endpoint (a server runs the apps in AI Nodes).
   */
  outsideAgents(): OutsideAgent[] {
    if (this.server || this.sideApp || !atLeast(this.license.status().tier, 'ultra')) return [];
    return this.settings.get().ai.agents.filter((c): c is OutsideAgent => c.kind !== 'fbrx');
  }

  outsideBrief(): string {
    if (this.server || this.sideApp) return '';
    const learned = this.learning.profile(true);
    if (!learned) return '';
    const name = this.settings.get().ai.agentName;
    return [
      `You are answering in the chat of FBRX OS on this person's computer, as one of the agents behind its assistant, ${name}. When FBRX's tools are connected to you (an MCP server named fbrx), use them for anything on this computer: they go through FBRX's approvals.`,
      `What FBRX knows about this computer:\n${learned.text}`,
    ].join('\n\n');
  }

  async status(): Promise<SystemStatus> {
    const since = new Date(Date.now() - 86400_000).toISOString();
    const stats = this.audit.stats();
    return {
      product: PRODUCT_NAME,
      version: this.platform.appVersion,
      platform: osPlatform(),
      arch: osArch(),
      hostname: hostname(),
      deviceName: this.deviceName(),
      dataDir: this.paths.root,
      startedAt: this.startedAt.toISOString(),
      uptimeSeconds: Math.round((Date.now() - this.startedAt.getTime()) / 1000),
      devMode: this.platform.devMode,
      shell: this.platform.shell,
      services: this.services.list(),
      vault: this.vault.status(),
      license: this.license.status(),
      edition: this.edition(),
      fleet: this.fleet.status(),
      runtime: this.runtime.status(),
      pendingApprovals: this.approvals.size,
      activeRuns: this.agent.activeCount,
      aiHalt: this.aiHalt(),
      stats: {
        agentRuns24h: this.audit.count('agent', 'run.completed', since),
        toolCalls24h: this.audit.count('tool', null, since),
        policyDenials24h: stats.denied24h,
        errors24h: stats.failures24h,
        lastBackupAt: this.backup.lastBackupAt(),
      },
    };
  }

  private async heartbeatStatus(): Promise<Heartbeat['status']> {
    const since = new Date(Date.now() - 86400_000).toISOString();
    const stats = this.audit.stats();
    const lic = this.license.status();
    return {
      uptimeSeconds: Math.round(osUptime()),
      cpuLoad: Math.round((loadavg()[0] / Math.max(1, cpus().length)) * 1000) / 10,
      memUsedPct: Math.round(((totalmem() - freemem()) / totalmem()) * 1000) / 10,
      memTotalMb: Math.round(totalmem() / 1024 / 1024),
      diskFreeGb: await diskFreeGb(this.paths.root),
      services: this.services.list().map((x) => ({ name: x.name, state: x.state, message: x.message })),
      vaultState: this.vault.status().state,
      licenseEdition: lic.edition,
      licenseState: lic.state,
      activeAgentRuns: this.agent.activeCount,
      pendingApprovals: this.approvals.size,
      agentRuns24h: this.audit.count('agent', 'run.completed', since),
      toolCalls24h: this.audit.count('tool', null, since),
      policyDenials24h: stats.denied24h,
      errors24h: stats.failures24h,
      lastBackupAt: this.backup.lastBackupAt(),
      plugins: this.plugins.list().map((p) => ({ id: p.id, version: p.version, enabled: p.enabled })),
      runtimeModel: this.runtime.status().modelId,
      auditHead: this.audit.headInfo(),
      protection: this.protection.summary(),
      imageBackup: this.imageBackup.summary(),
      mesh: this.meshIdentityForCommand(),
      xrdp: await this.xrdpForCommand(),
      editionTier: lic.tier,
    };
  }

  /** This computer's mesh identity for FBRX Command; none while its key is out of reach (a locked vault). */
  /** FBRX Server: whether a chat here is a paired computer's own (it runs its chats on this server's agent). */
  peerChat(conversationId: string): boolean {
    return !!this.serverChat && !!this.meta.get<string>(`serverchat.owner.${conversationId}`);
  }

  /** FBRX Server: what its console says about computers' chats and its agents (kept until it says otherwise). */
  setServerAgents(c: AgentComputers): { ok: true } {
    const was = this.meta.get<AgentComputers>(SERVER_AGENTS);
    if (JSON.stringify(was) === JSON.stringify(c)) return { ok: true };
    this.meta.set(SERVER_AGENTS, c);
    this.audit.append({ category: 'agent', action: 'server.agents', actor: 'console', outcome: 'success', details: { agents: Object.keys(c.agents), all: c.all, computers: Object.keys(c.devices).length, people: Object.values(c.devices).reduce((n, x) => n + Object.keys(x).length, 0) } });
    return { ok: true };
  }

  /** FBRX Server: the agent a chat here was last answered by (AI → Agents), for the chat to show. */
  setChatAgent(conversationId: string, a: AgentRunSpec): void {
    this.meta.set(`chat.agent.${conversationId}`, { id: a.id, name: a.name });
  }

  chatAgent(conversationId: string): { id: string; name: string } | null {
    return this.meta.get<{ id: string; name: string }>(`chat.agent.${conversationId}`) ?? null;
  }

  /** The account chatting here, for an FBRX Server's people and groups: this computer's, when it is in a directory. */
  chatPerson(): string | null {
    if (!this.directory.status().joined) return null;
    const me = userInfo().username.toLowerCase();
    return DIRECTORY_USER_RE.test(me) ? me : null;
  }

  /** Who answers this computer's chats on that FBRX Server (for the person here), as the server says. */
  async chatServerAgents(id: string): Promise<ChatServerAgents> {
    if (this.localOnlyAi()) throw new CoreError('FEATURE_UNAVAILABLE', ESSENTIALS_LOCAL_AI);
    if (!this.chatServers().some((x) => x.id === id)) throw new CoreError('NOT_FOUND', 'That FBRX Server is not paired with this computer');
    const person = this.chatPerson();
    const r = await this.mesh.call<{ name: string; unavailable: string | null; answers?: unknown; hermesThere?: unknown; agent?: { id?: unknown; name?: unknown; purpose?: unknown } | null }>(id, 'server.chat.offer', person ? { person } : {}, 15_000);
    const answers = Array.isArray(r.answers) ? r.answers.filter((a): a is 'hermes' | 'fbrx' => a === 'hermes' || a === 'fbrx') : null;
    // The agent on the server's Agents tab that answers the person here (2.8.0); an older server does not say.
    const a = r.agent && typeof r.agent.id === 'string' && typeof r.agent.name === 'string' ? { id: r.agent.id.slice(0, 32), name: r.agent.name.slice(0, 40), purpose: typeof r.agent.purpose === 'string' ? r.agent.purpose.slice(0, 160) : '' } : null;
    return { name: String(r.name ?? '').slice(0, 80), unavailable: r.unavailable ? String(r.unavailable).slice(0, 300) : null, answers: answers?.length ? answers : null, hermesThere: r.hermesThere === true, agent: a };
  }

  /**
   * FBRX Endpoint Essentials keeps its AI on this computer: no chats on an FBRX Server, no other computer's AI, no Mesh
   * Assist (Pro and up). Not FBRX Server's own core, and not Digger's or View's (their AI is FBRX Endpoint's).
   */
  localOnlyAi(): boolean {
    return !this.server && !this.sideApp && !atLeast(this.license.status().tier, 'basic');
  }

  /** The FBRX Servers paired over FBRX Mesh that this computer's chats can run on (the ones with the AI role). */
  chatServers(): ChatServer[] {
    if (this.server || this.sideApp || this.localOnlyAi()) return [];
    return this.mesh
      .devices()
      .filter((d) => d.kind === 'desktop' && this.mesh.rolesOf(d.id).includes('ai'))
      .map((d) => ({ id: d.id, name: d.name, online: d.online }));
  }

  private meshIdentityForCommand(): { enabled: boolean; running: boolean; publicKey: string; fingerprint: string; port: number; addresses: string[]; roles: string[] } | null {
    try {
      return { enabled: this.settings.get().mesh.enabled, running: this.mesh.running, ...this.mesh.identity() };
    } catch {
      return null;
    }
  }

  /** Executes a command sent by an administrator from the control plane. */
  private async executeRemoteCommand(cmd: DeviceCommand): Promise<unknown> {
    const p = cmd.payload as any;
    switch (cmd.type) {
      case 'ping':
        return { pong: true, at: new Date().toISOString(), version: this.platform.appVersion };
      case 'config.sync':
        await this.fleet.sync();
        return { configVersion: this.fleet.status().configVersion };
      case 'update.check':
        return this.platform.updates ? this.platform.updates.check() : this.updateStatus();
      case 'update.install':
        return this.installUpdate({ restartNow: !!p.restartNow, source: p.source ?? 'auto' });
      case 'backup.create': {
        // One that goes to FBRX Command leaves out the AI's memory of the person (it never leaves the computer).
        const info = await this.backup.create({ label: p.label, actor: 'control-plane', withoutMemory: !!p.upload });
        let uploaded: string | null = null;
        if (p.upload) uploaded = (await this.fleet.uploadSnapshot(info.file, p.label ?? null)).snapshotId;
        return { file: info.name, sizeBytes: info.sizeBytes, snapshotId: info.header?.snapshotId, uploadedSnapshotId: uploaded };
      }
      case 'backup.image':
        return this.imageBackup.run('control-plane');
      case 'plugin.install': {
        this.license.require('plugins');
        const file = await this.fleet.download(p.url, p.sha256, `${p.packageId}.tgz`);
        try {
          const info = await this.plugins.install(file, 'control-plane');
          return { id: info.id, version: info.version, state: info.state };
        } finally {
          rmSync(file, { force: true });
        }
      }
      case 'plugin.setEnabled': {
        const info = await this.plugins.setEnabled(p.id, p.enabled, 'control-plane');
        return { id: info.id, enabled: info.enabled, state: info.state };
      }
      case 'plugin.uninstall':
        return { uninstalled: await this.plugins.uninstall(p.id, 'control-plane') };
      case 'service.restart':
        return this.services.restart(p.name);
      case 'diagnostics.collect':
        return {
          status: await this.status(),
          auditVerify: this.audit.verify(),
          audit: this.audit.query({ limit: p.auditEntries }),
          logs: this.logSink.tail(300),
          runtimeLogs: this.runtime.recentLogs().slice(-50),
        };
      case 'notify':
        this.notify({ title: p.title, body: p.body, level: 'info', source: 'administrator' });
        return { shown: true };
      case 'agent.run': {
        const r = await this.agent.runToCompletion({ message: p.prompt, providerId: p.providerId, model: p.model, origin: 'remote', actor: 'control-plane' });
        return { status: r.status, answer: r.answer, conversationId: r.conversationId, steps: r.steps, usage: r.usage, error: r.error };
      }
      case 'vault.lock':
        this.vault.lock();
        return this.vault.status();
      case 'app.restart':
        setTimeout(() => this.platform.requestRestart('remote'), 500);
        return { restarting: true };
      case 'helpdesk.assist':
        return this.helpdeskAssist.handle(p);
      case 'support.start': {
        const st = this.support.activate(p.pass, 'control-plane');
        this.notify({ title: 'Support mode is on', body: `Your organization started support mode${st.until ? ` until ${new Date(st.until).toLocaleTimeString()}` : ''}. Settings → License can end it.`, level: 'warning', source: 'administrator' });
        return { active: st.active, tier: st.tier, until: st.until };
      }
      case 'xrdp.set': {
        // Only where nobody would see an administrator prompt pop up: a server where FBRX runs as root.
        if (process.getuid?.() !== 0) throw new CoreError('FORBIDDEN', 'FBRX does not run as root on this computer, so its administrator prompt would appear to the person there: set remote desktop up in FBRX OS → Settings → Remote desktop');
        if (!atLeast(this.license.status().tier, 'basic')) throw new CoreError('FEATURE_UNAVAILABLE', 'Remote desktop comes with FBRX Endpoint Pro');
        const st = await setXrdp(!!p.on, { root: true });
        this.xrdpCache = null;
        this.audit.append({ category: 'remote', action: p.on ? 'xrdp.setUp' : 'xrdp.turnedOff', actor: 'control-plane', outcome: 'success', details: { port: st.port, running: st.running } });
        return { running: st.running, port: st.port, addresses: st.addresses };
      }
    }
  }

  private xrdpCache: { at: number; value: Heartbeat['status']['xrdp'] } | null = null;
  /** Remote desktop on Linux for FBRX Command's device page, read at most every five minutes. */
  private async xrdpForCommand(): Promise<Heartbeat['status']['xrdp']> {
    if (process.platform !== 'linux') return null;
    if (this.xrdpCache && Date.now() - this.xrdpCache.at < 5 * 60_000) return this.xrdpCache.value;
    const s = await xrdpStatus().catch(() => null);
    const value = s ? { installed: s.installed, running: s.running, port: s.port, addresses: s.addresses.slice(0, 16), root: s.root } : null;
    this.xrdpCache = { at: Date.now(), value };
    return value;
  }

  // ---------------------------------------------------------------------------------- local API

  private ensureLocalApiTokens() {
    if (!this.vault.has(LOCAL_API_TOKEN)) this.rotateLocalApiTokens(false);
  }

  rotateLocalApiTokens(audit = true) {
    this.vault.set({ name: LOCAL_API_TOKEN, value: `fbrx_lapi_${randomBytes(32).toString('base64url')}`, kind: 'token' }, { internal: true });
    this.vault.set({ name: LOCAL_API_AGENT_TOKEN, value: `fbrx_lapi_${randomBytes(32).toString('base64url')}`, kind: 'token' }, { internal: true });
    if (audit) this.audit.append({ category: 'localapi', action: 'tokens.rotated', actor: 'user', outcome: 'success' });
    if (this.localApi.running) this.writeAgentTokenFile();
  }

  /** The MCP bridge reads the Local API address and the agent-scoped token from the data folder. */
  private writeAgentTokenFile() {
    const t = this.localApiTokens();
    if (!t) return;
    const file = join(this.paths.root, AGENT_TOKEN_FILE);
    writeFileSync(file, JSON.stringify({ url: `http://127.0.0.1:${this.settings.get().localApi.port}`, token: t.agent }), { mode: 0o600 });
    try {
      chmodSync(file, 0o600);
    } catch {
      /* windows: the data folder is already per-user */
    }
  }

  // ------------------------------------------------------------------------------- command center

  /** What this computer is: Endpoint Essentials, Pro or Ultra, or FBRX OS Education on a student computer. */
  /** Makes an installed model the one the agent uses, with the built-in runtime as the default AI, and starts it. */
  async useLocalModel(modelId: string): Promise<RuntimeStatus> {
    if (!this.models.get(modelId)) throw new CoreError('NOT_FOUND', 'Model is not installed');
    const ai = this.settings.get().ai;
    const local = ai.providers.find((x) => x.type === 'local-runtime');
    if (!local) throw new CoreError('UNAVAILABLE', 'This computer has no built-in runtime provider');
    this.settings.update({ runtime: { enabled: true, modelId }, ai: { providers: ai.providers.map((x) => (x.id === local.id ? { ...x, enabled: true } : x)), defaultProvider: local.id, defaultModel: '' } });
    if (this.runtime.loadedOrLoading) await this.runtime.stop();
    // Starts now when the runtime is there (otherwise at the first question, once it is installed).
    if (this.runtime.status().state === 'stopped') await this.runtime.start().catch(() => undefined);
    return this.runtime.status();
  }

  edition(): EditionStatus {
    const lic = this.license.status();
    const ed = this.meta.get<DeviceEdition>('fleet.edition');
    const vertical: Vertical = ed?.vertical ?? lic.vertical ?? 'business';
    const audience: Audience = ed?.audience ?? VERTICAL_AUDIENCES[vertical][0];
    return {
      tier: lic.tier,
      chosen: lic.chosen ?? lic.tier,
      ceiling: lic.ceiling ?? lic.tier,
      ceilingReason: lic.ceilingReason ?? 'standalone',
      trialUntil: lic.trialUntil ?? null,
      trialAvailable: !!lic.trialAvailable,
      enrolled: this.fleet.enrolled,
      tourDone: !!this.meta.get<boolean>('edition.tourDone'),
      vertical,
      audience,
      learner: isLearner(audience),
      productName: productNameFor(lic.tier, vertical, audience),
      licenseProblem: lic.problem ?? null,
    };
  }

  /** The person's choice in Settings → Edition (anything up to what this computer may run). */
  chooseEdition(tier: Tier, actor: string): EditionStatus {
    const before = this.license.status().tier;
    this.license.choose(tier);
    this.audit.append({ category: 'user', action: 'edition.chosen', actor, target: tier, outcome: 'success', details: { from: before } });
    return this.edition();
  }

  /** The day before the Pro trial ends, and when it has: what to say (alerts, once each). */
  private trialNotice(): { title: string; body: string } | null {
    const notice = this.license.takeTrialNotice();
    if (!notice) return null;
    const price = formatPrice(EDITION_PLANS.basic.monthly!);
    return notice === 'ending'
      ? { title: 'Your Pro trial ends tomorrow', body: `To keep Pro, get it for ${price} a month in Settings → Edition. Otherwise this computer goes back to Essentials, free, and nothing you saved goes away.` }
      : { title: 'Your Pro trial has ended', body: `This computer runs Essentials again, free, and nothing you saved went away. Pro is ${price} a month in Settings → Edition.` };
  }

  /** Starts this computer's free Pro trial (Settings → Edition), once. */
  startTrial(actor: string): EditionStatus {
    const until = this.license.startTrial().trialUntil;
    this.audit.append({ category: 'user', action: 'edition.trial', actor, target: 'basic', outcome: 'success', details: { until } });
    return this.edition();
  }

  /** The Essentials walkthrough was finished or skipped (or is to be shown again). */
  setTourDone(done: boolean): EditionStatus {
    this.meta.set('edition.tourDone', done);
    this.events.emit('license.changed', this.license.status());
    return this.edition();
  }

  /**
   * A message on a student's or child's computer sounded like they may be in danger. The school (or family) is told
   * which computer, when and what kind of concern, so a caring adult can check in; the message stays on the computer.
   */
  private reportConcern(category: 'self-harm' | 'harmed') {
    const what = category === 'self-harm' ? 'may be thinking about hurting themselves' : 'may be being hurt by someone';
    const who = this.edition().vertical === 'home' ? 'child' : 'student';
    this.audit.append({ category: 'agent', action: 'learner.concern', actor: 'learning-helper', outcome: 'info', details: { category } });
    if (this.fleet.enrolled) {
      this.fleet.reportEvent({ kind: 'alert', severity: 'critical', message: `${who === 'child' ? 'Child' : 'Student'} safety: the ${who} using ${this.deviceName()} ${what}. Please have a caring adult check in.`, data: { concern: category, device: this.deviceName() }, at: new Date().toISOString() });
    }
  }

  /** What IT sees about this computer on a help desk ticket (only when the person leaves "attach details" on). */
  private async ticketDiagnostics(): Promise<Record<string, unknown>> {
    const s = await this.status();
    const hb = await this.heartbeatStatus();
    // The network lookup can take a while on Windows; a ticket never waits more than a few seconds for it.
    let net: { ip: string | null; gateway: string | null; dns: string[] } | null = null;
    let timer: NodeJS.Timeout | undefined;
    try {
      const c = await Promise.race([this.net.context(), new Promise<null>((r) => (timer = setTimeout(() => r(null), 3000)))]);
      net = c ? { ip: c.ip, gateway: c.gateway, dns: c.dns.slice(0, 3) } : null;
    } catch {
      net = null;
    } finally {
      clearTimeout(timer);
    }
    return {
      computer: s.deviceName,
      system: `${osPlatform()} ${osArch()}`,
      appVersion: s.version,
      edition: this.edition().productName,
      uptimeHours: Math.round(hb.uptimeSeconds / 360) / 10,
      cpuLoadPct: hb.cpuLoad,
      memoryUsedPct: hb.memUsedPct,
      memoryGb: Math.round(hb.memTotalMb / 102.4) / 10,
      diskFreeGb: hb.diskFreeGb,
      network: net,
      problems: hb.services.filter((x) => x.state === 'failed' || x.state === 'degraded').map((x) => `${x.name}: ${x.state}`),
      errors24h: hb.errors24h,
    };
  }

  private idleProbe: (() => number) | null = null;

  /** The desktop shell says how long nobody has touched the computer (seconds). */
  setIdleProbe(probe: () => number): void {
    this.idleProbe = probe;
  }

  idleSeconds(): number {
    try {
      return this.idleProbe ? this.idleProbe() : Number.POSITIVE_INFINITY;
    } catch {
      return 0;
    }
  }

  /**
   * "Update now" from FBRX Command: installs the newest version from wherever this computer gets them. Computers with a
   * release feed from FBRX Command use it; computers installed from the GitHub repository download and run the installer.
   */
  private async installUpdate(p: { restartNow: boolean; source: 'auto' | 'command' | 'repository' }): Promise<unknown> {
    const feed = this.platform.updates;
    if (p.source !== 'repository' && feed && feed.status().feedUrl) {
      const st = await feed.check();
      if (p.source === 'command' || ['available', 'downloading', 'downloaded'].includes(st.state)) return feed.install({ restartNow: p.restartNow });
    }
    if (p.source !== 'command' && this.release.installRoot()) {
      const st = await this.release.check();
      if (st.state === 'current') return { state: 'current', message: `Already on the newest version (${st.currentVersion})` };
      if (st.state !== 'available') throw new Error(st.message ?? 'Could not read the release list in the repository');
      this.audit.append({ category: 'updates', action: 'repository.install', actor: 'control-plane', target: st.latest?.version ?? null, outcome: 'info' });
      return this.release.install();
    }
    if (feed) return feed.install({ restartNow: p.restartNow });
    throw new Error('This computer has no way to update itself: it was not installed from the repository and has no update feed');
  }

  /**
   * FBRX Digger: takes in the saved connections and network environments FBRX Endpoint handed over (2.5.0 moved them
   * here), each once and each checked as if typed in; one already here, or taken in before and since removed, is left.
   */
  adoptFromEndpoint(h: Record<string, unknown> | null = this.apps.fromEndpoint(HANDOVER_FILE)): { connections: number; environments: number } {
    if (!h) return { connections: 0, environments: 0 };
    const seen = new Set(this.meta.get<string[]>('apps.adopted') ?? []);
    const key = (b: { protocol?: unknown; host?: unknown; port?: unknown; username?: unknown }) => `${String(b.protocol)}|${String(b.host)}|${String(b.port)}|${String(b.username ?? '')}`;
    const here = new Set(this.consoles.bookmarks().map(key));
    const text = (v: unknown) => (typeof v === 'string' ? v : undefined);
    let connections = 0;
    for (const raw of Array.isArray(h.connections) ? h.connections.slice(0, 500) : []) {
      if (!raw || typeof raw !== 'object') continue;
      const b = raw as Record<string, unknown>;
      const k = key(b);
      if (seen.has(k) || here.has(k) || !['ssh', 'telnet', 'rdp', 'vnc'].includes(String(b.protocol)) || typeof b.host !== 'string') continue;
      seen.add(k);
      try {
        this.consoles.saveBookmark({ label: text(b.label), host: b.host, port: typeof b.port === 'number' ? b.port : undefined, protocol: b.protocol as ConnectionProtocol, username: text(b.username) ?? null, profileId: text(b.profileId) ?? null, vendor: text(b.vendor) ?? null, notes: text(b.notes) ?? '' });
        connections++;
      } catch {
        // Not a valid saved connection: left out.
      }
    }
    const envs = (Array.isArray(h.environments) ? h.environments.slice(0, 50) : []).filter((e) => {
      const k = `env|${String((e as { url?: unknown })?.url)}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
    // Network environments are FBRX Digger's; FBRX View takes the saved connections and the FBRX Servers.
    const environments = this.digger ? this.netenv.adopt(envs) : 0;
    if (this.view) {
      const known = new Set(this.servers.list().map((s) => `server|${s.host}|${s.port}`));
      for (const raw of Array.isArray(h.servers) ? h.servers.slice(0, 100) : []) {
        const s = (raw ?? {}) as Record<string, unknown>;
        const k = `server|${String(s.host)}|${String(s.port)}`;
        if (seen.has(k) || known.has(k) || typeof s.host !== 'string') continue;
        seen.add(k);
        try {
          const saved = this.servers.save({ name: text(s.name), address: s.host, port: typeof s.port === 'number' ? s.port : undefined, notes: text(s.notes) });
          if (typeof s.fingerprint === 'string') this.servers.trust(saved.id, s.fingerprint);
          connections++;
        } catch {
          // Not a valid server: left out.
        }
      }
    }
    this.meta.set('apps.adopted', [...seen].slice(-2000));
    if (connections || environments) {
      this.log.info('Brought over from FBRX Endpoint', { connections, environments });
      this.audit.append({ category: 'network', action: 'apps.adopted', actor: this.view ? 'view' : 'digger', outcome: 'success', details: { connections, environments } });
    }
    return { connections, environments };
  }

  private viewRequestTimer: NodeJS.Timeout | null = null;
  private viewPending: ViewRequest | null = null;

  /**
   * FBRX View: looks every two seconds for a connection FBRX Endpoint or FBRX Digger handed over (a file in their
   * data folder, VIEW_REQUEST_FILE), each once and only a fresh one. View fills in its connect dialog with it: the
   * person still connects.
   */
  private watchViewRequests(): void {
    const seen = new Set<string>();
    const look = () => {
      for (const app of ['os', 'digger'] as const) {
        const r = this.apps.fromApp(app, VIEW_REQUEST_FILE);
        if (!r || typeof r.id !== 'string' || seen.has(r.id)) continue;
        seen.add(r.id);
        if (!(Date.now() - Date.parse(String(r.at)) < 120_000)) continue;
        const protocol = r.protocol;
        if ((protocol !== 'rdp' && protocol !== 'vnc' && protocol !== 'ssh' && protocol !== 'telnet') || typeof r.host !== 'string' || !/^[A-Za-z0-9.:_-]{1,253}$/.test(r.host)) continue;
        const req: ViewRequest = {
          protocol,
          host: r.host,
          ...(typeof r.port === 'number' && Number.isInteger(r.port) && r.port > 0 && r.port < 65536 ? { port: r.port } : {}),
          ...(typeof r.username === 'string' && r.username.length <= 128 ? { username: r.username } : {}),
          ...(typeof r.label === 'string' ? { label: r.label.slice(0, 120) } : {}),
        };
        this.viewPending = req;
        this.events.emit('view.request', req);
        this.audit.append({ category: 'network', action: 'view.handedOver', actor: app === 'os' ? 'endpoint' : 'digger', target: `${req.protocol}://${req.host}`, outcome: 'success' });
      }
    };
    look();
    this.viewRequestTimer = setInterval(look, 2000);
    this.viewRequestTimer.unref?.();
  }

  /** FBRX View's window: the connection handed over since it last asked (once). */
  takeViewRequest(): ViewRequest | null {
    const r = this.viewPending;
    this.viewPending = null;
    return r;
  }

  /** FBRX View's proxy: every connection, refusal and end goes in the audit log. */
  viewProxy(): RemoteProxy {
    this.viewProxyInstance ??= new RemoteProxy({
      log: (level, msg) => this.log[level](msg),
      onSession: (e) =>
        this.audit.append({
          category: 'network',
          action: `view.session.${e.event}`,
          actor: 'user',
          target: `${e.kind}://${e.host}:${e.port}`,
          outcome: e.event === 'refused' ? 'failure' : 'success',
          details: { why: e.why ?? null, bytesIn: e.bytesIn ?? null, bytesOut: e.bytesOut ?? null },
        }),
    });
    return this.viewProxyInstance;
  }

  /**
   * The advanced network tools (scans, consoles, environments, adapters): from 2.5.0 FBRX Digger's alone, at Ultra (the
   * edition FBRX Endpoint's license gives the computer); FBRX Endpoint keeps the everyday ones.
   */
  networkTools(): boolean {
    return this.digger && !this.ultraOnly('Network tools');
  }

  /** Why the person cannot use the Terminal here (their organization turned it off from FBRX Command), or null. */
  terminalOff(): string | null {
    return this.settings.get().lab.terminal ? null : 'Your organization turned off the Terminal on this computer';
  }

  /**
   * Why device consoles (SSH and Telnet) cannot be opened here, or null. In FBRX OS they come with Pro (Essentials
   * keeps the command line and FBRX/1 for troubleshooting); FBRX Digger always has them.
   */
  consolesOff(): string | null {
    return this.terminalOff() ?? (this.sideApp || atLeast(this.license.status().tier, 'basic') ? null : `Device consoles come with ${TIER_NAMES.basic}`);
  }

  /** Why an Endpoint Ultra feature cannot be used on this computer (it runs Essentials or Pro), or null. */
  ultraOnly(what: string): string | null {
    return atLeast(this.license.status().tier, 'ultra') ? null : `${what} come with ${TIER_NAMES.ultra}`;
  }

  /** Why a Black Hole Edition feature cannot be used on this computer (it runs a lighter edition), or null. */
  blackHoleOnly(what: string): string | null {
    return atLeast(this.license.status().tier, 'blackhole') ? null : `${what} come with ${TIER_NAMES.blackhole}, on your FBRX account or through your organization's FBRX Command`;
  }

  /** False when the organization's network policy blocks every internet host. */
  internetAllowed(): boolean {
    return this.policy.policy.network.allowedDomains.length > 0;
  }

  /** Whether this computer's AI could take on help for another computer, and which AI it is. */
  private assistReady(): { ready: boolean; provider: string | null; model: string | null; local: boolean } {
    if (this.aiHalt() || this.edition().learner) return { ready: false, provider: null, model: null, local: false };
    try {
      const { config, model } = this.providers.resolve();
      return { ready: true, provider: config.name, model, local: config.type === 'local-runtime' || !config.cloud };
    } catch {
      return { ready: false, provider: null, model: null, local: false };
    }
  }

  private meshKeyPair(): KeyPair {
    const raw = this.vault.get(MESH_KEY, { allowInternal: true });
    if (raw) return JSON.parse(raw) as KeyPair;
    const kp = generateKeyPair();
    this.vault.set({ name: MESH_KEY, value: JSON.stringify(kp), kind: 'token' }, { internal: true });
    return kp;
  }

  private async meshStatusSummary() {
    const st = await this.status();
    const live = this.monitor.current;
    return {
      name: this.deviceName(),
      platform: st.platform,
      version: st.version,
      uptimeSeconds: live?.uptime ?? null,
      cpu: live?.cpu ?? null,
      memUsedPct: live ? Math.round((live.memUsed / live.memTotal) * 100) : null,
      battery: live?.battery ?? null,
      tempC: live?.tempC ?? null,
      services: st.services.map((x) => ({ name: x.title, state: x.state })),
      vault: st.vault.state,
      pendingApprovals: st.pendingApprovals,
      alerts: this.alerts.counts(),
      openTasks: this.workspace.listTasks().filter((t) => t.status !== 'done').length,
    };
  }

  /** What a paired phone's Home shows: this computer's edition and AI, the split-flap board and the notes from FBRX. */
  private async meshHome() {
    const st = this.settings.get();
    const tier = this.license.status().tier;
    const modelName = this.models.installed().find((m) => m.id === st.runtime.modelId)?.name ?? null;
    const aiReady = (await this.providers.status().catch(() => [])).some((p) => p.available);
    return {
      tier,
      agentName: st.ai.agentName,
      aiReady,
      modelName,
      board: homeBoard({ name: addressAs(st), agentName: st.ai.agentName, aiReady, deviceName: this.deviceName(), tier }),
      notes: notesFor({ tier, agentName: st.ai.agentName, modelName, paired: true }),
    };
  }

  /** Hermes Agent's setup on this computer (or one of its profiles), to take over (AI coordination). */
  agentSetup(profile = 'default'): AgentSetupPreview | null {
    const s = readHermes(hermesHome(), profile);
    return s ? previewOf(s) : null;
  }

  /**
   * Brings what the person chose of Hermes Agent's setup into FBRX OS, each through FBRX's own checks (the core
   * principles, what memory keeps, the vault for keys): its persona becomes the Personality's Who I am (the one before
   * is kept, so it can be undone), its memories become memories, its skills skills, its MCP servers connectors.
   */
  async adoptAgent(c: AgentAdoptChoice, actor: string): Promise<AgentAdoptResult> {
    const s = readHermes(hermesHome(), c.profile ?? 'default');
    if (!s) throw new CoreError('NOT_FOUND', 'Hermes Agent has no setup on this computer');
    const out: AgentAdoptResult = { brought: { personality: false, memories: 0, aboutYou: 0, skills: 0, servers: 0 }, notBrought: [] };
    const short = (t: string) => (t.length > 60 ? `${t.slice(0, 57)}…` : t);
    if (c.personality && s.personality) {
      try {
        this.personality.update({ section: 'Who I am', content: s.personality.slice(0, PERSONALITY_LIMITS.change), mode: 'replace' }, `${actor} (from Hermes Agent)`);
        out.brought.personality = true;
        if (s.personality.length > PERSONALITY_LIMITS.change) out.notBrought.push(`The end of its persona: SOUL.md is longer than the ${PERSONALITY_LIMITS.change.toLocaleString('en-US')} characters one change holds`);
      } catch (e) {
        out.notBrought.push(`Its persona: ${errorMessage(e)}`);
      }
    }
    for (const kind of ['memories', 'aboutYou'] as const) {
      if (!c[kind]) continue;
      for (const content of s[kind]) {
        try {
          this.memory.remember({ content, source: 'person', tags: ['hermes'] });
          out.brought[kind]++;
        } catch (e) {
          const err = toCoreError(e);
          out.notBrought.push(err.code === 'UNAVAILABLE' ? err.message : `“${short(content)}”: ${err.message}`);
          if (err.code === 'UNAVAILABLE') break;
        }
      }
    }
    for (const k of s.skills.filter((x) => c.skills.includes(x.name))) {
      try {
        this.skills.save({ name: k.name, when: k.when, steps: k.steps, source: 'yours' });
        out.brought.skills++;
        if (k.cut) out.notBrought.push(`The end of skill ${k.name}: it is longer than an FBRX skill holds`);
      } catch (e) {
        out.notBrought.push(`Skill ${k.name}: ${errorMessage(e)}`);
      }
    }
    const have = new Set(this.connectors.list().map((x) => `${x.type}|${x.name.toLowerCase()}`));
    for (const v of s.servers.filter((x) => c.servers.includes(x.name))) {
      if (have.has(`${v.type}|${v.name.toLowerCase()}`)) {
        out.notBrought.push(`MCP server ${v.name}: FBRX already has a connection by that name`);
        continue;
      }
      try {
        const config = { ...v.config } as Record<string, unknown>;
        if (v.type === 'mcp-http') config.authType = 'none';
        // Its keys go into the vault; the connection refers to them, so no key sits in its settings.
        if (v.secrets.length) {
          if (!this.vault.isUnlocked) throw new CoreError('UNAVAILABLE', 'it has keys, and the vault is locked: unlock it and bring it again');
          const env: Record<string, string> = {};
          const headers: Record<string, string> = {};
          for (const x of v.secrets) {
            const name = secretName(v.name, x.key);
            // A web server's first header is its sign-in, in the form's own fields (bearer token, or a named header).
            const bearer = x.where === 'headers' && /^authorization$/i.test(x.key) && /^bearer\s+/i.test(x.value);
            this.vault.set({ name, value: bearer ? x.value.replace(/^bearer\s+/i, '') : x.value, kind: 'api-key', description: `From Hermes Agent's MCP server ${v.name}`, tags: ['hermes'] });
            if (x.where === 'headers' && config.authType === 'none') Object.assign(config, bearer ? { authType: 'bearer', secretRef: name } : { authType: 'header', headerName: x.key, secretRef: name });
            else (x.where === 'env' ? env : headers)[x.key] = `\${secret:${name}}`;
          }
          if (Object.keys(env).length) config.env = env;
          if (Object.keys(headers).length) config.headers = headers;
        }
        // It starts in the background: a server that downloads itself first (npx) can take a while.
        await this.connectors.create({ name: v.name, type: v.type, config }, actor, { background: true });
        out.brought.servers++;
      } catch (e) {
        out.notBrought.push(`MCP server ${v.name}: ${errorMessage(e)}`);
      }
    }
    this.audit.append({ category: 'ai', action: 'agent.adopted', actor, outcome: 'success', details: { app: 'hermes', profile: s.profile, ...out.brought, notBrought: out.notBrought.length } });
    return out;
  }

  /** Asks a configured AI provider for a second opinion, without tools. */
  async consult(providerId: string, prompt: string, model?: string): Promise<{ answer: string; providerId: string; model: string }> {
    if (this.aiHalt()) throw new CoreError('UNAVAILABLE', 'The AI is on emergency stop on this computer');
    const { provider, config, model: m } = this.providers.resolve(providerId, model);
    let answer = '';
    for await (const chunk of provider.chat({ model: m, messages: [{ role: 'user', content: prompt }], tools: [], temperature: 0.4, signal: AbortSignal.timeout(300_000) })) {
      if (chunk.type === 'text') answer += chunk.delta;
    }
    this.audit.append({ category: 'agent', action: 'consult', actor: 'user', outcome: 'success', details: { provider: config.id, model: m } });
    return { answer, providerId: config.id, model: m };
  }

  private readonly quickRuns = new Map<string, AbortController>();

  /**
   * A quick answer for a side panel (code lab, event viewer, task manager): the default model, no tools, streamed as
   * `ai.quick` events. The context (code, log lines, process details) has known secrets masked before it leaves.
   */
  async quick(p: { reqId: string; prompt: string; context?: string; history?: Array<{ role: 'user' | 'assistant'; content: string }> }): Promise<{ answer: string; model: string }> {
    if (this.aiHalt()) throw new CoreError('UNAVAILABLE', 'The AI is on emergency stop on this computer');
    const { provider, config, model } = this.providers.resolve();
    const ctrl = new AbortController();
    this.quickRuns.get(p.reqId)?.abort();
    this.quickRuns.set(p.reqId, ctrl);
    const s = this.settings.get();
    const who = addressAs(s);
    const system = [
      `You are ${s.ai.agentName || 'Fabrix'}, the assistant built into FBRX OS, answering in a side panel next to the person's work.`,
      'Be direct and practical. Use short paragraphs or bullets and Markdown code blocks with a language tag for any code.',
      'You cannot run anything yourself here; when something should be run, say exactly what and where.',
      ...(who ? [`You are helping ${who}.`] : []),
    ].join(' ');
    const context = p.context ? this.redactor.redact(p.context).text : '';
    // Turns alternate and start with a question (some providers insist); back-to-back turns of one side are merged.
    const turns: Array<{ role: 'user' | 'assistant'; content: string }> = [];
    for (const h of [...(p.history ?? []).slice(-8), { role: 'user' as const, content: context ? `${p.prompt}\n\n---\n${context}` : p.prompt }]) {
      if (!h.content.trim() || (!turns.length && h.role === 'assistant')) continue;
      const last = turns[turns.length - 1];
      if (last?.role === h.role) last.content += `\n\n${h.content}`;
      else turns.push({ role: h.role, content: h.content });
    }
    const messages: ProviderMessage[] = [{ role: 'system', content: system }, ...turns];
    let answer = '';
    let pending = '';
    let last = 0;
    const flush = () => {
      if (!pending) return;
      this.events.emit('ai.quick', { reqId: p.reqId, delta: pending });
      pending = '';
      last = Date.now();
    };
    const timeout = setTimeout(() => ctrl.abort(), 300_000);
    try {
      // A quick answer: a model on this computer answers straight away instead of thinking first.
      for await (const chunk of provider.chat({ model, messages, tools: [], temperature: 0.3, ...(config.cloud ? {} : { reasoning: false }), signal: ctrl.signal })) {
        if (chunk.type === 'text') {
          answer += chunk.delta;
          pending += chunk.delta;
          if (Date.now() - last > 66) flush();
        } else if (chunk.type === 'done' && chunk.finishReason === 'error' && !answer) throw new CoreError('UNAVAILABLE', chunk.message || 'The model did not answer');
        if (this.aiHalt()) ctrl.abort();
      }
      flush();
    } catch (e) {
      flush();
      if (!ctrl.signal.aborted) throw toCoreError(e);
    } finally {
      clearTimeout(timeout);
      if (this.quickRuns.get(p.reqId) === ctrl) this.quickRuns.delete(p.reqId);
    }
    this.audit.append({ category: 'agent', action: 'quick', actor: 'user', outcome: 'success', details: { provider: config.id, model, chars: answer.length } });
    return { answer, model };
  }

  cancelQuick(reqId: string): void {
    this.quickRuns.get(reqId)?.abort();
  }

  private localApiTokens(): { full: string; agent: string } | null {
    if (!this.vault.isUnlocked) return null;
    const full = this.vault.get(LOCAL_API_TOKEN, { allowInternal: true });
    const agent = this.vault.get(LOCAL_API_AGENT_TOKEN, { allowInternal: true });
    return full && agent ? { full, agent } : null;
  }

  // ------------------------------------------------------------------------------- provisioning

  /**
   * A license key saved as `fbrx-license.key` in the data folder (by the setup wizard or IT tooling) is activated on
   * start and the file removed. A key that does not verify is kept as `fbrx-license.key.rejected` for inspection.
   */
  private applyLicenseFile(): void {
    const file = join(this.paths.root, LICENSE_FILE_NAME);
    if (!existsSync(file)) return;
    try {
      const status = this.license.activate(readFileSync(file, 'utf8').trim());
      rmSync(file, { force: true });
      this.audit.append({ category: 'license', action: 'activated', actor: 'license-file', outcome: 'success', details: { edition: status.edition, customer: status.customer } });
      this.log.info('License activated from file', { edition: status.edition, customer: status.customer });
    } catch (err) {
      renameSync(file, `${file}.rejected`);
      this.audit.append({ category: 'license', action: 'activated', actor: 'license-file', outcome: 'failure', details: { reason: errorMessage(err) } });
      this.log.warn('License file rejected', { error: errorMessage(err) });
    }
  }

  /**
   * Zero-touch deployment: an `fbrx-provision.json` (from the admin console) placed in the data folder or
   * next to the installer enrolls this workstation, optionally after restoring a golden template snapshot.
   */
  private async applyProvisioning(): Promise<void> {
    if (this.fleet.enrolled) return;
    const file = this.provisioningFiles.find((f) => existsSync(f));
    if (!file) return;
    const raw = JSON.parse(readFileSync(file, 'utf8'));
    const prov = ProvisioningFileSchema.parse(raw);
    this.log.info('Provisioning file found', { file, server: prov.serverUrl });
    const stateKey = `provisioning.${prov.enrollmentToken.slice(-8)}`;
    if (prov.templateSnapshotUrl && !this.meta.get(`${stateKey}.templateApplied`)) {
      const init = { signal: AbortSignal.timeout(30 * 60_000) };
      const pinned = prov.serverFingerprint && new URL(prov.templateSnapshotUrl).origin === new URL(prov.serverUrl).origin;
      const res = pinned ? await pinnedFetch(prov.templateSnapshotUrl, init, pinnedAgent(prov.serverFingerprint!)) : await fetch(prov.templateSnapshotUrl, init);
      if (!res.ok) throw new Error(`Template snapshot download failed: HTTP ${res.status}`);
      const tmp = join(this.paths.tmp, `template-${Date.now()}.fbrxsnap`);
      writeFileSync(tmp, Buffer.from(await res.arrayBuffer()));
      await stageRestore({ file: tmp, passphrase: prov.templateSnapshotPassphrase ?? '', mode: 'clone', paths: this.paths, keychain: this.platform.keychain });
      rmSync(tmp, { force: true });
      // Record in the staged database's successor: the marker lives in the provisioning file itself.
      writeFileSync(file, JSON.stringify({ ...raw, templateApplied: true }, null, 2));
      this.audit.append({ category: 'provisioning', action: 'template.staged', actor: 'provisioning', outcome: 'success', details: { url: prov.templateSnapshotUrl } });
      this.platform.requestRestart('provisioning');
      return;
    }
    await this.fleet.enroll(prov.serverUrl, prov.enrollmentToken, prov.deviceName, 'provisioning', prov.audience, prov.serverFingerprint);
    try {
      renameSync(file, `${file}.applied`);
    } catch {
      /* read-only location (e.g. next to the installer) */
    }
    this.audit.append({ category: 'provisioning', action: 'enrolled', actor: 'provisioning', outcome: 'success', details: { server: prov.serverUrl } });
  }
}
