import {
  DEFAULT_SERVER_AGENT,
  FABRIX_AGENT_ID,
  AGENT_ACCESS_DEFAULT,
  AgentAccessSchema,
  NODE_AI_APPS,
  NODE_PRESET_RULES,
  agentProblem,
  appProviderFits,
  ServerAgentListSchema,
  ServerAgentSchema,
  type AgentComputers,
  type AgentConnection,
  type AgentRunSpec,
  type EffectiveSettings,
  type AgentAccess,
  type ProviderStatus,
  type ServerAgent,
  type ServerAgentsView,
  type VirtualRole,
} from '@fbrx/shared';
import type { Db } from '@fbrx/shared/node';
import type { CoreLink } from './core-link';
import type { DirectoryService } from './directory/service';
import { badRequest, forbidden, notFound } from './errors';

/**
 * FBRX Server's agents (2.8.0, AI → Agents): named agents, each run by Fabrix's own agent on one of this server's AI
 * providers or by Hermes Agent, and each given to people and groups of the directory, for the console, phones and
 * tablets, and computers. The list is kept with the server's other settings and copied to the standby of a pair.
 *
 * The core keeps no list of its own. A chat in the console or on a phone carries how its agent runs (the console picks
 * the agent: the one asked for, if the person may have it, else their first). Computers' chats come over FBRX Mesh to
 * the core directly, so the core is told ahead which agent answers which people on which computers: the computers in
 * this server's directory say their FBRX Mesh id as they sync, and the person signed in says who they are as a chat
 * starts (only people with an account on that computer count).
 */

const KEY = 'agents.list';
/** Hermes Agent's settings of 2.7: who could have it, and where. They become an agent of the list once. */
const HERMES_KEY = 'hermes.policy';
/** How often the core is told again (it is told at once after a change here or in the directory). */
const PUSH_EVERY_MS = 60_000;

export type AgentWhere = 'console' | 'phones' | 'computers';

export class ServerAgents {
  private pushed: string | null = null;
  private timer: NodeJS.Timeout | null = null;
  private soon: NodeJS.Timeout | null = null;
  private pushing: Promise<void> | null = null;
  private migrating: Promise<boolean> | null = null;

  constructor(private readonly o: { db: Db; core: CoreLink; directory: DirectoryService; log?: (msg: string) => void }) {}

  /** The agents, in order. Until the list is made (from 2.7's Hermes settings), the server's own agent alone. */
  list(): ServerAgent[] {
    const r = this.o.db.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', KEY);
    if (!r) return [DEFAULT_SERVER_AGENT];
    try {
      return ServerAgentListSchema.parse(JSON.parse(r.value));
    } catch {
      return [DEFAULT_SERVER_AGENT];
    }
  }

  private made(): boolean {
    return !!this.o.db.get('SELECT 1 FROM settings WHERE key = ?', KEY);
  }

  private save(list: ServerAgent[]): void {
    const clean = ServerAgentListSchema.parse(list.map((a) => ({ ...a, access: { ...a.access, people: [...new Set(a.access.people)], groups: [...new Set(a.access.groups)] } })));
    this.o.db.run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', KEY, JSON.stringify(clean));
  }

  /**
   * Makes the list once, from what 2.7 had: Hermes Agent among the agents behind this server's chats (the core's
   * settings: first, or after Fabrix's own agent), for the people its policy named. A Hermes turned off with a policy
   * kept becomes an agent turned off. Waits for the core when it does not answer yet (the next round tries again).
   */
  async migrate(): Promise<boolean> {
    if (this.made()) return true;
    // One at a time: a second caller waits for the first, which would otherwise save over an agent added meanwhile.
    this.migrating ??= this.makeList().finally(() => {
      this.migrating = null;
    });
    return this.migrating;
  }

  private async makeList(): Promise<boolean> {
    let behind: AgentConnection[];
    try {
      behind = (await this.o.core.call<EffectiveSettings>('settings.get', {}, 'agents', 10_000)).settings.ai.agents;
    } catch {
      return false;
    }
    // Made while the core was asked (never saved over).
    if (this.made()) return true;
    const kept = this.o.db.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', HERMES_KEY);
    let policy: AgentAccess | null = null;
    try {
      policy = kept ? AgentAccessSchema.parse(JSON.parse(kept.value)) : null;
    } catch {
      policy = null;
    }
    const at = behind.findIndex((a) => a.kind === 'hermes');
    const list: ServerAgent[] = [DEFAULT_SERVER_AGENT];
    if (at >= 0 || policy) {
      const h = at >= 0 ? (behind[at] as Extract<AgentConnection, { kind: 'hermes' }>) : null;
      const hermes: ServerAgent = {
        id: 'hermes',
        name: 'Hermes Agent',
        purpose: 'Hermes Agent on this server',
        runs: { kind: 'hermes', profile: h?.profile ?? '', model: h?.model ?? '' },
        instructions: '',
        tools: 'all',
        on: at >= 0,
        access: policy ?? AGENT_ACCESS_DEFAULT,
        node: null,
      };
      if (at === 0) list.unshift(hermes);
      else list.push(hermes);
    }
    this.save(list);
    this.o.log?.(`Agents: the list was made from this server's earlier settings (${list.map((a) => a.name).join(', ')})`);
    return true;
  }

  /** Whether the agent's rule gives it to this person (where aside). Administrators may have it when anyone may. */
  private lets(access: AgentAccess, username: string, role: VirtualRole | null, groups: () => string[]): boolean {
    if (access.who === 'everyone' || role === 'admin') return true;
    if (access.who === 'admins') return false;
    if (access.people.includes(username)) return true;
    return access.groups.length > 0 && groups().some((g) => access.groups.includes(g));
  }

  /** The agents this person may chat with, here, in order: the first answers unless they choose another. */
  forPerson(username: string, role: VirtualRole | null, where: AgentWhere): ServerAgent[] {
    let groups: string[] | null = null;
    const mine = () => {
      if (groups) return groups;
      try {
        groups = this.o.directory.user(username).groups;
      } catch {
        groups = [];
      }
      return groups;
    };
    return this.list().filter((a) => a.on && a.access[where] && this.lets(a.access, username, role, mine));
  }

  /**
   * How an agent runs, as the core takes it with a chat. One in an AI Node carries its app and preset there, and the
   * preset decides its tools.
   */
  spec(a: ServerAgent): AgentRunSpec {
    const r = a.runs;
    const base = { id: a.id, name: a.name, ...(a.purpose ? { purpose: a.purpose } : {}), ...(a.node ? { node: { app: r.kind, preset: a.node.preset } } : {}) };
    if (r.kind === 'hermes') return { ...base, hermes: { ...(r.profile ? { profile: r.profile } : {}), ...(r.model ? { model: r.model } : {}) } };
    if (r.kind !== 'fabrix') return { ...base, ...(r.model ? { model: r.model } : {}) };
    const tools = a.node ? NODE_PRESET_RULES[a.node.preset].tools : a.tools;
    return {
      ...base,
      ...(r.providerId ? { providerId: r.providerId } : {}),
      ...(r.model ? { model: r.model } : {}),
      ...(a.instructions.trim() ? { instructions: a.instructions.trim() } : {}),
      ...(tools !== 'all' ? { tools } : {}),
    };
  }

  /**
   * A chat from the console or a phone: the agent asked for (if this person may have it here), else their first, goes
   * with it to the core. Nobody may name an agent's settings themselves: only its id.
   */
  forChat<T extends { agent?: string }>(args: T, username: string, role: VirtualRole | null, where: 'console' | 'phones'): Omit<T, 'agent'> & { agent: AgentRunSpec } {
    const { agent: want, ...rest } = args;
    const mine = this.forPerson(username, role, where);
    const a = want ? mine.find((x) => x.id === want) : mine[0];
    if (!a) {
      const named = want ? this.list().find((x) => x.id === want) : null;
      throw forbidden(named ? `${named.name} is not given to you here` : 'No agent on this server is given to you. An administrator can give you one under AI → Agents.');
    }
    return { ...(rest as Omit<T, 'agent'>), agent: this.spec(a) };
  }

  /** What the core is told of computers' chats: the agent for everyone's, and for these people on these computers. */
  computersRule(): AgentComputers {
    const list = this.list().filter((a) => a.on && a.access.computers);
    const agents: AgentComputers['agents'] = {};
    for (const a of list) agents[a.id] = this.spec(a);
    const all = list.find((a) => a.access.who === 'everyone') ?? null;
    const devices: AgentComputers['devices'] = {};
    for (const c of this.o.directory.meshComputers()) {
      const people: Record<string, string> = {};
      for (const u of c.people) {
        // The first agent in the list that this person may have; the one for everyone needs no entry.
        const first = list.find((a) => this.lets(a.access, u.username, u.console, () => u.groups));
        if (first && first !== all) people[u.username] = first.id;
      }
      if (Object.keys(people).length) devices[c.meshId] = people;
    }
    return { agents, all: all?.id ?? null, devices };
  }

  /** Tells the core, when what it should know changed (or it was not told yet, or `again`: it may have forgotten). */
  push(again = false): Promise<void> {
    this.pushing ??= (async () => {
      try {
        if (!(await this.migrate())) return;
        const rule = this.computersRule();
        const text = JSON.stringify(rule);
        if (text === this.pushed && !again) return;
        await this.o.core.call('ai.server.agents', rule, 'agents', 10_000);
        this.pushed = text;
      } catch (e) {
        // The AI role is not there or not answering yet: the next round tells it.
        this.o.log?.(`Agents: the computers' agents did not reach the core (${(e as Error).message})`);
      }
    })().finally(() => {
      this.pushing = null;
    });
    return this.pushing;
  }

  /** Keeps the core told: at once after changes here or in the directory, and every minute. */
  start(): void {
    this.o.directory.onChange(() => this.later());
    this.timer = setInterval(() => void this.push(true), PUSH_EVERY_MS);
    this.timer.unref?.();
    this.later();
  }

  private later(): void {
    if (this.soon) return;
    this.soon = setTimeout(() => {
      this.soon = null;
      void this.push();
    }, 250);
    this.soon.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    if (this.soon) clearTimeout(this.soon);
    this.timer = this.soon = null;
  }

  /** The Agents tab. */
  async view(actor: string, role: VirtualRole): Promise<ServerAgentsView> {
    await this.migrate();
    // Each provider with the apps in nodes it can sign in (its kind and address say which).
    const [statuses, configs] = await Promise.all([
      this.o.core.call<ProviderStatus[]>('ai.providers', {}, actor, 15_000).catch(() => [] as ProviderStatus[]),
      this.o.core.call<EffectiveSettings>('settings.get', {}, actor, 15_000).then((e) => e.settings.ai.providers, () => []),
    ]);
    const providers = statuses
      .filter((p) => p.enabled)
      .map((p) => {
        const c = configs.find((x) => x.id === p.id);
        return { id: p.id, name: p.name, models: p.defaultModel ? [p.defaultModel] : [], apps: c ? NODE_AI_APPS.filter((app) => appProviderFits(app, c)) : [] };
      });
    const hermesUsed = this.list().some((a) => a.runs.kind === 'hermes');
    const hermes = hermesUsed
      ? await this.o.core.call<{ found: boolean; path: string | null; version: string | null; error: string | null }>('ai.hermes.status', {}, actor, 90_000).then(
          (s) => ({ found: s.found, path: s.path, version: s.version, error: s.error }),
          () => null,
        )
      : null;
    return {
      agents: this.list(),
      providers,
      hermes,
      computersKnown: this.o.directory.meshComputers().length,
      mine: { console: this.forPerson(actor, role, 'console').map((a) => a.id), phones: this.forPerson(actor, role, 'phones').map((a) => a.id) },
    };
  }

  /** Adds an agent, or changes one; a new one goes to the end of the list. */
  async put(agent: ServerAgent): Promise<ServerAgent> {
    await this.migrate();
    const a = ServerAgentSchema.parse(agent);
    const problem = agentProblem(a);
    if (problem) throw badRequest(problem);
    this.checkGroups(a);
    const list = this.list();
    const at = list.findIndex((x) => x.id === a.id);
    if (at < 0 && list.length >= 50) throw badRequest('A server has at most 50 agents');
    if (at >= 0) list[at] = a;
    else list.push(a);
    this.save(list);
    await this.push();
    return a;
  }

  /** Removes an agent (never the server's own: narrow it or turn it off instead). */
  async remove(id: string): Promise<void> {
    await this.migrate();
    if (id === FABRIX_AGENT_ID) throw badRequest("The server's own agent stays: narrow who has it, or turn it off");
    const list = this.list();
    if (!list.some((a) => a.id === id)) throw notFound('There is no such agent');
    this.save(list.filter((a) => a.id !== id));
    await this.push();
  }

  /** Puts the agents in this order (each person's first answers their chats unless they choose another). */
  async order(ids: string[]): Promise<void> {
    await this.migrate();
    const list = this.list();
    if (ids.length !== list.length || new Set(ids).size !== ids.length || !ids.every((id) => list.some((a) => a.id === id))) throw badRequest('The order must name every agent once');
    this.save(ids.map((id) => list.find((a) => a.id === id)!));
    await this.push();
  }

  private checkGroups(a: ServerAgent): void {
    if (!a.access.groups.length) return;
    const groups = new Set(this.o.directory.status().groups.map((g) => g.name));
    const missing = a.access.groups.filter((g) => !groups.has(g));
    if (missing.length) throw badRequest(`There is no group ${missing[0]} in the directory`);
  }
}
