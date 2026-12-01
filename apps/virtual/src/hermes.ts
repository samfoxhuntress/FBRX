import { HERMES_POLICY_DEFAULT, HermesPolicySchema, type AgentConnection, type EffectiveSettings, type HermesPolicy, type HermesServerView, type VirtualRole } from '@fbrx/shared';
import type { Db } from '@fbrx/shared/node';
import type { CoreLink } from './core-link';
import type { DirectoryService } from './directory/service';
import { badRequest } from './errors';

/**
 * Hermes Agent on FBRX Server (2.7.0): it answers this server's chats when it is among the agents behind them (the
 * core's own settings) and the person chatting is one it may answer for (this policy, kept with the server's other
 * settings and copied to the standby). It runs as the AI role's own account, under that account's settings and keys,
 * and FBRX's tools still go through this server's approvals.
 */

const KEY = 'hermes.policy';
/** In the server's terminal: a shell as the AI role's account, where Hermes is installed and set up. */
export const HERMES_SHELL = 'sudo -u fbrx-core -H bash';

export type HermesWhere = 'console' | 'phones';

export interface HermesChange {
  on?: boolean;
  first?: boolean;
  profile?: string;
  model?: string;
  computers?: boolean;
  policy?: HermesPolicy;
}

export class HermesAccess {
  constructor(private readonly o: { db: Db; core: CoreLink; directory: DirectoryService }) {}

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

  /**
   * Whether this person's chats, from the console or from a phone, may have Hermes answer. Administrators may when
   * anyone may; the people and groups chosen are added to them.
   */
  allows(username: string, role: VirtualRole, where: HermesWhere): boolean {
    const p = this.policy();
    if (where === 'console' ? !p.console : !p.phones) return false;
    if (p.who === 'everyone' || role === 'admin') return true;
    if (p.who === 'admins') return false;
    if (p.people.includes(username)) return true;
    if (!p.groups.length) return false;
    try {
      const groups = this.o.directory.user(username).groups;
      return groups.some((g) => p.groups.includes(g));
    } catch {
      return false;
    }
  }

  async view(actor: string, role: VirtualRole): Promise<HermesServerView> {
    const status = await this.o.core.call<HermesServerView['status'] & object>('ai.hermes.status', {}, actor, 90_000).then(
      (s) => ({ found: s.found, path: s.path, version: s.version, error: s.error }),
      () => null,
    );
    const ai = await this.o.core.call<EffectiveSettings>('settings.get', {}, actor).then(
      (e) => e.settings.ai,
      () => null,
    );
    const agents = ai?.agents ?? [{ kind: 'fbrx' as const }];
    const at = agents.findIndex((a) => a.kind === 'hermes');
    const h = at >= 0 ? (agents[at] as Extract<AgentConnection, { kind: 'hermes' }>) : null;
    const mine = { console: !!h && this.allows(actor, role, 'console'), phones: !!h && this.allows(actor, role, 'phones') };
    return { status, on: !!h, first: at === 0, profile: h?.profile ?? '', model: h?.model ?? '', computers: ai?.hermesForComputers ?? false, policy: this.policy(), install: HERMES_SHELL, mine };
  }

  /** Changes the agents behind this server's chats, and who may have Hermes answer. */
  async update(c: HermesChange, actor: string): Promise<void> {
    if (c.policy) {
      const p = HermesPolicySchema.parse(c.policy);
      const groups = new Set(this.o.directory.status().groups.map((g) => g.name));
      const missing = p.groups.filter((g) => !groups.has(g));
      if (missing.length) throw badRequest(`There is no group ${missing[0]} in the directory`);
      this.save({ ...p, people: [...new Set(p.people)], groups: [...new Set(p.groups)] });
    }
    if (c.on === undefined && c.first === undefined && c.profile === undefined && c.model === undefined && c.computers === undefined) return;
    const now = await this.agents(actor);
    const at = now.agents.findIndex((a) => a.kind === 'hermes');
    const h = at >= 0 ? (now.agents[at] as Extract<AgentConnection, { kind: 'hermes' }>) : null;
    const on = c.on ?? !!h;
    const first = c.first ?? at === 0;
    const profile = (c.profile ?? h?.profile ?? '').trim();
    const model = (c.model ?? h?.model ?? '').trim();
    const hermes: AgentConnection = { kind: 'hermes', ...(profile ? { profile } : {}), ...(model ? { model } : {}) };
    const agents: AgentConnection[] = !on ? [{ kind: 'fbrx' }] : first ? [hermes, { kind: 'fbrx' }] : [{ kind: 'fbrx' }, hermes];
    await this.o.core.call('settings.update', { patch: { ai: { agents, hermesForComputers: c.computers ?? now.computers } } }, actor);
  }

  /** The agents behind this server's chats and the computers' setting, as the core has them now. */
  private async agents(actor: string): Promise<{ agents: AgentConnection[]; computers: boolean }> {
    const e = await this.o.core.call<EffectiveSettings>('settings.get', {}, actor, 10_000);
    return { agents: e.settings.ai.agents, computers: e.settings.ai.hermesForComputers };
  }
}
