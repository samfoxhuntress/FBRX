import { CLI_AGENT_NAMES, type AgentConnection } from '@fbrx/shared';
import { useCore } from './hooks';

/**
 * The agent from outside that answers new chats first (Hermes Agent, or Claude Code, Codex, Gemini CLI since 2.8.0),
 * and whether it can now: found on this computer, in this edition, and (an app) not signed out. Null when FBRX's own
 * agent answers first. The top bar's pill and the chat say who answers from it.
 */
export function useFirstOutside(first: AgentConnection | undefined): { name: string; ready: boolean } | null {
  const outside = first && first.kind !== 'fbrx' ? first : null;
  const hermes = useCore('ai.hermes.status', undefined, ['settings.changed'], outside?.kind === 'hermes' ? 60_000 : undefined);
  const apps = useCore('ai.cliAgents.status', undefined, ['settings.changed'], outside && outside.kind !== 'hermes' ? 60_000 : undefined);
  if (!outside) return null;
  if (outside.kind === 'hermes') return { name: 'Hermes Agent', ready: !!hermes.data?.found && !!hermes.data.allowed && !hermes.data.error };
  const a = apps.data?.find((x) => x.app === outside.kind);
  return { name: CLI_AGENT_NAMES[outside.kind], ready: !!a?.found && a.allowed && a.signedIn !== false };
}
