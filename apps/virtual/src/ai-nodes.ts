import { randomBytes } from 'node:crypto';
import { AI_NODE_NETWORK, NODE_PRESET_RULES, NODE_PRESET_WORDS, nodeFit, type AiNodeState, type AiNodeView, type AiNodesView, type ServerAgent, type ServerResources, type VmSummary } from '@fbrx/shared';
import type { Db } from '@fbrx/shared/node';
import type { Hypervisor } from './drivers/types';
import type { ServerAgents } from './agents';
import type { AiNodeImage } from './ai-node-image';
import { nodeSerial, type NodeSetup } from './ai-node-setup';
import { badRequest, conflict, errorMessage, forbidden, notFound } from './errors';

/**
 * The AI Nodes (2.8.0): each agent set to run in a node of its own gets a small virtual machine on this server, made
 * the first time it starts from the AI Node image (its disk a layer over the image), on the nodes' own isolated
 * network. Its preset decides who starts it (Locked: an administrator, from the console; Supervised: anything that
 * needs it, with an alert; Trusted: the same, in the day's summary), and when an idle node stops. A node bigger than
 * the server could give is refused, and one that does not fit now waits for room. Removing the agent, or taking it off
 * its node, removes the node with its disk; Rebuild starts it again from the image.
 */

const KEY = 'ai-nodes.state';

/** What is kept for each node: its setup's secret, the token its core is called with, and when it was used. */
interface Kept {
  secret: string;
  token: string;
  startedAt: string | null;
  lastUsedAt: string | null;
}

export const aiNodeVmName = (agentId: string) => `ai-node-${agentId}`;

export interface AiNodesOptions {
  db: Db;
  hv: Hypervisor;
  agents: ServerAgents;
  image: AiNodeImage;
  resources: () => Promise<ServerResources>;
  /** Gets the setup server listening on the nodes' gateway, once their network is there. */
  setupServer?: () => Promise<void>;
  /** Where a node's serial number says its setup is (the gateway; another address in tests). */
  setupBase?: string;
  alert?: (a: { rule: string; subject: string; severity: 'info' | 'warning'; title: string; detail: string }) => void;
  audit?: (action: string, target: string, details: Record<string, unknown>) => void;
  now?: () => number;
}

export class AiNodes {
  /** What a node is doing that its virtual machine does not say yet (getting the image, starting, stopping). */
  private doing = new Map<string, AiNodeState>();
  /** What went wrong the last time, by agent. */
  private problems = new Map<string, string>();
  /** The start under way for each node (one at a time). */
  private starting = new Map<string, Promise<void>>();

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
    const k = all[agentId] ?? { secret: randomBytes(24).toString('base64url'), token: `fbrx_node_${randomBytes(32).toString('base64url')}`, startedAt: null, lastUsedAt: null };
    all[agentId] = { ...k, ...patch };
    this.keep(all);
    return all[agentId]!;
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
    return a && k ? { agentId, secret: k.secret, token: k.token, preset: a.node.preset } : null;
  }

  /** The token this server calls a node's FBRX core with (the chats it relays, from the next part of 2.8.0). */
  token(agentId: string): string | null {
    return this.kept()[agentId]?.token ?? null;
  }

  async view(): Promise<AiNodesView> {
    const [vms, nets] = await Promise.all([this.nodeVms(), this.o.hv.networks()]);
    const kept = this.kept();
    const nodes: AiNodeView[] = this.nodeAgents().map((a) => {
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
      };
    });
    return { nodes, image: this.o.image.status(), network: { name: AI_NODE_NETWORK.name, ready: nets.some((n) => n.name === AI_NODE_NETWORK.name) } };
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
    if (!vm) {
      this.doing.set(agent.id, 'getting-image');
      const image = await this.o.image.ensure();
      this.doing.set(agent.id, 'starting');
      const k = this.update(agent.id, {});
      await this.o.hv.createVm(
        {
          name: aiNodeVmName(agent.id),
          os: 'linux',
          cpus: agent.node.cores,
          memoryMb: agent.node.memoryGb * 1024,
          diskGb: agent.node.diskGb,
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
    const rules = NODE_PRESET_RULES[agent.node.preset];
    const who = by.from === 'chat' ? 'A chat started it' : `${by.username} started it`;
    this.o.audit?.('ai-node.start', agent.id, { by: by.username, from: by.from, preset: agent.node.preset, made: !vm });
    if (rules.start === 'alert') this.o.alert?.({ rule: 'ai_node_started', subject: agent.id, severity: 'info', title: `${agent.name}'s AI Node started`, detail: `${who}. ${NODE_PRESET_WORDS[agent.node.preset].title}: an alert on each start.` });
  }

  /** The nodes' isolated network, made the first time; then the setup server on its gateway. */
  private async network() {
    if (!(await this.o.hv.networks()).some((n) => n.name === AI_NODE_NETWORK.name)) await this.o.hv.createNetwork({ name: AI_NODE_NETWORK.name, kind: 'isolated', subnet: AI_NODE_NETWORK.subnet });
    await this.o.setupServer?.();
  }

  /** Stops an agent's node (shut down from inside, as a person would). */
  async stop(agentId: string, by: { username: string }, why = 'stopped'): Promise<void> {
    const vm = (await this.nodeVms()).find((v) => v.aiNode === agentId);
    if (!vm || !(vm.state === 'running' || vm.state === 'paused')) return;
    this.doing.set(agentId, 'stopping');
    try {
      await this.o.hv.power(vm.id, 'shutdown');
      this.o.audit?.(`ai-node.${why === 'idle' ? 'idle-stop' : 'stop'}`, agentId, { by: by.username });
    } finally {
      this.doing.delete(agentId);
    }
  }

  /** Throws an agent's node away, disk and all: the next start makes it again from the image. */
  async rebuild(agentId: string, by: { username: string }): Promise<void> {
    if (!this.nodeAgents().some((a) => a.id === agentId)) throw notFound(`No agent ${agentId} runs in an AI Node`);
    await this.drop(agentId);
    this.problems.delete(agentId);
    this.o.audit?.('ai-node.rebuild', agentId, { by: by.username });
  }

  private async drop(agentId: string) {
    const vm = (await this.nodeVms()).find((v) => v.aiNode === agentId);
    if (vm) {
      if (vm.state === 'running' || vm.state === 'paused') await this.o.hv.power(vm.id, 'stop').catch(() => undefined);
      await this.o.hv.deleteVm(vm.id, true);
    }
    const all = this.kept();
    delete all[agentId];
    this.keep(all);
  }

  /**
   * After the agents change: a node whose agent is gone, or no longer in a node, goes with its disk; a stopped node
   * takes a new size at once (a running one at its next start, after Stop).
   */
  async reconcile(): Promise<void> {
    const agents = new Map(this.nodeAgents().map((a) => [a.id, a]));
    for (const vm of await this.nodeVms()) {
      const a = agents.get(vm.aiNode!);
      if (!a) {
        await this.drop(vm.aiNode!);
        continue;
      }
      const resized = vm.cpus !== a.node.cores || vm.memoryMb !== a.node.memoryGb * 1024 || vm.diskGb < a.node.diskGb;
      if (resized && vm.state === 'stopped') await this.o.hv.updateVm(vm.id, { cpus: a.node.cores, memoryMb: a.node.memoryGb * 1024, ...(vm.diskGb < a.node.diskGb ? { diskGb: a.node.diskGb } : {}) }, undefined);
    }
    for (const id of Object.keys(this.kept())) if (!agents.has(id)) await this.drop(id);
  }

  /** A chat used the node now (its idle time starts again). */
  touch(agentId: string) {
    if (this.kept()[agentId]) this.update(agentId, { lastUsedAt: new Date(this.now()).toISOString() });
  }

  /** Each minute: a node left idle longer than its preset says stops. */
  async tick(): Promise<void> {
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
