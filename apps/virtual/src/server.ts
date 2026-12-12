import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { hostname, networkInterfaces } from 'node:os';
import { ServerAlerts } from './alerts/service';
import { alertRoutes } from './routes/alerts';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { createServer as createHttpServer, type Server } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Fastify, { type FastifyInstance } from 'fastify';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import websocket from '@fastify/websocket';
import fastifyStatic from '@fastify/static';
import { ZodError } from 'zod';
import { Db, FBRX_SIGNATURE_HEADER, signFbrxAlert } from '@fbrx/shared/node';
import type { VirtualConfig } from './config';
import { VIRTUAL_MIGRATIONS } from './migrations';
import { loadMasterKey, writeMasterKey } from './keys';
import { Audit } from './audit';
import { Auth } from './auth';
import { IsoLibrary } from './isos';
import { HardwareService } from './hardware/service';
import { BmcService } from './bmc/service';
import { ConsoleTickets } from './console-proxy';
import { CoreLink } from './core-link';
import { HostMeshMark, runNft, type NftRunner } from './mesh-mark';
import { bearer, type VirtualContext } from './context';
import { VirtualError, conflict } from './errors';
import { loadTls } from './tls';
import type { Hypervisor } from './drivers/types';
import { ISOS_POOL } from './drivers/types';
import { LibvirtHypervisor } from './drivers/libvirt';
import { SimulatedHypervisor } from './drivers/simulated';
import { NoHypervisor } from './drivers/none';
import { DEFAULT_PATHS, haProblem, netDevice, starterConfig, type GateConfig, type GateHa } from '@fbrx/gate';
import { GateEngine, GateHaSwitch, GateStore, LinuxApplier, SimulatedApplier, type GateApplier } from '@fbrx/gate/node';
import { directoryUserProblem, networkOf, parseCidr } from '@fbrx/shared';
import { authRoutes } from './routes/auth';
import { vmRoutes } from './routes/vms';
import { storageRoutes } from './routes/storage';
import { hardwareRoutes } from './routes/hardware';
import { bmcRoutes } from './routes/bmc';
import { coreRoutes } from './routes/core';
import { gateRoutes } from './routes/gate';
import { domeRoutes } from './routes/dome';
import { timeRoutes } from './routes/time';
import { filesRoutes } from './routes/files';
import { directoryRoutes } from './routes/directory';
import { DirectoryService, fitName } from './directory/service';
import { HaService } from './ha/service';
import { CommandHa } from './ha/command';
import { HaCopy, type CopySource } from './ha/copy';
import { plainNames, ShareMirror, systemNames } from './ha/shares';
import { AiMirror } from './ha/ai';
import { LinuxUpdater, PairUpdate, type ServerUpdater } from './ha/update';
import { DEFAULT_UPDATE_PATHS } from './server-update';
import { LibvirtVmDisks, LibvirtVmHost } from './ha/vm-disks';
import { VmRole, withPairAutostart } from './ha/vm-role';
import { VmMirror, withCopyHolds } from './ha/vms';
import { PairAddress, pairMac } from './ha/address';
import { AvailabilityLog, availabilityPart, monthReport, type AvailabilityPart } from './availability';
import { haRoutes } from './routes/ha';
import { fabrixWebRoutes } from './routes/fabrix-web';
import { hermesRoutes } from './routes/hermes';
import { agentRoutes } from './routes/agents';
import { aiNodeRoutes } from './routes/ai-nodes';
import { nodeRoutes } from './routes/node';
import { AiNodes } from './ai-nodes';
import { ServerNodeImage } from './server-node-image';
import { NodeSetupServer } from './ai-node-setup';
import { NodeRelayServer } from './node-relay';
import { NodeGateway } from './node-gateway';
import { NodeApps, simulatedNodeApps, type NodeAppsOptions } from './node-apps';
import { NodeAppInstaller } from './node-app-install';
import { applyNodeFirewall } from './node-firewall';
import { serverResources } from './resources';
import { HermesAccess } from './hermes';
import { ServerAgents } from './agents';
import { FabrixWeb } from './fabrix-web/service';
import { buildFabrixWebServer } from './fabrix-web/routes';
import { readEnv, roleRoutes } from './routes/roles';
import { hostBridgeRoutes } from './routes/host-bridge';
import { commandRoutes, commandRule } from './routes/command';
import { terminalRoutes } from './routes/terminal';
import { troubleshootRoutes } from './routes/troubleshoot';
import { TimeService } from './time/service';
import { FilesService } from './files/service';
import { LinuxFilesSystem, run as runCommand, SimulatedFilesSystem, type FilesSystem } from './files/system';
import { LinuxCablePorts, type CablePorts } from './ha/cable';
import { memoryNft } from './files/priority';
import { LibvirtTimeDriver, SimulatedTimeDriver, type TimeDriver } from './time/driver';
import { LinuxTimeCopier, SimulatedTimeCopier, type TimeCopier } from './time/copy-out';
import { ConntrackSensor, DevicesSensor, DnsLogSensor, DomeEngine, DomeStore, SimulatedSensor, type DomeSensor } from '@fbrx/dome/node';
import { AI_NODE_NETWORK, AI_NODE_PROVIDER_PORT, AI_NODE_PROXY_PORT, DEFAULT_CONTROL_PLANE_PORT, monthOf, type EffectiveSettings, type HaStatus, type MeshNetworkComputer } from '@fbrx/shared';

/** The pair's number for its virtual MAC addresses (1 to 200), the same on both servers. */
const pairVrid = (pairId: string) => 1 + (createHash('sha256').update(pairId).digest()[0]! % 200);

function readVersion(): string {
  if (process.env.FBRX_V_VERSION) return process.env.FBRX_V_VERSION;
  try {
    let dir = dirname(fileURLToPath(import.meta.url));
    for (let i = 0; i < 5; i++) {
      const pj = join(dir, 'package.json');
      if (existsSync(pj)) return JSON.parse(readFileSync(pj, 'utf8')).version;
      dir = dirname(dir);
    }
  } catch {
    /* bundled */
  }
  return '0.0.0';
}

export interface BuiltVirtual {
  app: FastifyInstance;
  ctx: VirtualContext;
  close(): Promise<void>;
}

export interface BuildOptions {
  hypervisor?: Hypervisor;
  /** This server's own updates (tests; by default FBRX Server's, on an installed one). */
  updater?: ServerUpdater | null;
  /** This server's free ports, for a cable straight to its partner (tests: a pretend one; default: the system's). */
  haCable?: CablePorts | null;
  /** Talks to the management controller with this instead of HTTPS (tests). */
  bmcFetch?: typeof fetch;
  /** Talks to the server's FBRX core with this (tests). */
  coreFetch?: typeof fetch;
  /** Runs nft with this (tests). */
  nft?: NftRunner;
  /** How the apps for AI Nodes are fetched (tests give their own). */
  nodeApps?: Pick<NodeAppsOptions, 'latest' | 'install' | 'pack'>;
  /** FBRX Gate applies through this (tests). */
  gateApplier?: GateApplier;
  /** FBRX MiniDome listens to these instead (tests). */
  domeSensors?: DomeSensor[];
  /** FBRX Time works through this (tests). */
  timeDriver?: TimeDriver;
  timeCopier?: TimeCopier;
  /** The file server works through this (tests). */
  filesSystem?: FilesSystem;
}

export function makeHypervisor(config: VirtualConfig): Hypervisor {
  if (config.driver === 'none') return new NoHypervisor();
  return config.driver === 'libvirt'
    ? new LibvirtHypervisor({ uri: config.libvirtUri, imagesDir: config.imagesDir, isosDir: config.isosDir })
    : new SimulatedHypervisor({ dataDir: config.dataDir, isosDir: config.isosDir });
}

export async function buildServer(config: VirtualConfig, opts: BuildOptions = {}): Promise<BuiltVirtual> {
  mkdirSync(config.dataDir, { recursive: true });
  const tls = loadTls(config);
  const app = Fastify({
    logger: config.logLevel === 'silent' ? false : { level: config.logLevel, redact: ['req.headers.authorization', 'req.query.ticket'] },
    trustProxy: config.trustProxy,
    bodyLimit: 2 * 1024 * 1024,
    serverFactory: (h) => (tls ? createHttpsServer({ key: tls.key, cert: tls.cert }, h) : createHttpServer(h)) as Server,
  }) as unknown as FastifyInstance;
  const db = new Db(join(config.dataDir, 'virtual.db'));
  db.migrate(VIRTUAL_MIGRATIONS);
  const key = loadMasterKey(config.dataDir);
  const hv = opts.hypervisor ?? makeHypervisor(config);
  const version = readVersion();
  // Its alerts (FBRX Alert v1): the drives, and what the gate, FBRX Time and MiniDome report, below.
  const alerts = new ServerAlerts({
    db,
    key,
    host: hostname(),
    log: (level, msg) => app.log[level](msg),
    dirs: [...new Set([config.dataDir, config.imagesDir])],
    gateProblems: config.roles.includes('gate') ? async () => (ctx.gate ? (await ctx.gate.engine.live()).problems : []) : undefined,
  });
  // FBRX Command on this server (the command role): in a pair it runs on the active server only, on its copy.
  const commandHa = config.roles.includes('command') ? new CommandHa({ envFile: config.command.envFile, secretsFile: config.command.secretsFile }) : null;
  let commandSource: CopySource | null = null;
  // High availability: what the roles do when this server starts or stops serving comes with each role's copy.
  const gateRole = {
    activate: async (_reason: string): Promise<Array<{ at: string; text: string }>> => [],
    deactivate: async (_reason: string): Promise<Array<{ at: string; text: string }>> => [],
    status: (): ReturnType<NonNullable<ConstructorParameters<typeof HaService>[0]['gateStatus']>> => null,
    prepare: (): void => undefined,
  };
  // Each role's state as it changes, for the availability report: standby while the pair's other server serves, down
  // while a critical alert about it is open (and while this server is not running, noted when it starts again).
  const availability = new AvailabilityLog({
    db,
    roles: () => [...new Set([...config.roles, 'directory'])],
    probe: (role) => {
      if (ha.pairNet() && !ha.serving()) return { state: 'standby' };
      const open = alerts.list().open.find((r) => r.alert.severity === 'critical' && r.alert.source.role === role);
      return open ? { state: 'down', why: open.alert.title } : { state: 'up' };
    },
    log: (level, msg) => app.log[level](msg),
  });
  const availabilityHalf = (month: string): AvailabilityPart =>
    availabilityPart({ server: ha.serverName(), log: availability, alerts: (from, to) => alerts.between(from, to), events: (from, to) => ha.eventsBetween(from, to), month, now: Date.now() });
  // The pair's address: on the server that serves, where computers reach the shares (and Command) whichever it is.
  const pairAddress = new PairAddress({ run: config.ha.address === 'linux' ? runCommand : null, log: (level, msg) => app.log[level](msg) });
  // Addresses it must not be: the partner's, and the gate's gateway addresses (they move with the pair already).
  const addressTaken = (): string[] => [...(ha.pairNet() ? [ha.pairNet()!.partnerIp] : []), ...(gateRole.status()?.networks ?? []).map((n) => n.gateway.split('/')[0]!)];
  const addressRole = async (on: boolean): Promise<Array<{ at: string; text: string }>> => {
    const address = ha.pairAddress();
    const net = ha.pairNet();
    const steps = on && address && net ? await pairAddress.up(address, pairMac(pairVrid(net.pairId)), addressTaken()) : await pairAddress.down();
    return steps.map((text) => ({ at: new Date().toISOString(), text }));
  };
  // The file server's half of a takeover: Samba offers the shares on the server that serves, and none on the standby.
  const filesRole = async (on: boolean): Promise<Array<{ at: string; text: string }>> => {
    if (!ctx.files) return [];
    try {
      await ctx.files.refresh();
      return [{ at: new Date().toISOString(), text: on ? 'File server: the shares are offered here' : 'File server: the shares are no longer offered here' }];
    } catch (e) {
      return [{ at: new Date().toISOString(), text: `File server: the shares could not be ${on ? 'offered' : 'withdrawn'} (${(e as Error).message})` }];
    }
  };
  // FBRX Server updating itself, on an installed server: the pair updates the standby first, then the other.
  const updater = opts.updater !== undefined ? opts.updater : existsSync(DEFAULT_UPDATE_PATHS.releaseFile) ? new LinuxUpdater() : null;
  const ha = new HaService({
    updates: updater ? async (step) => (step === 'check' ? updater.check() : (await updater.commit(), null)) : undefined,
    // fbrx-server reads it: it does not update the server that serves a pair by itself (the pair update does).
    onState: updater ? (state, partner) => writeFileSync('/run/fbrx-ha-state', `STATE=${state}\nPARTNER=${(partner ?? '').replace(/[^\w.-]/g, '')}\n`) : undefined,
    db,
    key,
    name: hostname(),
    version,
    port: config.port,
    heartbeatPort: config.ha.heartbeatPort,
    bind: config.ha.bind,
    fingerprint: tls?.fingerprint ?? null,
    alerts,
    heartbeatMs: config.ha.heartbeatMs,
    handBackAfterMs: config.ha.handBackAfterMs,
    hearMs: config.ha.hearMs,
    // On FBRX Server's own system the pair finds a cable between the two by itself.
    cable: opts.haCable !== undefined ? opts.haCable : config.ha.address === 'linux' ? new LinuxCablePorts({ run: runCommand, log: (level, msg) => app.log[level](msg) }) : null,
    // Each role's half of a takeover (FBRX Gate's below); the others serve from their copy as it is.
    // Command starts once the gate's addresses are here (computers reach it at one of them), and stops first.
    roles: {
      // The virtual machines start last (their networks are here by then) and stop first.
      activate: async (reason) => {
        const steps = [...(await gateRole.activate(reason)), ...(await addressRole(true)), ...((await commandHa?.activate()) ?? []), ...(await filesRole(true)), ...((await vmRole?.activate(reason)) ?? [])];
        availability.sample();
        return steps;
      },
      deactivate: async (reason, o) => {
        const steps = [...((await vmRole?.deactivate(reason, o)) ?? []), ...(await filesRole(false)), ...((await commandHa?.deactivate()) ?? []), ...(await addressRole(false)), ...(await gateRole.deactivate(reason))];
        availability.sample();
        return steps;
      },
    },
    files: [...(config.roles.includes('gate') && config.gate.mode === 'linux' ? [{ name: 'dhcp-leases', path: join(DEFAULT_PATHS.varDir, 'dnsmasq.leases') }] : []), ...(commandHa?.files() ?? [])],
    warnings: (witnessUrl, partner): string[] => [
      ...(commandHa && !commandSource ? ['FBRX Command is not copied: it had not started yet when this console did. Restart the console (sudo systemctl restart fbrx-virtual).'] : []),
      ...(commandHa?.warnings(witnessUrl, [...(gateRole.status()?.networks ?? []).map((n) => n.gateway.split('/')[0]!), ...(ha.pairAddress() ? [ha.pairAddress()!.split('/')[0]!] : [])], partner) ?? []),
    ],
    gateStatus: () => gateRole.status(),
    addressStatus: (address): HaStatus['address'] => pairAddress.status(address, addressTaken()),
    availability: (month): AvailabilityPart => availabilityHalf(month),
    onTakeover: (since, partner): void => availability.gap(since, `${partner} fell silent, and nothing served until ${ha.serverName()} took over`),
    onAddressChange: (): void => void addressRole(ha.currentState() === 'active' && !!ha.pairNet()).then((steps) => steps.forEach((s) => app.log.info(`High availability: ${s.text}`))),
    onGateChange: () => void ctx.gate?.engine.applyRunning().catch((e) => app.log.warn(`FBRX Gate: ${(e as Error).message}`)),
    log: (level, msg) => app.log[level](msg),
    adoptKey: (k, old) => {
      if (process.env.FBRX_V_MASTER_KEY) throw conflict('This server’s key is set by FBRX_V_MASTER_KEY: set the same one on both servers');
      ctx.bmc.reseal(old, k);
      key.set(k);
      writeMasterKey(config.dataDir, k);
    },
  });
  // In a pair the virtual machines' disks are copied to the standby a few seconds behind, with their definitions; FBRX's
  // own snapshots and backups hold a machine's copy for their moment.
  const vmStore = {
    get: <T>(k: string): T | null => {
      const r = db.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', k);
      return r ? (JSON.parse(r.value) as T) : null;
    },
    put: (k: string, v: unknown) => db.run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', k, JSON.stringify(v)),
  };
  const vmWork = join(config.dataDir, 'ha-vms');
  const vmDisks = config.driver === 'libvirt' ? new LibvirtVmDisks({ uri: config.libvirtUri, imagesDir: config.imagesDir, workDir: vmWork, autostartOf: (id, libvirt) => vmRole?.autostartOf(id, libvirt) ?? libvirt }) : null;
  const vmCopy = vmDisks
    ? new VmMirror({
        source: vmDisks,
        target: vmDisks,
        store: vmStore,
        send: (payload, timeoutMs) => ha.toPartner('vms', payload, timeoutMs),
        log: (level, msg) => app.log[level](msg),
        schedule: () => ha.vmCopySchedule(),
        readFile: async (path) => {
          const st = statSync(path);
          return { data: readFileSync(path), stamp: `${st.size}:${st.mtimeMs}` };
        },
      })
    : null;
  // On a takeover the standby starts the machines from its copies, in their start order; the server that stops
  // serving shuts its machines down and sends each as it was left.
  const vmRole: VmRole | null =
    vmCopy && vmDisks
      ? new VmRole({
          mirror: vmCopy,
          host: new LibvirtVmHost({ uri: config.libvirtUri, workDir: vmWork }),
          path: (d) => vmDisks.path(d),
          store: vmStore,
          paired: () => !!ha.pairNet(),
          serving: () => ha.serving(),
          standby: () => ha.currentState() === 'standby',
          partner: () => ha.partnerName(),
          log: (level, msg) => app.log[level](msg),
        })
      : null;
  if (vmCopy) {
    ha.useStream(vmCopy);
    void vmCopy.recover();
    vmRole?.start();
  }
  const ctx: VirtualContext = {
    pairUpdate: updater
      ? new PairUpdate({
          pair: {
            name: () => ha.serverName(),
            partnerName: () => ha.partnerName(),
            state: () => ha.currentState(),
            partnerHello: () => ha.partnerHello(),
            partnerUpdate: (step) => ha.partnerUpdate(step),
            switchover: (by) => ha.switchover(by, 'switchover'),
            event: (text, steps) => ha.note('update', text, steps),
          },
          updater,
          store: vmStore,
          log: (level, msg) => app.log[level](msg),
        })
      : null,
    config,
    version,
    db,
    hv: vmCopy ? withPairAutostart(withCopyHolds(hv, () => vmCopy), () => vmRole) : hv,
    vmCopy,
    auth: new Auth(db, config.sessionHours),
    audit: new Audit(db),
    isos: new IsoLibrary(config.isosDir, config.maxUploadBytes, () => hv.refreshPool(ISOS_POOL).catch(() => undefined)),
    hardware: new HardwareService(db, hv, config.sysRoot, (m) => app.log.warn(m)),
    bmc: new BmcService(db, key, opts.bmcFetch ?? null),
    tickets: new ConsoleTickets(),
    core: new CoreLink(config.core.url, config.core.tokenFile, opts.coreFetch),
    meshMark: new HostMeshMark(db, opts.nft),
    gate: null,
    dome: null,
    time: null,
    files: null,
    directory: new DirectoryService({ db, key, defaultName: hostname() }),
    ha,
    // push: set below, once the pair has started.
    availability: { log: availability, part: availabilityHalf, push: async () => undefined },
    // Made below, once there is a context to give it.
    fabrixWeb: undefined as unknown as FabrixWeb,
    hermes: undefined as unknown as HermesAccess,
    agents: undefined as unknown as ServerAgents,
    aiNodes: undefined as unknown as AiNodes,
    nodeApp: null,
    alerts,
    cliToken: randomBytes(32).toString('base64url'),
    log: app.log,
    tls: tls ? { fingerprint: tls.fingerprint, selfSigned: tls.selfSigned, notAfter: tls.notAfter } : null,
  };
  ctx.agents = new ServerAgents({ db, core: ctx.core, directory: ctx.directory, log: (msg) => app.log.debug(msg) });
  ctx.hermes = new HermesAccess({ core: ctx.core });
  // AI Nodes (2.8.0), on a real hypervisor only: their first-start setup, the gateway to their AI providers (this
  // server's core adds the key) and the web proxy are served on their network's gateway, and nothing else of the server
  // answers them.
  const libvirt = config.driver === 'libvirt';
  // The apps AI Nodes run, fetched from their makers by a server with a real hypervisor (stand-ins otherwise).
  const nodeApps = new NodeApps({ dir: join(config.dataDir, 'node-apps'), ...(opts.nodeApps ?? (libvirt ? {} : simulatedNodeApps)), log: (msg) => app.log.info(msg) });
  const nodeSetup = libvirt ? new NodeSetupServer({ setup: (id) => ctx.aiNodes.setup(id), log: (msg) => app.log.info(msg) }) : null;
  const nodeGateway = libvirt
    ? new NodeGateway({
        host: AI_NODE_NETWORK.gateway,
        providerPort: AI_NODE_PROVIDER_PORT,
        proxyPort: AI_NODE_PROXY_PORT,
        who: (ip, agentId, token) => ctx.aiNodes.gatewayWho(ip, agentId, token),
        forward: (providerId, path, req, res) => ctx.core.forward(providerId, path, req, res),
        app: (a) => ({ kept: nodeApps.kept(a), message: nodeApps.status(a).message }),
        rollback: (agentId) => ctx.aiNodes.rollback(agentId),
        audit: (agentId, action, details) => ctx.audit.record('fbrx', action, agentId, 'success', details),
      })
    : null;
  const onNodeNetwork = async () => {
    await nodeSetup!.listen();
    await nodeGateway!.listen();
    await applyNodeFirewall(opts.nft ?? runNft);
  };
  ctx.aiNodes = new AiNodes({
    db,
    hv,
    agents: ctx.agents,
    image: new ServerNodeImage({ dir: join(config.dataDir, 'server-node'), local: process.env.FBRX_V_SERVER_NODE_IMAGE || null }),
    resources: () => serverResources(ctx),
    imagesDir: config.imagesDir,
    ...(libvirt ? { onNetwork: onNodeNetwork } : {}),
    providers: () => ctx.core.call<EffectiveSettings>('settings.get', {}, 'ai-nodes', 15_000).then((e) => e.settings.ai.providers),
    apps: nodeApps,
    alert: (a) => void ctx.alerts.event({ ...a, role: 'ai' }).catch(() => undefined),
    audit: (action, target, details) => ctx.audit.record('fbrx', action, target, 'success', details),
  });
  ctx.fabrixWeb = new FabrixWeb(ctx, { tls, build: (web) => buildFabrixWebServer(ctx, web, tls) });

  try {
    await hv.prepare();
  } catch (e) {
    app.log.error(`The hypervisor is not ready: ${(e as Error).message}`);
  }
  await ctx.hardware.applyPinned().catch((e) => app.log.warn(`Interrupt placements not applied: ${(e as Error).message}`));
  await ctx.meshMark.restore().catch((e) => app.log.warn(`Mesh traffic marking not restored: ${(e as Error).message}`));

  // The command line on the server (fbrx-gate) signs in with this token, readable by root only.
  const cliFile = join(config.dataDir, 'cli.token');
  writeFileSync(cliFile, `${ctx.cliToken}\n`, { mode: 0o600 });
  chmodSync(cliFile, 0o600);

  // FBRX Gate: the gate role.
  let gateStore: GateStore | null = null;
  // In a high-availability pair: the pair's links (null: not paired, or this server lacks its own addresses).
  const gateHa = (c: GateConfig | null): GateHa | null => {
    const net = ha.pairNet();
    if (!net || !c) return null;
    const g: GateHa = { own: ha.gateOwn(), vrid: pairVrid(net.pairId), heartbeatPort: config.ha.heartbeatPort, link: null, partner: [net.partnerIp, ...(net.partnerLink ? [net.partnerLink] : [])], sync: null };
    if (haProblem(c, g)) return null;
    // Open connections go over the dedicated link when there is one, else over the network the partner is on.
    if (net.myLink && net.partnerLink) {
      const iface = Object.entries(networkInterfaces()).find(([, a]) => a?.some((x) => x.address === net.myLink))?.[0];
      if (iface) g.sync = { iface, own: net.myLink, partner: net.partnerLink };
    }
    if (!g.sync) {
      const n = c.networks.find((x) => networkOf(g.own[x.name]!) === networkOf(`${net.partnerIp}/${parseCidr(g.own[x.name]!)?.prefix ?? 24}`));
      if (n) g.sync = { iface: netDevice(n), own: g.own[n.name]!.split('/')[0]!, partner: net.partnerIp };
    }
    return g;
  };
  // What the last apply or takeover did (its steps), and which commit this server last applied.
  let gateSteps: string[] = [];
  let gatePrepared: number | null = null;
  if (config.roles.includes('gate')) {
    gateStore = new GateStore(join(config.dataDir, 'gate.db'));
    const applier = opts.gateApplier ?? (config.gate.mode === 'simulated' ? new SimulatedApplier() : new LinuxApplier({ paths: DEFAULT_PATHS, mode: 'networkd' }));
    const store = gateStore;
    const engine: GateEngine = new GateEngine({
      store,
      applier,
      paths: DEFAULT_PATHS,
      initial: () => gateStarter(config),
      log: (level, msg) => app.log[level](msg),
      ha: () => ({ paired: !!ha.pairNet(), serving: ha.serving(), ha: gateHa(store.meta<number>('running_id') ? engine.running() : null) }),
      // In a pair, after each apply the gateway links and the internet port are on (active) or off (standby).
      onApplied: async (c) => {
        gatePrepared = store.meta<number>('running_id');
        const g = gateHa(c);
        if (!g || !(applier instanceof LinuxApplier)) return;
        const sw = new GateHaSwitch(applier);
        gateSteps = ha.serving() ? await sw.up(c, g) : await sw.down(c, g);
      },
    });
    ctx.gate = { engine, applier };
    await engine.start();
    // A gate set up by the installer starts routing at once, like any router: your network on the LAN port.
    if (config.gate.first === 'commit' && !engine.running()) {
      await engine
        .commit({ by: 'installer', comment: 'Starter configuration (from the installer)' })
        .then((c) => app.log.info(`FBRX Gate: starter configuration in place (commit ${c.id})`))
        .catch((e) => app.log.error(`FBRX Gate: the starter configuration was not applied: ${(e as Error).message}`));
    }
  }

  // FBRX MiniDome: watches the network through the gate.
  let domeStore: DomeStore | null = null;
  if (config.roles.includes('minidome')) {
    const gate = ctx.gate;
    if (!gate) app.log.warn('FBRX MiniDome watches the network through FBRX Gate: add the gate role too (install.sh --roles …,gate,minidome)');
    else {
      domeStore = new DomeStore(join(config.dataDir, 'dome.db'));
      const current = () => gate.engine.running() ?? (config.gate.mode === 'simulated' ? gate.engine.candidate() : null);
      const sensors =
        opts.domeSensors ??
        (config.gate.mode === 'simulated'
          ? [new SimulatedSensor(current)]
          : [new DnsLogSensor(join(DEFAULT_PATHS.logDir, 'dnsmasq.log')), new ConntrackSensor(), new DevicesSensor({ leases: join(DEFAULT_PATHS.varDir, 'dnsmasq.leases'), gate: current })]);
      ctx.dome = new DomeEngine({
        store: domeStore,
        sensors,
        mode: config.gate.mode,
        gate: current,
        gateAddresses: async () => {
          const wan = (await gate.engine.live()).wan.address;
          return wan ? [wan] : [];
        },
        feedCache: join(config.dataDir, 'dome-feeds.json'),
        learnMs: config.gate.mode === 'simulated' ? 20_000 : undefined,
        // FBRX computers hear what was seen from them through the FBRX core (ai role) and FBRX Mesh.
        notify: async (f) => {
          if (!f.device.ip) return null;
          const finding = { kind: f.kind, severity: f.severity, title: f.title, detail: f.detail, subject: f.subject, evidence: f.evidence.slice(0, 10), at: f.lastAt };
          const r = await ctx.core.call<{ delivered: string | null }>('mesh.network.notify', { address: f.device.ip, finding }, 'minidome', 15_000);
          return r.delivered;
        },
        computers: async () => (await ctx.core.call<MeshNetworkComputer[]>('mesh.network.computers', {}, 'minidome', 20_000)).map((c) => ({ name: c.name, addresses: c.addresses, protection: c.protection })),
        // Each new finding is an alert of its own (threats, devices that joined); MiniDome's page has the rest.
        onFinding: (f) =>
          void alerts
            .event({ rule: `dome_${f.kind}`.slice(0, 64), subject: f.subject ?? undefined, role: 'minidome', severity: f.severity === 'info' ? 'info' : f.severity === 'warning' ? 'warning' : 'critical', title: f.title, detail: f.detail, yours: 'Look at it on the MiniDome page: resolve it, or block the device.' })
            .catch(() => undefined),
        log: (level, msg) => app.log[level](msg),
      });
      ctx.dome.start();
    }
  }

  // FBRX Time: the time role.
  if (config.roles.includes('time')) {
    let time: TimeService | null = null;
    const driver = opts.timeDriver ?? (config.time.mode === 'libvirt' ? new LibvirtTimeDriver({ uri: config.libvirtUri, facts: (img) => time!.factsOf(img), hold: vmCopy ? (id, fn) => vmCopy.hold(id, fn) : undefined }) : new SimulatedTimeDriver({ delayMs: 1500 }));
    time = new TimeService({
      db,
      hv: ctx.hv,
      driver,
      dir: config.time.dir,
      shareFile: config.time.shareFile,
      imagesDir: config.imagesDir,
      // The AI Nodes, backed up as nodes: each agent's data, every night (2.8.0).
      nodes: ctx.aiNodes.timeNodes(),
      log: (level, msg) => app.log[level](msg),
      // With the ai role, this server's AI looks at checks that fail or warn.
      advise: config.roles.includes('ai') ? (prompt) => ctx.core.call<{ answer: string; model: string }>('ai.quick', { reqId: randomUUID(), prompt }, 'fbrx-time', 120_000) : undefined,
      // Copies of each new image off the server (Settings): a NAS, an NFS export or a drive plugged in.
      copier: opts.timeCopier ?? (config.time.mode === 'libvirt' ? new LinuxTimeCopier({ workDir: join(config.dataDir, 'time-work') }) : new SimulatedTimeCopier(join(config.dataDir, 'time-copies'))),
      key,
      // A backup, check, restore or copy that fails is a problem until the same one next works.
      onTask: (t) => {
        const subject = `${t.kind}:${t.subject}`;
        const what = { backup: 'backup', check: 'boot check', restore: 'restore', import: 'import', copy: 'copy off the server' }[t.kind] ?? t.kind;
        if (t.state === 'failed') void alerts.raise({ rule: 'time_task_failed', subject, role: 'time', severity: 'warning', title: `FBRX Time: the ${what} of ${t.subject} failed`, detail: t.detail, yours: 'Open FBRX Time to see why (Fabrix can explain a failed check), then run it again.' }).catch(() => undefined);
        else if (t.state === 'done') void alerts.clear('time_task_failed', subject).catch(() => undefined);
      },
    });
    ctx.time = time;
    time.start();
  }

  // The AI role in a pair: the standby keeps the active server's model downloaded and loaded.
  const aiCopy = config.roles.includes('ai') ? new AiMirror({ core: ctx.core, send: (payload, timeoutMs) => ha.toPartner('ai', payload, timeoutMs), log: (level, msg) => app.log[level](msg) }) : null;
  if (aiCopy) ha.useStream(aiCopy);

  // The file server: the files role.
  if (config.roles.includes('files')) {
    const linux = config.files.mode === 'linux';
    const system = opts.filesSystem ?? (linux ? new LinuxFilesSystem({ root: config.files.root, smbConf: config.files.smbConf, workDir: join(config.dataDir, 'files-work') }) : new SimulatedFilesSystem(config.files.root));
    // In a high-availability pair what is saved in the shares is copied to the standby as it is saved, with the
    // share accounts (their Samba hashes).
    const shares = new ShareMirror({
      root: system.root,
      send: (payload, timeoutMs) => ha.toPartner('shares', payload, timeoutMs),
      names: system.kind === 'linux' ? systemNames((p) => readFileSync(p, 'utf8')) : plainNames,
      accounts: { read: () => system.readAccounts(), write: (list) => system.writeAccounts(list) },
      log: (level, msg) => app.log[level](msg),
    });
    ha.useStream(shares);
    ctx.files = new FilesService({
      serving: () => ha.serving(),
      onAccounts: () => shares.accountsChanged(),
      db,
      hv: ctx.hv,
      system,
      nft: opts.nft ?? (linux ? runNft : memoryNft()),
      key,
      log: (level, msg) => app.log[level](msg),
      gate: () => ctx.gate,
      advise: config.roles.includes('ai') ? (prompt) => ctx.core.call<{ answer: string; model: string }>('ai.quick', { reqId: randomUUID(), prompt }, 'file-server', 120_000) : undefined,
    });
    ctx.files.start();
  }

  // FBRX Gate's half of a high-availability takeover. The standby has the whole configuration applied (links down,
  // DHCP stopped), so taking over only switches the gateway links and the internet port on: about a second. Without
  // its own addresses in each network it applies the configuration in full when it takes over (several seconds).
  let prepareTimer: NodeJS.Timeout | null = null;
  gateRole.activate = async () => {
    const gate = ctx.gate;
    const run = gate?.engine.running();
    if (!gate || !run) return [];
    const at = () => new Date().toISOString();
    gateSteps = [];
    const g = gateHa(run);
    if (g && gate.applier instanceof LinuxApplier && gatePrepared === gateStore!.meta<number>('running_id')) gateSteps = await new GateHaSwitch(gate.applier).up(run, g);
    else {
      await gate.engine.applyRunning();
      if (!g) gateSteps.push('Its whole configuration applied here (give each server an address of its own in each network, so the gate moves in a second)');
    }
    return gateSteps.map((text) => ({ at: at(), text: `FBRX Gate: ${text}` }));
  };
  gateRole.deactivate = async () => {
    const gate = ctx.gate;
    const run = gate?.engine.running();
    if (!gate || !(gate.applier instanceof LinuxApplier)) return [];
    const g = gateHa(run ?? null);
    const steps = run && g ? await new GateHaSwitch(gate.applier).down(run, g) : (await gate.applier.stopDns(), ['DHCP and DNS stopped']);
    return steps.map((text) => ({ at: new Date().toISOString(), text: `FBRX Gate: ${text}` }));
  };
  gateRole.status = () => {
    const gate = ctx.gate;
    if (!gate) return null;
    const c = gate.engine.running() ?? gate.engine.candidate();
    const own = ha.gateOwn();
    const paired = !!ha.pairNet();
    const g = gateHa(c);
    return {
      networks: c.networks.map((n) => ({ name: n.name, gateway: n.address, own: own[n.name] ?? null })),
      problem: paired ? haProblem(c, { own, vrid: 1, heartbeatPort: config.ha.heartbeatPort, link: null, partner: [], sync: null }) : null,
      sync: g?.sync ? `${g.sync.iface} (${g.sync.own} → ${g.sync.partner})` : null,
    };
  };
  // On the standby, a commit that came with the copy is applied (links down, DHCP stopped), ready to take over.
  gateRole.prepare = () => {
    if (!ctx.gate || ha.serving()) return;
    if (prepareTimer) clearTimeout(prepareTimer);
    prepareTimer = setTimeout(() => void ctx.gate?.engine.applyRunning().catch((e) => app.log.warn(`FBRX Gate (standby): ${(e as Error).message}`)), 500);
    prepareTimer.unref?.();
  };

  // One account per person: whatever makes or changes an account here (the setup, the console, the command line) is
  // one of the directory's people too, and the console accounts of an older version move in now.
  ctx.auth.hooks = {
    changed: () => ctx.directory.syncPeople(),
    removed: (username) => {
      ctx.directory.retire(username);
      // Their chats on the Fabrix page go with them.
      void ctx.fabrixWeb.sweep();
    },
  };
  await ctx.directory.syncPeople();

  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
        fontSrc: ["'self'", 'https://fonts.gstatic.com', 'data:'],
        imgSrc: ["'self'", 'data:', 'blob:'],
        connectSrc: ["'self'", 'ws:', 'wss:'],
        frameAncestors: ["'none'"],
      },
    },
    crossOriginEmbedderPolicy: false,
  });
  await app.register(rateLimit, { max: 1200, timeWindow: '1 minute' });
  await app.register(websocket, { options: { maxPayload: 16 * 1024 * 1024 } });
  app.addContentTypeParser(['application/octet-stream', 'application/x-iso9660-image'], (_req, payload, done) => done(null, payload));

  app.decorateRequest('user', null);
  app.decorateRequest('token', null);
  app.addHook('onRequest', async (req) => {
    req.token = bearer(req);
    req.user = ctx.auth.session(req.token);
    // fbrx-gate (and other commands run as root on the server itself) with the root-only CLI token.
    const local = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '');
    if (!req.user && local && req.token && req.token.length === ctx.cliToken.length && timingSafeEqual(Buffer.from(req.token), Buffer.from(ctx.cliToken))) {
      req.user = { id: 'cli', username: 'root', name: 'Command line (root)', role: 'admin', createdAt: new Date(0).toISOString(), lastLoginAt: null };
    }
    // The standby of a pair keeps a copy of the active one: changes are made there (the pair's own calls aside).
    if (req.method !== 'GET' && req.method !== 'HEAD' && !ctx.ha.serving() && !/^\/v1\/(ha|auth|setup)(\/|\?|$)/.test(req.url)) {
      throw conflict(`${hostname()} is not the active server of its high-availability pair: make changes on ${ctx.ha.partnerName()} (${ctx.ha.partnerUrl()})`);
    }
  });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof ZodError) return reply.status(400).send({ error: { code: 'INVALID_ARGUMENT', message: err.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; ') } });
    if (err instanceof VirtualError) {
      if (err.status >= 500) req.log.warn({ err }, err.message);
      return reply.status(err.status).send({ error: { code: String(err.status), message: err.message } });
    }
    const status = (err as { statusCode?: number }).statusCode ?? 500;
    if (status >= 500) req.log.error({ err }, 'Unhandled error');
    return reply.status(status).send({ error: { code: status === 429 ? 'RATE_LIMITED' : 'ERROR', message: status >= 500 ? 'Internal server error' : (err as Error).message } });
  });

  app.get('/healthz', { logLevel: 'warn' }, async () => ({ ok: true, version, driver: hv.kind }));
  alerts.start();
  // What high availability copies to the standby, role by role: the pair's settings and accounts, and each role's
  // data. What belongs to one server (its management controller, its interrupt placements, its own alerts and audit
  // log, the pair's own settings) stays with it.
  const setting = (...values: string[]) => ({ name: 'settings', only: { column: 'key', values } });
  commandSource = commandHa?.source() ?? null;
  const sources: CopySource[] = [
    { name: 'server', label: 'Accounts and alert settings', db, tables: [{ name: 'users' }, { name: 'app_tokens' }, setting('alerts.settings', 'fabrixweb.state', 'hermes.policy', 'agents.list')] },
    ...(gateStore ? [{ name: 'gate', label: 'FBRX Gate', db: gateStore.db, tables: [{ name: 'gate_candidate' }, { name: 'gate_commits' }, { name: 'gate_meta' }] }] : []),
    ...(domeStore ? [{ name: 'minidome', label: 'MiniDome', db: domeStore.db, tables: [{ name: 'dome_findings' }, { name: 'dome_devices' }, { name: 'dome_meta' }] }] : []),
    ...(ctx.time ? [{ name: 'time', label: 'FBRX Time’s catalog', db, tables: [{ name: 'time_jobs' }, { name: 'time_images' }, setting('time.settings')] }] : []),
    { name: 'directory', label: 'Directory', db, tables: [setting('directory.state')] },
    ...(ctx.files ? [{ name: 'files', label: 'File server settings', db, tables: [setting('files.state')] }] : []),
    ...(commandSource ? [commandSource] : []),
  ];
  const copy = new HaCopy(sources, (level, msg) => app.log[level](msg), (name) => {
    if (name === 'gate') gateRole.prepare();
    // The Fabrix page is on (or off) on the standby too, so it answers after a takeover.
    if (name === 'server') void ctx.fabrixWeb.apply();
  });
  if (commandHa) {
    commandHa.onStandby = (ran) => {
      copy.refresh('command');
      if (ran) copy.forget('command');
    };
  }
  ha.useCopy(copy);
  await ha.start();
  availability.start();
  // The month's report goes to FBRX Command every hour (and the month before on the first of a month), when the
  // alerts go there: from the server that serves, with both servers' halves.
  let pushFailed = false;
  const pushAvailability = async () => {
    const to = alerts.commandInbound();
    if (!to || !ha.serving()) return;
    const now = new Date();
    const months = [monthOf(now), ...(now.getUTCDate() === 1 ? [monthOf(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)))] : [])];
    try {
      for (const m of months) {
        const body = JSON.stringify(await monthReport({ part: availabilityHalf, ha }, m, now.getTime()));
        const r = await fetch(`${to.url}/availability`, { method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': 'FBRX-Server', [FBRX_SIGNATURE_HEADER]: signFbrxAlert(body, to.secret) }, body, signal: AbortSignal.timeout(20_000) });
        if (!r.ok) throw new Error(`FBRX Command answered HTTP ${r.status}`);
      }
      pushFailed = false;
    } catch (e) {
      if (!pushFailed) app.log.warn(`Availability: the report did not reach FBRX Command: ${(e as Error).message}`);
      pushFailed = true;
    }
  };
  ctx.availability.push = pushAvailability;
  const pushTimer = setInterval(() => void pushAvailability(), 3600_000);
  pushTimer.unref?.();
  const pushFirst = setTimeout(() => void pushAvailability(), 120_000);
  pushFirst.unref?.();
  await authRoutes(app, ctx);
  await vmRoutes(app, ctx);
  await storageRoutes(app, ctx);
  await hardwareRoutes(app, ctx);
  await bmcRoutes(app, ctx);
  await coreRoutes(app, ctx);
  await gateRoutes(app, ctx);
  await domeRoutes(app, ctx);
  await timeRoutes(app, ctx);
  await filesRoutes(app, ctx);
  await directoryRoutes(app, ctx);
  await roleRoutes(app, ctx);
  await hostBridgeRoutes(app, ctx);
  await commandRoutes(app, ctx);
  await terminalRoutes(app, ctx);
  await troubleshootRoutes(app, ctx);
  await alertRoutes(app, ctx);
  await haRoutes(app, ctx);
  await fabrixWebRoutes(app, ctx);
  await hermesRoutes(app, ctx);
  await agentRoutes(app, ctx);
  await aiNodeRoutes(app, ctx);
  await nodeRoutes(app, ctx);

  if (config.consoleDir && existsSync(join(config.consoleDir, 'index.html'))) {
    await app.register(fastifyStatic, { root: config.consoleDir, index: 'index.html' });
    app.setNotFoundHandler((req, reply) => {
      if (req.method === 'GET' && !req.url.startsWith('/v1/') && !req.url.includes('.')) return reply.sendFile('index.html');
      return reply.status(404).send({ error: { code: 'NOT_FOUND', message: 'Not found' } });
    });
  } else {
    app.get('/', async () => ({ product: 'FBRX Virtual', version, console: 'not bundled (build apps/virtual-console or set FBRX_V_CONSOLE_DIR)' }));
  }

  if (ctx.auth.userCount() === 0 && config.bootstrapAdmin) {
    const b = config.bootstrapAdmin;
    // Every account is one of the directory's people: a name that does not fit is fitted (Admin → admin2).
    const username = directoryUserProblem(b.username.toLowerCase()) ? fitName(b.username, () => false) : b.username.toLowerCase();
    await ctx.auth.createUser({ username, name: b.name, password: b.password, role: 'admin' });
    ctx.audit.record('system', 'setup.bootstrap', username);
    app.log.info(`Created administrator ${username} from the environment${username !== b.username ? ` (${b.username} does not fit the directory)` : ''}`);
  } else if (ctx.auth.userCount() === 0) {
    config.setupToken ??= randomBytes(9).toString('base64url');
    app.log.warn(`First-time setup: open the FBRX Virtual console and enter setup code ${config.setupToken}`);
  }

  const timer = setInterval(() => {
    ctx.auth.sweep();
    ctx.audit.prune();
  }, 10 * 60_000);
  timer.unref();
  // Idle AI Nodes stop after their preset's time; nodes whose agent went are removed.
  const nodeTimer = setInterval(() => void ctx.aiNodes.tick().catch((e) => app.log.warn(`AI Nodes: ${(e as Error).message}`)), 60_000);
  nodeTimer.unref();
  void ctx.aiNodes.reconcile().catch((e) => app.log.warn(`AI Nodes: ${(e as Error).message}`));
  void ctx.aiNodes.prepare().catch((e) => app.log.warn(`AI Nodes: their network's services did not start (${(e as Error).message})`));
  // The core passes node agents' chats here, to have their nodes answer.
  const nodeRelay = config.driver !== 'none' && config.nodes.relaySocket ? new NodeRelayServer({ path: config.nodes.relaySocket, group: config.nodes.relayGroup, ask: (r, send, signal) => ctx.aiNodes.ask(r, send, signal), log: (msg) => app.log.warn(msg) }) : null;
  await nodeRelay?.listen().catch((e) => app.log.warn(`The chat relay to AI Nodes did not start: ${(e as Error).message}`));
  // Fabrix on your network listens on its own port, when it is on.
  await ctx.fabrixWeb.start();
  // The core learns which computers' people may have Hermes Agent (and again after each change).
  ctx.agents.start();
  // On a node (the FBRX Server Node): its agent's app, from its server, at once and then every 6 hours.
  const self = config.nodes.self;
  if (self?.providers) {
    ctx.nodeApp = new NodeAppInstaller({ agent: self.agent, serverToken: self.serverToken, providers: self.providers, dir: config.nodes.apps.dir, binDir: config.nodes.apps.binDir, nodeBin: dirname(process.execPath), log: (msg) => app.log.info(msg) });
    ctx.nodeApp.start();
  }

  return {
    app,
    ctx,
    async close() {
      clearInterval(timer);
      clearInterval(nodeTimer);
      await nodeSetup?.close();
      await nodeGateway?.close();
      await nodeRelay?.close();
      ctx.nodeApp?.stop();
      await ctx.fabrixWeb.close();
      clearInterval(pushTimer);
      clearTimeout(pushFirst);
      availability.stop();
      ctx.ha.stop();
      vmCopy?.stop();
      vmRole?.stop();
      aiCopy?.stop();
      ctx.agents.stop();
      ctx.alerts.stop();
      ctx.time?.stop();
      ctx.files?.stop();
      ctx.dome?.stop();
      domeStore?.close();
      ctx.gate?.engine.stop();
      gateStore?.close();
      ctx.isos.stop();
      await app.close();
      db.close();
    },
  };
}

/**
 * The configuration a new gate starts from: its ports, this console's port, the installer's management network, and
 * your network's addresses clear of the ones the internet port has now (a gate behind a home router that hands out
 * 192.168.1.x must not use 192.168.1.x itself).
 */
export function gateStarter(config: VirtualConfig, nics: NodeJS.Dict<Array<{ family: string | number; cidr: string | null }>> = networkInterfaces()): GateConfig {
  const name = hostname().split('.')[0].toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/^-+|-+$/g, '') || 'fbrx-gate';
  const wanNow = (nics[config.gate.wan] ?? []).filter((a) => (a.family === 'IPv4' || a.family === 4) && a.cidr).map((a) => a.cidr!);
  // On a server that also runs virtual machines, they can join the LAN from the start (its virtual switch, br-lan).
  const c = starterConfig({
    hostname: name,
    wan: config.gate.wan,
    lan: config.gate.lan,
    lanAddress: config.gate.lanAddress ?? undefined,
    avoid: [...wanNow, ...(config.gate.manageFromWan ? [config.gate.manageFromWan] : [])],
    wanStatic: config.gate.wanStatic,
    vmSwitch: config.roles.includes('virtual'),
  });
  c.management.consolePort = config.port;
  // FBRX Command on this server: the computers on your network reach it (and join it) through the gate.
  if (config.roles.includes('command')) c.firewall.rules.push(commandRule(Number(readEnv(config.command.envFile).FBRX_CP_PORT ?? DEFAULT_CONTROL_PLANE_PORT)));
  if (config.gate.manageFromWan) {
    c.firewall.rules.push({ id: 'manage-from-wan', name: `Manage the gate from ${config.gate.manageFromWan}`, enabled: true, from: 'wan', to: 'gate', proto: 'tcp', ports: `22,${config.port}`, source: config.gate.manageFromWan, action: 'accept', log: false });
  }
  return c;
}
