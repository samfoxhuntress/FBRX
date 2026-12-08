/**
 * The command-line AI apps that answer chats (2.8.0): on FBRX Endpoint, the person's own install, signed in with their
 * own account, behind the chat as Hermes Agent is; on FBRX Server, in an AI Node of their own. None is an FBRX product:
 * each works under its maker's terms and its own settings, and FBRX's rules cover what it does with FBRX's own tools.
 *
 * FBRX runs the app as it was installed, never reads or keeps its sign-in, and on a computer answers only the person
 * who signed it in. An AI Node, which answers many people, uses a key of the organization's own instead.
 */
export const CLI_AGENTS = ['claude-code', 'codex', 'gemini'] as const;
export type CliAgent = (typeof CLI_AGENTS)[number];
export const CLI_AGENT_NAMES: Record<CliAgent, string> = { 'claude-code': 'Claude Code', codex: 'Codex', gemini: 'Gemini CLI' };
/** The command each one is run with, as its installer puts it on the computer. */
export const CLI_AGENT_COMMANDS: Record<CliAgent, string> = { 'claude-code': 'claude', codex: 'codex', gemini: 'gemini' };
export const isCliAgent = (kind: string): kind is CliAgent => (CLI_AGENTS as readonly string[]).includes(kind);

/** Shown with each one wherever it can be chosen (Sam, 2026-12-08): it is not FBRX's, and what FBRX's rules cover. */
export const cliAgentDisclaimer = (app: CliAgent) =>
  `${CLI_AGENT_NAMES[app]} is not an FBRX product. It works under its maker’s terms and its own settings, signed in with your own account. FBRX’s rules and approvals apply only to what it does with FBRX’s tools; its own tools, files and internet use follow its settings.`;

/** A model name an app is given on its command line: letters, digits and . _ : / - only. */
export const CLI_MODEL_RE = /^[A-Za-z0-9._:/-]{0,200}$/;

/** One app on this computer: installed or not, its version, and whether it is signed in (null: not known). */
export interface CliAgentStatus {
  app: CliAgent;
  name: string;
  found: boolean;
  path: string | null;
  version: string | null;
  signedIn: boolean | null;
  /** How it is signed in, in a few words ("your Claude account", "an API key"), when it says. */
  account: string | null;
  error: string | null;
  /** This computer's edition has the apps behind the chat (Ultra and up, as Hermes Agent). */
  allowed: boolean;
}
