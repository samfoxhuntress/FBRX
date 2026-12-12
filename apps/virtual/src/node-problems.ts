/**
 * What went wrong with an AI Node's AI provider, from the error its agent's run ended with (2.8.0): the agent's people
 * are told in plain words, never the provider's billing details, and the administrators get those in an alert.
 */
export type NodeProblem = 'credit' | 'key' | 'unreachable';

const PATTERNS: Array<[NodeProblem, RegExp]> = [
  // Anthropic ("credit balance is too low"), OpenAI ("insufficient_quota", "exceeded your current quota"), Google
  // ("RESOURCE_EXHAUSTED", "quota exceeded"), and anything that says payment is needed.
  ['credit', /credit balance is too low|insufficient[_ ]quota|exceeded your current quota|quota exceeded|resource[_ ]exhausted|payment required|\b402\b|billing (?:hard )?limit|out of credits?|spending limit/i],
  ['key', /invalid[_ ]?(?:x-)?api[_ ]?key|incorrect api key|authentication[_ ]error|\b401\b|unauthori[sz]ed|not logged in|please (?:log|sign) ?in|permission[_ ]denied/i],
  ['unreachable', /ECONNREFUSED|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|ECONNRESET|getaddrinfo|fetch failed|could not resolve|network is unreachable|socket hang up|\b50[234]\b|overloaded/i],
];

export function nodeProblem(error: string | null | undefined): NodeProblem | null {
  if (!error) return null;
  return PATTERNS.find(([, re]) => re.test(error))?.[0] ?? null;
}

/** What the agent's people see in their chat. */
export function nodeProblemWords(p: NodeProblem, agent: string): string {
  if (p === 'credit') return `${agent}'s AI provider has run out of credit. Your administrator has been told.`;
  if (p === 'key') return `${agent}'s AI provider did not accept its sign-in. Your administrator has been told.`;
  return `${agent} cannot reach its AI provider right now. Try again in a little while.`;
}

/** What the administrators' alert says, with the provider's own words. */
export function nodeProblemAlert(p: NodeProblem, agent: string, error: string): { title: string; detail: string } {
  const said = error.replace(/\s+/g, ' ').slice(0, 400);
  if (p === 'credit') return { title: `${agent}'s AI provider has run out of credit`, detail: `Add credit or raise the spending limit with the provider. It said: ${said}` };
  if (p === 'key') return { title: `${agent}'s AI provider did not accept its key`, detail: `Check the key (or the app's sign-in) for ${agent}. It said: ${said}` };
  return { title: `${agent} cannot reach its AI provider`, detail: `Its last chats could not reach the provider. It said: ${said}` };
}
