import type { HermesServerView } from '@fbrx/shared';
import type { CoreLink } from './core-link';
import type { ServerAgents } from './agents';

/**
 * Hermes Agent on FBRX Server: whether its own account (fbrx-hermes, since 2.7.1) has it, for the console's AI page.
 * Who it answers, and where, is each agent's on the Agents tab (2.8.0; agents.ts): Hermes runs the ones set to it.
 */

/**
 * In the server's terminal: a shell as Hermes Agent's own account, where it is installed and set up. Not the AI role's
 * account (fbrx-core) since 2.7.1: that one holds everyone's chats and the console's token.
 */
export const HERMES_SHELL = 'sudo -u fbrx-hermes -H bash';

export class HermesAccess {
  constructor(private readonly o: { core: CoreLink; agents: ServerAgents }) {}

  /** `fresh`: the core looks for Hermes now (Look again), not the answer of the last minute. */
  async view(actor: string, fresh = false): Promise<HermesServerView> {
    const status = await this.o.core.call<HermesServerView['status'] & object>('ai.hermes.status', fresh ? { fresh: true } : {}, actor, 90_000).then(
      (s) => ({ found: s.found, path: s.path, version: s.version, error: s.error }),
      () => null,
    );
    const agents = this.o.agents
      .list()
      .filter((a) => a.runs.kind === 'hermes')
      .map((a) => ({ id: a.id, name: a.name, on: a.on }));
    return { status, install: HERMES_SHELL, agents };
  }
}
