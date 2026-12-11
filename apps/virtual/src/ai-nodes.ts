import { randomBytes, timingSafeEqual } from 'node:crypto';
import { join } from 'node:path';
import { AI_NODE_NETWORK, NODE_PRESET_RULES, type AiNodeDetail, type AiNodeUpdate, NODE_PRESET_WORDS, SERVER_NODE_SYSTEM_GB, appProviderFits, isCliAgent, nodeFit, type AiNodeState, type AiNodeView, type AiNodesView, type NodeRelayLine, type NodeRelayRequest, type NodeAiApp, type ProviderConfig, type ServerAgent, type ServerResources, type VmSummary } from '@fbrx/shared';
import { createSelfSignedCertificate, type Db } from '@fbrx/shared/node';
import { IMAGES_POOL, type Hypervisor } from './drivers/types';
import type { ServerAgents } from './agents';
import type { ServerNodeImage } from './server-node-image';
import { nodeSerial, type NodeSetup } from './ai-node-setup';
import { badRequest, conflict, errorMessage, forbidden, notFound, VirtualError } from './errors';
import { nodeAddress, nodeJson, nodeRequest, type NodeAddress } from './node-link';
import { nodeProblem, nodeProblemAlert, nodeProblemWords } from './node-problems';
import type { GatewayNode } from './node-gateway';
import type { NodeApps } from './node-apps';
import type { TimeNodes, TimeNodeSource } from './time/service';

/**
 * The AI Nodes (2.8.0): each agent set to run in a node of its own gets a small virtual machine on this server, running
 * the FBRX Server Node. It is made the first time it starts: its system disk a layer over the FBRX Server Node image,
 * the agent's data on a disk of its own, on the nodes' own isolated network. Its preset decides who starts it (Locked:
 * an administrator, from the console; Supervised: anything that needs it, with an alert; Trusted: the same, in the
 * day's summary), and when an idle node stops. A node bigger than the server could give is refused, and one that does
 * not fit now waits for room. Rebuild makes its system again from the image and keeps the agent's data; removing the
 * agent, or taking it off its node, removes the node with both disks.
 */

const KEY = 'ai-nodes.state';

/** What is kept for each node: its setup's secret, the tokens it is called with and calls with, when it was used. */
interface Kept {
  secret: string;
  token: string;
  serverToken: string;
  /** Its console's certificate and key, made here: the only certificate this server trusts for it. */
  tlsCert: string;
  tlsKey: string;
  startedAt: string | null;
  lastUsedAt: string | null;
  /** The FBRX Server Node image it was made from (null: not made, or made from an image set by hand), and its file. */
  image?: string | null;
  imagePath?: string | null;
  /** The version it had before it was made again, until the new one has answered. */
  from?: string | null;
  /** An administrator holds it at its version. */
  hold?: boolean;
  /** A version it went back from: not taken again until a newer one comes. */
  skip?: string | null;
  /** The version it is held to after going back (until a newer one than the one it went back from comes). */
  pin?: string | null;
  last?: AiNodeUpdate['last'];
}

/** How long a node made from a newer image has to answer before it goes back by itself (5 minutes). */
const VERIFY_MS = 5 * 60_000;
/** How often the newest FBRX Server Node image is looked for, while any agent has a node (6 hours). */
const IMAGE_CHECK_MS = 6 * 3600_000;

export const aiNodeVmName = (agentId: string) => `ai-node-${agentId}`;

export interface AiNodesOptions {
  db: Db;
  hv: Hypervisor;
  agents: ServerAgents;
  image: ServerNodeImage;
  resources: () => Promise<ServerResources>;
  /** Where the hypervisor keeps disks (a node's data disk, when it has no machine and no volume yet). */
  imagesDir?: string;
  /** Once the nodes' network is there: its setup server, the gateway to their providers, and its firewall. */
  onNetwork?: () => Promise<void>;
  /** The server's AI providers (the core's settings), for the key an app in a node signs in with. */
  providers?: () => Promise<ProviderConfig[]>;
  /** The apps agents run in their nodes, fetched and kept by this server for them. */
  apps?: NodeApps;
  /** Where a node's serial number says its setup is (the gateway; another address in tests). */
  setupBase?: string;
  alert?: (a: { rule: string; subject: string; severity: 'info' | 'warning'; title: string; detail: string }) => void;
  audit?: (action: string, target: string, details: Record<string, unknown>) => void;
  now?: () => number;
  /** Where a node's console answers (its address on the nodes' network; another in tests). */
  reach?: (agentId: string, ip: string) => NodeAddress;
  /** How long a node that has just started may take before its FBRX answers (3 minutes). */
  readyWaitMs?: number;
  /** How long a node made from a newer image has to answer before it goes back by itself (5 minutes). */
  verifyMs?: number;
}

export class AiNodes {
  /** What a node is doing that its virtual machine does not say yet (getting the image, starting, stopping). */
  private doing = new Map<string, AiNodeState>();
  /** What went wrong the last time, by agent. */
  private problems = new Map<string, string>();
  /** Chats in a row whose node's AI provider failed, by agent; and when each problem was last alerted. */
  private failures = new Map<string, number>();
  private alerted = new Map<string, number>();
  /** The start under way for each node (one at a time). */
  private starting = new Map<string, Promise<void>>();
  /** When the newest image was last looked for. */
  private imageChecked = 0;
  /** Chats being answered now, by agent (an update waits for none). */
  private busy = new Map<string, number>();
  /** Each node's address, as last looked up (for the gateway). */
  private addresses = new Map<string, { ip: string | null; at: number }>();
  private providerList: { list: ProviderConfig[]; at: number } | null = null;

  constructor(private readonly o: AiNodesOptions) {}

  private now(): number {
    return this.o.now?.() ?? Date.now();
  }

  private kept(): Record<string, Kept> {
    const r = this.o.db.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', KEY);
    try {
      return r ? (JSON.parse(r.value) as Record<string, Kept>) : {};
    } catch {
      return {};
    }
  }

  private keep(all: Record<string, Kept>) {
    this.o.db.run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', KEY, JSON.stringify(all));
  }

  private update(agentId: string, patch: Partial<Kept>) {
    const all = this.kept();
    const k = all[agentId] ?? this.fresh(agentId);
    all[agentId] = { ...k, ...patch };
    this.keep(all);
    return all[agentId]!;
  }

  /** A new node's secrets: its setup's address, its two tokens, and its console's certificate. */
  private fresh(agentId: string): Kept {
    const tls = createSelfSignedCertificate({ commonName: aiNodeVmName(agentId), organization: 'FBRX Server Node' });
    return { secret: randomBytes(24).toString('base64url'), token: `fbrx_node_${randomBytes(32).toString('base64url')}`, serverToken: `fbrx_nodesrv_${randomBytes(32).toString('base64url')}`, tlsCert: tls.certPem, tlsKey: tls.keyPem, startedAt: null, lastUsedAt: null };
  }

  /** The agents set to run in a node of their own. */
  private nodeAgents(): Array<ServerAgent & { node: NonNullable<ServerAgent['node']> }> {
    return this.o.agents.list().filter((a): a is ServerAgent & { node: NonNullable<ServerAgent['node']> } => !!a.node);
  }

  private async nodeVms(): Promise<VmSummary[]> {
    return (await this.o.hv.listVms()).filter((v) => !!v.aiNode);
  }

  /** A node's first-start setup, for the setup server: only for an agent that has a node now. */
  setup(agentId: string): NodeSetup | null {
    const a = this.nodeAgents().find((x) => x.id === agentId);
    const k = this.kept()[agentId];
    return a && k ? { agentId, secret: k.secret, token: k.token, serverToken: k.serverToken, preset: a.node.preset, tls: { cert: k.tlsCert, key: k.tlsKey } } : null;
  }

  /** Which node is calling, from the token it calls this server with (null: none of them). */
  nodeFor(serverToken: string): string | null {
    const given = Buffer.from(serverToken);
    for (const a of this.nodeAgents()) {
      const k = this.kept()[a.id];
      if (k && k.serverToken.length === serverToken.length && timingSafeEqual(Buffer.from(k.serverToken), given)) return a.id;
    }
    return null;
  }

  /** The server's AI providers: for the gateway, looked up at most once a minute; for the console, each time. */
  private async providers(fresh = false): Promise<ProviderConfig[]> {
    if (!fresh && this.providerList && this.now() - this.providerList.at < 60_000) return this.providerList.list;
    const list = await (this.o.providers?.() ?? Promise.resolve([])).catch(() => this.providerList?.list ?? []);
    this.providerList = { list, at: this.now() };
    return list;
  }

  /**
   * The AI provider whose key an app in a node signs in with: the one chosen for its agent, if it is on and fits the
   * app; else the first that does. Null for an agent that is not an app, or when none fits.
   */
  private async providerFor(a: ServerAgent): Promise<ProviderConfig | null> {
    const r = a.runs;
    if (!isCliAgent(r.kind)) return null;
    const app = r.kind;
    const fits = (await this.providers()).filter((p) => p.enabled && appProviderFits(app, p));
    const chosen = 'providerId' in r && r.providerId ? fits.find((p) => p.id === r.providerId) : undefined;
    return chosen ?? fits[0] ?? null;
  }

  /**
   * Who is calling the nodes' gateway: the node whose token this is, from that node's own address, with what its preset
   * lets it reach now (null: no node of this server).
   */
  async gatewayWho(ip: string, agentId: string, token: string): Promise<GatewayNode | null> {
    const a = this.nodeAgents().find((x) => x.id === agentId);
    const k = this.kept()[agentId];
    if (!a || !k || k.serverToken.length !== token.length || !timingSafeEqual(Buffer.from(k.serverToken), Buffer.from(token))) return null;
    const from = ip.replace(/^::ffff:/i, '');
    let known = this.addresses.get(agentId);
    // Looked up again when it differs (a node gets its address a while after it starts), at most every 5 seconds, and
    // every 30 seconds anyway.
    const age = known ? this.now() - known.at : Infinity;
    if ((known?.ip !== from && age > 5_000) || age > 30_000) {
      const vm = (await this.nodeVms()).find((v) => v.aiNode === agentId);
      known = { ip: vm && vm.state === 'running' ? vm.ip : null, at: this.now() };
      this.addresses.set(agentId, known);
    }
    if (!known?.ip || known.ip !== from) return null;
    const app = isCliAgent(a.runs.kind) ? a.runs.kind : null;
    return { agentId, internet: NODE_PRESET_RULES[a.node.preset].internet, providerId: app ? ((await this.providerFor(a))?.id ?? null) : null, app };
  }

  /**
   * How this server reaches a running node's console: its address, the certificate it trusts, its token (null: not
   * running).
   */
  async link(agentId: string): Promise<{ to: NodeAddress; cert: string; token: string } | null> {
    const vm = (await this.nodeVms()).find((v) => v.aiNode === agentId);
    const k = this.kept()[agentId];
    if (!vm || vm.state !== 'running' || !vm.ip || !k) return null;
    return { to: (this.o.reach ?? ((_id, ip) => nodeAddress(ip)))(agentId, vm.ip), cert: k.tlsCert, token: k.token };
  }

  /** One node's page: as this server sees it, with what the node itself says when it runs and answers. */
  async detail(agentId: string): Promise<Omit<AiNodeDetail, 'terminal' | 'backups'>> {
    const v = await this.view();
    const node = v.nodes.find((n) => n.agentId === agentId);
    if (!node) throw notFound(`No agent ${agentId} runs in an AI Node`);
    const link = node.state === 'running' ? await this.link(agentId) : null;
    const health = link ? await nodeJson<{ version?: string; app?: NonNullable<AiNodeDetail['live']>['app']; doing?: string | null }>({ ...link, path: '/v1/node/health', timeoutMs: 4_000 }) : null;
    const live = health ? { version: typeof health.version === 'string' ? health.version : null, app: health.app ?? null, doing: typeof health.doing === 'string' ? health.doing : null } : null;
    return { node, live, app: isCliAgent(node.runs) ? (v.apps.find((a) => a.app === node.runs) ?? null) : null };
  }

  /**
   * The nodes as FBRX Time backs them up (2.8.0): each agent's data disk, wherever its machine is (or none), with the
   * agent's settings to keep beside it; and a node stopped for a restore, started again if it ran.
   */
  timeNodes(): TimeNodes {
    return {
      list: async () => {
        const [vms, volumes] = await Promise.all([this.nodeVms(), this.o.hv.volumes(IMAGES_POOL).catch(() => [])]);
        const out: TimeNodeSource[] = [];
        for (const a of this.nodeAgents()) {
          const summary = vms.find((v) => v.aiNode === a.id);
          const vm = summary ? await this.o.hv.getVm(summary.id).catch(() => null) : null;
          const file = `${aiNodeVmName(a.id)}-data.qcow2`;
          const inVm = vm?.disks.find((d) => d.device === 'disk' && d.path?.endsWith(`/${file}`));
          const vol = volumes.find((v) => v.name === file);
          const dataDisk = inVm?.path ?? vol?.path ?? join(this.o.imagesDir ?? '/var/lib/libvirt/images', file);
          out.push({ agentId: a.id, name: a.name, settings: a, vm, dataDisk, dataTarget: inVm?.target ?? 'vdb', hasData: !!inVm || !!vol });
        }
        return out;
      },
      whileStopped: async (agentId, fn) => {
        const vm = (await this.nodeVms()).find((v) => v.aiNode === agentId);
        const ran = !!vm && vm.state !== 'stopped';
        this.doing.set(agentId, 'stopping');
        try {
          await this.stopNow(agentId);
          return await fn();
        } finally {
          this.doing.delete(agentId);
          if (ran) await this.start(agentId, { username: 'fbrx', admin: true, from: 'console' }).catch(() => undefined);
        }
      },
    };
  }

  /** The token this server calls a node's FBRX core with (the chats it relays, from the next part of 2.8.0). */
  token(agentId: string): string | null {
    return this.kept()[agentId]?.token ?? null;
  }

  async view(): Promise<AiNodesView> {
    const [vms, nets] = await Promise.all([this.nodeVms(), this.o.hv.networks()]);
    const kept = this.kept();
    const agents = this.nodeAgents();
    if (agents.some((a) => isCliAgent(a.runs.kind))) await this.providers(true);
    const providers = new Map(await Promise.all(agents.map(async (a) => [a.id, await this.providerFor(a)] as const)));
    const nodes: AiNodeView[] = agents.map((a) => {
      const p = providers.get(a.id);
      const vm = vms.find((v) => v.aiNode === a.id);
      const live = vm ? (vm.state === 'running' || vm.state === 'paused' ? 'running' : vm.state === 'shutting-down' ? 'stopping' : vm.state === 'crashed' ? 'failed' : 'stopped') : 'not-made';
      const state = this.doing.get(a.id) ?? (this.problems.has(a.id) && live !== 'running' ? 'failed' : live);
      return {
        agentId: a.id,
        agentName: a.name,
        vmId: vm?.id ?? null,
        vmName: vm?.name ?? aiNodeVmName(a.id),
        state,
        preset: a.node.preset,
        size: { cores: a.node.cores, memoryGb: a.node.memoryGb, diskGb: a.node.diskGb },
        ip: vm?.ip ?? null,
        startedAt: kept[a.id]?.startedAt ?? null,
        lastUsedAt: kept[a.id]?.lastUsedAt ?? null,
        message: this.problems.get(a.id) ?? null,
        adminStarts: NODE_PRESET_RULES[a.node.preset].start === 'approve',
        runs: a.runs.kind,
        update: this.updateView(a, kept[a.id], vm ?? null),
        provider: p ? { id: p.id, name: p.name } : null,
      };
    });
    const apps = this.o.apps ? [...this.appsInUse()].map((app) => this.o.apps!.status(app)) : [];
    return { nodes, image: this.o.image.status(), apps, network: { name: AI_NODE_NETWORK.name, ready: nets.some((n) => n.name === AI_NODE_NETWORK.name) } };
  }

  /** The apps agents run in their nodes now. */
  private appsInUse(): Set<NodeAiApp> {
    const apps = new Set<NodeAiApp>();
    for (const a of this.nodeAgents()) if (isCliAgent(a.runs.kind)) apps.add(a.runs.kind);
    return apps;
  }

  /**
   * Starts an agent's node (making it first, from the image, the first time). Who may start it is its preset's: a
   * Locked node only by an administrator in the console. Resolves once it is under way; `done` once it runs or failed.
   */
  async start(agentId: string, by: { username: string; admin: boolean; from: 'console' | 'chat' }): Promise<{ done: Promise<void> }> {
    const agent = this.nodeAgents().find((a) => a.id === agentId);
    if (!agent) throw notFound(`No agent ${agentId} runs in an AI Node`);
    const rules = NODE_PRESET_RULES[agent.node.preset];
    if (rules.start === 'approve' && !(by.from === 'console' && by.admin)) throw forbidden(`${agent.name} is ${NODE_PRESET_WORDS[agent.node.preset].title}: an administrator starts its AI Node, from the console`);
    const going = this.starting.get(agentId);
    if (going) return { done: going };
    const vm = (await this.nodeVms()).find((v) => v.aiNode === agentId);
    if (vm && (vm.state === 'running' || vm.state === 'paused')) {
      this.update(agentId, { lastUsedAt: new Date(this.now()).toISOString() });
      return { done: Promise.resolve() };
    }
    const fit = nodeFit(agent.node, await this.o.resources());
    if (fit.never) throw badRequest(fit.never);
    if (fit.now) throw conflict(`${agent.name}'s AI Node does not fit now: ${fit.now}`);
    this.problems.delete(agentId);
    this.doing.set(agentId, 'starting');
    const done = this.bringUp(agent, vm ?? null, by)
      .catch((e) => {
        this.problems.set(agentId, errorMessage(e));
        this.o.audit?.('ai-node.failed', agentId, { error: errorMessage(e).slice(0, 300) });
      })
      .finally(() => {
        this.doing.delete(agentId);
        this.starting.delete(agentId);
      });
    this.starting.set(agentId, done);
    return { done };
  }

  private async bringUp(agent: ServerAgent & { node: NonNullable<ServerAgent['node']> }, vm: VmSummary | null, by: { username: string; from: 'console' | 'chat' }) {
    await this.network();
    const now = new Date(this.now()).toISOString();
    let verify: { from: string; to: string } | null = null;
    if (!vm) {
      this.doing.set(agent.id, 'getting-image');
      const before = this.update(agent.id, {});
      // The newest image; or, after going back, the version it went back to (else the one before the newest).
      const latest = this.o.image.version();
      const prev = this.o.image.previous();
      const pinned = before.pin && before.skip === latest ? this.o.image.pathFor(before.pin) : null;
      const back = pinned ? { path: pinned, version: before.pin! } : before.skip && before.skip === latest && prev ? prev : null;
      const image = back ? back.path : await this.o.image.ensure();
      const version = back ? back.version : this.o.image.version();
      this.doing.set(agent.id, 'starting');
      const k = this.update(agent.id, { image: version, imagePath: image, from: null });
      // Made from a newer image than it had (not back to an older one): it has to answer, or it goes back.
      if (before.from && version && before.from !== version && !back) verify = { from: before.from, to: version };
      await this.o.hv.createVm(
        {
          name: aiNodeVmName(agent.id),
          os: 'linux',
          cpus: agent.node.cores,
          memoryMb: agent.node.memoryGb * 1024,
          diskGb: SERVER_NODE_SYSTEM_GB,
          dataDiskGb: agent.node.diskGb,
          network: { kind: 'network', source: AI_NODE_NETWORK.name },
          firmware: 'bios',
          description: `AI Node for ${agent.name} (FBRX)`,
          baseImage: image,
          smbiosSerial: nodeSerial({ agentId: agent.id, secret: k.secret }, this.o.setupBase),
          aiNode: agent.id,
          startNow: true,
        },
        null,
      );
    } else {
      await this.o.hv.power(vm.id, 'start');
    }
    this.update(agent.id, { startedAt: now, lastUsedAt: now });
    if (verify) void this.verify(agent, verify);
    const rules = NODE_PRESET_RULES[agent.node.preset];
    const who = by.from === 'chat' ? 'A chat started it' : `${by.username} started it`;
    this.o.audit?.('ai-node.start', agent.id, { by: by.username, from: by.from, preset: agent.node.preset, made: !vm });
    if (rules.start === 'alert') this.o.alert?.({ rule: 'ai_node_started', subject: agent.id, severity: 'info', title: `${agent.name}'s AI Node started`, detail: `${who}. ${NODE_PRESET_WORDS[agent.node.preset].title}: an alert on each start.` });
  }

  /**
   * The nodes' isolated network, made the first time: no DNS, and its nodes kept from one another. Then what this
   * server gives them on its gateway (their setup, their providers, the web proxy), and only that.
   */
  private async network() {
    if (!(await this.o.hv.networks()).some((n) => n.name === AI_NODE_NETWORK.name)) await this.o.hv.createNetwork({ name: AI_NODE_NETWORK.name, kind: 'isolated', subnet: AI_NODE_NETWORK.subnet, bridge: AI_NODE_NETWORK.bridge, dns: false, portsApart: true });
    await this.o.onNetwork?.();
  }

  /** As FBRX Virtual starts: when the nodes' network is there already, what it gives them is put back at once. */
  async prepare(): Promise<void> {
    if ((await this.o.hv.networks()).some((n) => n.name === AI_NODE_NETWORK.name)) await this.o.onNetwork?.();
  }

  /** Stops an agent's node (shut down from inside, as a person would). */
  async stop(agentId: string, by: { username: string }, why = 'stopped'): Promise<void> {
    const vm = (await this.nodeVms()).find((v) => v.aiNode === agentId);
    if (!vm || !(vm.state === 'running' || vm.state === 'paused')) return;
    this.doing.set(agentId, 'stopping');
    this.addresses.delete(agentId);
    try {
      await this.o.hv.power(vm.id, 'shutdown');
      this.o.audit?.(`ai-node.${why === 'idle' ? 'idle-stop' : 'stop'}`, agentId, { by: by.username });
    } finally {
      this.doing.delete(agentId);
    }
  }

  /** Throws an agent's node's system away: the next start makes it again from the image, with the agent's data. */
  async rebuild(agentId: string, by: { username: string }): Promise<void> {
    if (!this.nodeAgents().some((a) => a.id === agentId)) throw notFound(`No agent ${agentId} runs in an AI Node`);
    // Its data and what it is told stay (its secrets, a hold, a version it went back from).
    const vm = (await this.nodeVms()).find((v) => v.aiNode === agentId);
    if (vm && (vm.state === 'running' || vm.state === 'paused')) await this.o.hv.power(vm.id, 'stop').catch(() => undefined);
    await this.remake(agentId);
    this.problems.delete(agentId);
    this.o.audit?.('ai-node.rebuild', agentId, { by: by.username });
  }

  /** Takes a node's machine away: its system only (Rebuild), or with the agent's data too. */
  private async drop(agentId: string, keepData = false) {
    this.addresses.delete(agentId);
    const vm = (await this.nodeVms()).find((v) => v.aiNode === agentId);
    if (vm) {
      if (vm.state === 'running' || vm.state === 'paused') await this.o.hv.power(vm.id, 'stop').catch(() => undefined);
      await this.o.hv.deleteVm(vm.id, keepData ? 'system' : true);
    }
    // A data disk kept by a Rebuild, for a node that was not started again.
    if (!keepData) await this.o.hv.deleteVolume(IMAGES_POOL, `${aiNodeVmName(agentId)}-data.qcow2`).catch(() => undefined);
    const all = this.kept();
    delete all[agentId];
    this.keep(all);
  }

  /**
   * After the agents change: a node whose agent is gone, or no longer in a node, goes with its disk; a stopped node
   * takes a new size at once (a running one at its next start, after Stop).
   */
  async reconcile(): Promise<void> {
    // An app given to an agent for the first time is fetched now, ahead of its node's first start.
    this.o.apps?.want(this.appsInUse());
    const agents = new Map(this.nodeAgents().map((a) => [a.id, a]));
    for (const vm of await this.nodeVms()) {
      const a = agents.get(vm.aiNode!);
      if (!a) {
        await this.drop(vm.aiNode!);
        continue;
      }
      // Its disks together: the system's fixed size and the agent's data, which only grows.
      const grow = vm.diskGb < SERVER_NODE_SYSTEM_GB + a.node.diskGb - 0.05;
      const resized = vm.cpus !== a.node.cores || vm.memoryMb !== a.node.memoryGb * 1024 || grow;
      if (resized && vm.state === 'stopped') await this.o.hv.updateVm(vm.id, { cpus: a.node.cores, memoryMb: a.node.memoryGb * 1024, ...(grow ? { dataDiskGb: a.node.diskGb } : {}) }, undefined);
    }
    for (const id of Object.keys(this.kept())) if (!agents.has(id)) await this.drop(id);
    // Data disks a Rebuild kept, whose agent no longer has a node.
    for (const v of await this.o.hv.volumes(IMAGES_POOL).catch(() => [])) {
      const m = /^ai-node-([a-z0-9-]+)-data\.qcow2$/.exec(v.name);
      if (m && !agents.has(m[1]!) && !v.usedBy.length) await this.o.hv.deleteVolume(IMAGES_POOL, v.name).catch(() => undefined);
    }
  }

  /** A chat used the node now (its idle time starts again). */
  touch(agentId: string) {
    if (this.kept()[agentId]) this.update(agentId, { lastUsedAt: new Date(this.now()).toISOString() });
  }

  /**
   * A chat for an agent in its node, from the core (the relay, 2.8.0): the node is started if its preset lets a chat
   * start it, its FBRX is waited for, and the message goes on to it with the agent as this server runs it; what the
   * node sends back goes to `send` as it comes. Every way it can end sends a result.
   */
  async ask(req: NodeRelayRequest, send: (l: NodeRelayLine) => void, signal: AbortSignal): Promise<void> {
    let ended = false;
    const fail = (error: string) => {
      if (ended) return;
      ended = true;
      send({ result: { ok: false, text: '', sessionId: req.sessionId, model: null, error, tokens: { input: 0, output: 0 } } });
    };
    const agent = this.nodeAgents().find((a) => a.id === req.agent);
    if (!agent) return fail(`${req.agent} does not run in an AI Node`);
    let vm = (await this.nodeVms()).find((v) => v.aiNode === agent.id);
    if (!vm || vm.state !== 'running') {
      if (NODE_PRESET_RULES[agent.node.preset].start === 'approve') {
        this.o.alert?.({ rule: 'ai_node_start_request', subject: agent.id, severity: 'warning', title: `${agent.name}'s AI Node was asked for`, detail: `A chat asked for ${agent.name}, which is ${NODE_PRESET_WORDS[agent.node.preset].title}: an administrator starts its AI Node, under Virtual machines → FBRX AI Nodes.` });
        return fail(`${agent.name} is waiting for an administrator to start its AI Node`);
      }
      send({ status: `${agent.name}'s AI Node is starting` });
      try {
        await (await this.start(agent.id, { username: req.actor, admin: false, from: 'chat' })).done;
      } catch (e) {
        return fail(e instanceof VirtualError && e.status === 409 ? `${agent.name} is waiting for room on the server: ${errorMessage(e).replace(/^.*?does not fit now: /, '')}` : errorMessage(e));
      }
      const problem = this.problems.get(agent.id);
      if (problem) return fail(`${agent.name}'s AI Node did not start: ${problem}`);
    }
    const k = this.kept()[agent.id];
    if (!k) return fail(`${agent.name}'s AI Node is not made yet`);
    // Its FBRX answers a little while after the machine starts (an address from the network, then its services).
    const deadline = this.now() + (this.o.readyWaitMs ?? 180_000);
    let to: NodeAddress | null = null;
    // What the person waiting was last told: getting ready, then what the node says it is doing (installing its app).
    let told: string | null = null;
    let doing: string | null = null;
    for (;;) {
      if (signal.aborted) return fail('Stopped');
      vm = (await this.nodeVms()).find((v) => v.aiNode === agent.id);
      if (!vm || vm.state !== 'running') return fail(`${agent.name}'s AI Node stopped`);
      if (vm.ip) {
        to = (this.o.reach ?? ((_id, ip) => nodeAddress(ip)))(agent.id, vm.ip);
        const health = await nodeJson<{ ready: boolean; doing?: string | null }>({ to, cert: k.tlsCert, token: k.token, path: '/v1/node/health', signal, timeoutMs: 5_000 });
        if (health?.ready) break;
        doing = typeof health?.doing === 'string' ? health.doing.slice(0, 200) : null;
      }
      if (this.now() > deadline) return fail(doing ? `${agent.name}'s AI Node is still ${doing}: ask again in a few minutes` : `${agent.name}'s AI Node started, but its FBRX did not answer`);
      const words = `${agent.name}'s AI Node is ${doing ?? 'getting ready'}`;
      if (words !== told) {
        send({ status: words });
        told = words;
      }
      await new Promise((r) => setTimeout(r, 1_000));
    }
    this.touch(agent.id);
    this.busy.set(agent.id, (this.busy.get(agent.id) ?? 0) + 1);
    try {
      const res = await nodeRequest({ to, cert: k.tlsCert, token: k.token, method: 'POST', path: '/v1/node/chat', body: { agent: this.o.agents.spec(agent), prompt: req.prompt, sessionId: req.sessionId }, signal, timeoutMs: 30_000 });
      if (res.statusCode !== 200) {
        res.resume();
        return fail(`${agent.name}'s AI Node answered ${res.statusCode}`);
      }
      res.setEncoding('utf8');
      let buf = '';
      for await (const chunk of res) {
        buf += chunk as string;
        let nl: number;
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line || ended) continue;
          let l: NodeRelayLine;
          try {
            l = JSON.parse(line) as NodeRelayLine;
          } catch {
            continue;
          }
          if ('result' in l) {
            ended = true;
            l = this.told(agent, l);
          }
          send(l);
        }
      }
    } catch (e) {
      return fail(signal.aborted ? 'Stopped' : `${agent.name}'s AI Node could not be reached (${errorMessage(e)})`);
    } finally {
      this.touch(agent.id);
      this.busy.set(agent.id, Math.max(0, (this.busy.get(agent.id) ?? 1) - 1));
    }
    if (!ended) fail(`${agent.name}'s AI Node stopped answering partway`);
  }

  /**
   * A run that ended on a problem with the agent's AI provider (no credit left, its key refused, out of reach): plain
   * words for its people, and an alert for the administrators with the provider's own (once an hour; out of reach only
   * after three chats in a row).
   */
  private told(agent: { id: string; name: string }, l: Extract<NodeRelayLine, { result: unknown }>): NodeRelayLine {
    const r = l.result;
    if (r.ok) {
      this.failures.delete(agent.id);
      return l;
    }
    const p = nodeProblem(r.error);
    if (!p) return l;
    const n = (this.failures.get(agent.id) ?? 0) + 1;
    this.failures.set(agent.id, n);
    const key = `${agent.id}:${p}`;
    if ((p !== 'unreachable' || n >= 3) && this.now() - (this.alerted.get(key) ?? 0) > 3_600_000) {
      this.alerted.set(key, this.now());
      this.o.alert?.({ rule: `ai_node_provider_${p}`, subject: agent.id, severity: 'warning', ...nodeProblemAlert(p, agent.name, r.error ?? '') });
    }
    return { result: { ...r, error: nodeProblemWords(p, agent.name) } };
  }

  /** What its updates are doing, for the console. */
  private updateView(a: ServerAgent & { node: NonNullable<ServerAgent['node']> }, k: Kept | undefined, vm: VmSummary | null): AiNodeUpdate {
    const latest = this.o.image.version();
    const version = k?.image ?? null;
    const behind = !!version && !!latest && version !== latest && k?.skip !== latest;
    const waiting = !behind || k?.hold ? null : NODE_PRESET_RULES[a.node.preset].start === 'approve' ? 'install' : vm && vm.state !== 'stopped' ? 'stop' : null;
    return { version, latest, held: !!k?.hold, waiting, last: k?.last ?? null };
  }

  /** Throws a node's system away (it is stopped), keeping its data and its secrets: its next start makes it again. */
  private async remake(agentId: string): Promise<void> {
    const vm = (await this.nodeVms()).find((v) => v.aiNode === agentId);
    const k = this.kept()[agentId];
    if (vm) await this.o.hv.deleteVm(vm.id, 'system');
    this.update(agentId, { from: k?.image ?? null, image: null, imagePath: null });
  }

  /** Stops a node now: shut down from inside, then off if it has not stopped within a minute. */
  private async stopNow(agentId: string): Promise<void> {
    const find = async () => (await this.nodeVms()).find((v) => v.aiNode === agentId);
    let vm = await find();
    if (!vm || vm.state === 'stopped') return;
    await this.o.hv.power(vm.id, 'shutdown').catch(() => undefined);
    for (let i = 0; i < 60; i++) {
      vm = await find();
      if (!vm || vm.state === 'stopped') return;
      await new Promise((r) => setTimeout(r, 1_000));
    }
    await this.o.hv.power(vm.id, 'stop');
  }

  /**
   * A node made from a newer image has its FBRX answer within 5 minutes; else it goes back to the image before, by
   * itself, and the administrators are told.
   */
  private async verify(agent: { id: string; name: string }, v: { from: string; to: string }): Promise<void> {
    const until = this.now() + (this.o.verifyMs ?? VERIFY_MS);
    for (;;) {
      const link = await this.link(agent.id);
      if (link && (await nodeJson<{ version?: string }>({ ...link, path: '/v1/node/health', timeoutMs: 5_000 }))) {
        this.update(agent.id, { last: { at: new Date(this.now()).toISOString(), from: v.from, to: v.to, result: 'updated', message: null } });
        this.o.audit?.('ai-node.update', agent.id, { from: v.from, to: v.to });
        this.o.alert?.({ rule: 'ai_node_updated', subject: agent.id, severity: 'info', title: `${agent.name}'s AI Node is on FBRX Server Node ${v.to}`, detail: `It was made again from the newer image (it had ${v.from}), with the agent's data kept.` });
        return;
      }
      if (this.now() > until) break;
      await new Promise((r) => setTimeout(r, 2_000));
    }
    const message = `FBRX Server Node ${v.to} did not answer within ${Math.round((this.o.verifyMs ?? VERIFY_MS) / 60_000) || 1} minutes`;
    this.update(agent.id, { skip: v.to, pin: v.from, last: { at: new Date(this.now()).toISOString(), from: v.from, to: v.to, result: 'back', message } });
    this.o.audit?.('ai-node.update.back', agent.id, { from: v.to, to: v.from, why: message });
    this.o.alert?.({ rule: 'ai_node_update_back', subject: agent.id, severity: 'warning', title: `${agent.name}'s AI Node went back to its version before`, detail: `${message}: it was made again from the image before, with the agent's data kept. It takes a newer version again when one comes out.` });
    await this.stopNow(agent.id).catch(() => undefined);
    await this.remake(agent.id);
    await (await this.start(agent.id, { username: 'fbrx', admin: true, from: 'console' }).catch(() => ({ done: Promise.resolve() }))).done;
  }

  /**
   * Updates, each minute: the newest image is looked for every 6 hours while any agent has a node; a stopped node made
   * from an older one is made again (its next start takes the newest), a running one waits until it stops (an idle node
   * stops by itself). Not a held node, one that went back from the newest, or a Locked one: that waits for an
   * administrator's Install.
   */
  private async updates(): Promise<void> {
    const agents = this.nodeAgents();
    if (!agents.length) return;
    if (this.now() - this.imageChecked > IMAGE_CHECK_MS) {
      this.imageChecked = this.now();
      await this.o.image.check().catch((e) => this.o.audit?.('ai-node.image.check', 'server-node-image', { error: errorMessage(e).slice(0, 300) }));
      // An older image goes once no node's disk is a layer over it, or a node is held to it (a node whose image is not
      // known keeps them all).
      const kept = this.kept();
      const used = new Set(Object.values(kept).flatMap((k) => [k.imagePath, k.pin ? this.o.image.pathFor(k.pin) : null].filter((p): p is string => !!p)));
      if (!(await this.nodeVms()).some((vm) => !kept[vm.aiNode!]?.imagePath)) this.o.image.prune((p) => used.has(p));
    }
    const latest = this.o.image.version();
    if (!latest) return;
    const kept = this.kept();
    const vms = await this.nodeVms();
    for (const a of agents) {
      let k = kept[a.id];
      // A newer version than the one it went back from: it is no longer held back.
      if (k?.skip && k.skip !== latest) k = this.update(a.id, { skip: null, pin: null });
      if (!k?.image || k.image === latest || k.hold || k.skip === latest) continue;
      if (NODE_PRESET_RULES[a.node.preset].start === 'approve') continue;
      const vm = vms.find((v) => v.aiNode === a.id);
      if (!vm || vm.state !== 'stopped' || this.doing.has(a.id) || this.starting.has(a.id) || (this.busy.get(a.id) ?? 0) > 0) continue;
      await this.remake(a.id).catch(() => undefined);
    }
  }

  /** An administrator's Install: made again from the newest image now (stopped first, and started again if it ran). */
  async install(agentId: string, by: { username: string }): Promise<void> {
    const a = this.nodeAgents().find((x) => x.id === agentId);
    if (!a) throw notFound(`No agent ${agentId} runs in an AI Node`);
    const latest = this.o.image.version();
    if (!latest) throw conflict('This server has no FBRX Server Node image yet');
    const vm = (await this.nodeVms()).find((v) => v.aiNode === agentId);
    const ran = !!vm && vm.state !== 'stopped';
    this.update(agentId, { skip: null, pin: null });
    this.o.audit?.('ai-node.install', agentId, { by: by.username, to: latest });
    if (!vm) return;
    await this.stopNow(agentId);
    await this.remake(agentId);
    if (ran) await this.start(agentId, { username: by.username, admin: true, from: 'console' });
  }

  /** Holds a node at its version, or lets it update again. */
  hold(agentId: string, hold: boolean, by: { username: string }): void {
    if (!this.nodeAgents().some((x) => x.id === agentId)) throw notFound(`No agent ${agentId} runs in an AI Node`);
    this.update(agentId, { hold });
    this.o.audit?.(hold ? 'ai-node.hold' : 'ai-node.unhold', agentId, { by: by.username });
  }

  /**
   * Back to the version before, asked from the node's own terminal (sudo fbrx-server update rollback): it is made
   * again from the image before, the agent's data kept, and takes a newer version again when one comes out.
   */
  async rollback(agentId: string): Promise<{ from: string; to: string }> {
    const a = this.nodeAgents().find((x) => x.id === agentId);
    const k = this.kept()[agentId];
    if (!a || !k?.image) throw notFound(`No AI Node for ${agentId} is made`);
    // The version it had before this one, if this server still keeps it; else the image before the newest.
    const had = k.last?.result === 'updated' && k.last.to === k.image && k.last.from ? k.last.from : null;
    const prevImage = this.o.image.previous();
    const to = had && this.o.image.pathFor(had) ? had : prevImage && prevImage.version !== k.image ? prevImage.version : null;
    if (!to) throw conflict(`This server keeps no FBRX Server Node before ${k.image}`);
    const from = k.image;
    this.update(agentId, { skip: from, pin: to, last: { at: new Date(this.now()).toISOString(), from, to, result: 'rolled-back', message: null } });
    this.o.audit?.('ai-node.rollback', agentId, { from, to });
    this.o.alert?.({ rule: 'ai_node_rolled_back', subject: agentId, severity: 'info', title: `${a.name}'s AI Node went back to FBRX Server Node ${to}`, detail: `Asked from its terminal: it is made again from that image (it had ${from}), with the agent's data kept.` });
    // The node asked: it is answered first, then stopped and made again.
    setTimeout(() => {
      void (async () => {
        await this.stopNow(agentId).catch(() => undefined);
        await this.remake(agentId);
        await this.start(agentId, { username: 'fbrx', admin: true, from: 'console' }).catch(() => undefined);
      })();
    }, 500).unref?.();
    return { from, to };
  }

  /** Each minute: a node left idle longer than its preset says stops; the apps in use are looked at every 6 hours. */
  async tick(): Promise<void> {
    this.o.apps?.want(this.appsInUse());
    await this.updates().catch(() => undefined);
    const agents = new Map(this.nodeAgents().map((a) => [a.id, a]));
    const kept = this.kept();
    for (const vm of await this.nodeVms()) {
      const a = agents.get(vm.aiNode!);
      if (!a || vm.state !== 'running' || this.doing.has(a.id)) continue;
      const last = Date.parse(kept[a.id]?.lastUsedAt ?? kept[a.id]?.startedAt ?? '') || 0;
      if (this.now() - last > NODE_PRESET_RULES[a.node.preset].idleStopMinutes * 60_000) await this.stop(a.id, { username: 'fbrx' }, 'idle').catch(() => undefined);
    }
  }
}
