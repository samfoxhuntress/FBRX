import { HERMES_POLICY_DEFAULT, HermesPolicySchema, type AgentConnection, type EffectiveSettings, type HermesComputers, type HermesPolicy, type HermesServerView, type VirtualRole } from '@fbrx/shared';
import type { Db } from '@fbrx/shared/node';
import type { CoreLink } from './core-link';
import type { DirectoryService } from './directory/service';
import { badRequest } from './errors';

/**
 * Hermes Agent on FBRX Server (2.7.0): it answers this server's chats when it is among the agents behind them (the
 * core's own settings) and the person chatting is one it may answer for (this policy, kept with the server's other
 * settings and copied to the standby). It runs as the AI role's own account, under that account's settings and keys,
 * and FBRX's tools still go through this server's approvals.
 *
 * Chats in the console and on the Fabrix page say who is chatting as they start. Chats that computers run here come
 * over FBRX Mesh to the core directly, so the core is told ahead which people on which computers may have Hermes: the
 * computers in this server's directory say their FBRX Mesh id as they sync, and the person signed in on one says who
 * they are as a chat starts (only people with an account on that computer count).
 */

const KEY = 'hermes.policy';
/**
 * In the server's terminal: a shell as Hermes Agent's own account, where it is installed and set up. Not the AI role's
 * account (fbrx-core) since 2.7.1: that one holds everyone's chats and the console's token.
 */
export const HERMES_SHELL = 'sudo -u fbrx-hermes -H bash';
/** How often the core is told again (it is told at once after a change here). */
const PUSH_EVERY_MS = 60_000;

export type HermesWhere = 'console' | 'phones' | 'computers';

export interface HermesChange {
  on?: boolean;
  first?: boolean;
  profile?: string;
  model?: string;
  policy?: HermesPolicy;
}

export class HermesAccess {
  private pushed: string | null = null;
  private timer: NodeJS.Timeout | null = null;
  private soon: NodeJS.Timeout | null = null;
  private pushing: Promise<void> | null = null;

  constructor(private readonly o: { db: Db; core: CoreLink; directory: DirectoryService; log?: (msg: string) => void }) {}

  policy(): HermesPolicy {
    const r = this.o.db.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', KEY);
    if (!r) return HERMES_POLICY_DEFAULT;
    try {
      return HermesPolicySchema.parse(JSON.parse(r.value));
    } catch {
      return HERMES_POLICY_DEFAULT;
    }
  }

  private save(p: HermesPolicy): void {
    this.o.db.run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', KEY, JSON.stringify(p));
  }

  /** Whether the policy lets this person have Hermes (where aside). Administrators may when anyone may. */
  private lets(p: HermesPolicy, username: string, role: VirtualRole | null, groups: () => string[]): boolean {
    if (p.who === 'everyone' || role === 'admin') return true;
    if (p.who === 'admins') return false;
    if (p.people.includes(username)) return true;
    return p.groups.length > 0 && groups().some((g) => p.groups.includes(g));
  }

  /** Whether this person's chats, from the console or from a phone, may have Hermes answer. */
  allows(username: string, role: VirtualRole, where: HermesWhere): boolean {
    const p = this.policy();
    if (!p[where]) return false;
    return this.lets(p, username, role, () => {
      try {
        return this.o.directory.user(username).groups;
      } catch {
        return [];
      }
    });
  }

  /** What the core is told about computers' chats: every computer, or these people on these computers. */
  computersRule(): HermesComputers {
    const p = this.policy();
    if (!p.computers) return { all: false, devices: {} };
    if (p.who === 'everyone') return { all: true, devices: {} };
    const devices: Record<string, string[]> = {};
    for (const c of this.o.directory.meshComputers()) {
      const people = c.people.filter((u) => this.lets(p, u.username, u.console, () => u.groups)).map((u) => u.username);
      if (people.length) devices[c.meshId] = people.sort();
    }
    return { all: false, devices };
  }

  /** Tells the core, when what it should know changed (or it was not told yet, or `again`: it may have forgotten). */
  push(again = false): Promise<void> {
    this.pushing ??= (async () => {
      try {
        const rule = this.computersRule();
        const text = JSON.stringify(rule);
        if (text === this.pushed && !again) return;
        await this.o.core.call('ai.hermes.computers', rule, 'hermes', 10_000);
        this.pushed = text;
      } catch (e) {
        // The AI role is not there or not answering yet: the next round tells it.
        this.o.log?.(`Hermes Agent: the computers' people did not reach the core (${(e as Error).message})`);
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

  /** `fresh`: the core looks for Hermes now (Look again), not the answer of the last minute. */
  async view(actor: string, role: VirtualRole, fresh = false): Promise<HermesServerView> {
    const status = await this.o.core.call<HermesServerView['status'] & object>('ai.hermes.status', fresh ? { fresh: true } : {}, actor, 90_000).then(
      (s) => ({ found: s.found, path: s.path, version: s.version, error: s.error }),
      () => null,
    );
    const agents = await this.agents(actor).catch(() => [{ kind: 'fbrx' as const }]);
    const at = agents.findIndex((a) => a.kind === 'hermes');
    const h = at >= 0 ? (agents[at] as Extract<AgentConnection, { kind: 'hermes' }>) : null;
    const mine = { console: !!h && this.allows(actor, role, 'console'), phones: !!h && this.allows(actor, role, 'phones') };
    return { status, on: !!h, first: at === 0, profile: h?.profile ?? '', model: h?.model ?? '', policy: this.policy(), computersKnown: this.o.directory.meshComputers().length, install: HERMES_SHELL, mine };
  }

  /** Changes the agents behind this server's chats, and who may have Hermes answer. */
  async update(c: HermesChange, actor: string): Promise<void> {
    if (c.policy) {
      const p = HermesPolicySchema.parse(c.policy);
      const groups = new Set(this.o.directory.status().groups.map((g) => g.name));
      const missing = p.groups.filter((g) => !groups.has(g));
      if (missing.length) throw badRequest(`There is no group ${missing[0]} in the directory`);
      this.save({ ...p, people: [...new Set(p.people)], groups: [...new Set(p.groups)] });
      await this.push();
    }
    if (c.on === undefined && c.first === undefined && c.profile === undefined && c.model === undefined) return;
    const now = await this.agents(actor);
    const at = now.findIndex((a) => a.kind === 'hermes');
    const h = at >= 0 ? (now[at] as Extract<AgentConnection, { kind: 'hermes' }>) : null;
    const on = c.on ?? !!h;
    const first = c.first ?? at === 0;
    const profile = (c.profile ?? h?.profile ?? '').trim();
    const model = (c.model ?? h?.model ?? '').trim();
    const hermes: AgentConnection = { kind: 'hermes', ...(profile ? { profile } : {}), ...(model ? { model } : {}) };
    const agents: AgentConnection[] = !on ? [{ kind: 'fbrx' }] : first ? [hermes, { kind: 'fbrx' }] : [{ kind: 'fbrx' }, hermes];
    await this.o.core.call('settings.update', { patch: { ai: { agents } } }, actor);
  }

  /** The agents behind this server's chats, as the core has them now. */
  private async agents(actor: string): Promise<AgentConnection[]> {
    const e = await this.o.core.call<EffectiveSettings>('settings.get', {}, actor, 10_000);
    return e.settings.ai.agents;
  }
}
