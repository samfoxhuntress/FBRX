import type { AgentEvent, NodeChatRequest, NodeRelayLine } from '@fbrx/shared';
import type { CoreLink } from './core-link';
import { errorMessage } from './errors';

/**
 * An AI Node's side of the chat relay (the FBRX Server Node, 2.8.0): its server asks for an answer, the node's own core
 * runs the agent as the server's settings for it say, and what it does goes back line by line as it happens: the text
 * it writes, the tools it runs, then how it ended, with the node's chat to carry on in next time.
 */
export async function nodeChat(o: { core: CoreLink; ask: NodeChatRequest; send: (l: NodeRelayLine) => void; signal: AbortSignal }): Promise<void> {
  const stop = new AbortController();
  const quit = () => stop.abort();
  o.signal.addEventListener('abort', quit, { once: true });
  let runId: string | null = null;
  let conversationId: string | null = o.ask.sessionId;
  let model: string | null = null;
  let text = '';
  let answer: string | null = null;
  const sent = new Map<string, 'running' | 'done'>();
  // The node's agent is the only one in its chat: its tools go by their own names (Bash, not claude-code.Bash).
  const named = (name: string) => name.replace(/^(?:claude-code|codex|gemini|hermes)\./, '');
  let finish!: () => void;
  const finished = new Promise<void>((r) => (finish = r));
  let over = false;
  const end = (r: { ok: boolean; error: string | null; tokens?: { input: number; output: number } }) => {
    if (over) return;
    over = true;
    o.send({ result: { ok: r.ok, text: answer ?? text, sessionId: conversationId, model, error: r.error, tokens: r.tokens ?? { input: 0, output: 0 } } });
    finish();
  };
  // Events that come before the run's id is known wait for it.
  const early: AgentEvent[] = [];
  const take = (e: AgentEvent) => {
    if (e.runId !== runId) return;
    if (e.type === 'run.started') model = e.model;
    else if (e.type === 'message.delta') {
      text += e.delta;
      o.send({ event: { kind: 'text', text: e.delta } });
    } else if (e.type === 'tool.updated') {
      const c = e.call;
      if (!sent.has(c.id)) {
        o.send({ event: { kind: 'tool', id: c.id, name: named(c.name), input: c.input } });
        sent.set(c.id, 'running');
      }
      if ((c.status === 'succeeded' || c.status === 'failed' || c.status === 'denied') && sent.get(c.id) !== 'done') {
        o.send({ event: { kind: 'tool-done', id: c.id, name: named(c.name), output: (c.output ?? c.error ?? '').slice(0, 4000), failed: c.status !== 'succeeded', durationMs: c.durationMs ?? null } });
        sent.set(c.id, 'done');
      }
    } else if (e.type === 'message.completed' && e.message.role === 'assistant') {
      answer = e.message.content;
      model = e.message.model ?? model;
    } else if (e.type === 'run.completed') end({ ok: true, error: null, tokens: { input: e.usage.inputTokens, output: e.usage.outputTokens } });
    else if (e.type === 'run.failed') end({ ok: false, error: e.error });
    else if (e.type === 'run.cancelled') end({ ok: false, error: 'Stopped' });
  };
  try {
    const { ended } = await o.core.events((event, data) => {
      if (event !== 'agent') return;
      if (runId) take(data as AgentEvent);
      else early.push(data as AgentEvent);
    }, stop.signal);
    void ended.then(() => {
      if (!stop.signal.aborted) end({ ok: false, error: 'The node’s FBRX stopped answering' });
    });
    const started = await o.core.call<{ runId: string; conversationId: string }>('ai.chat', { message: o.ask.prompt, ...(o.ask.sessionId ? { conversationId: o.ask.sessionId } : {}), agent: o.ask.agent }, 'node');
    runId = started.runId;
    conversationId = started.conversationId;
    for (const e of early.splice(0)) take(e);
    // The server hung up: the run stops.
    const cancel = () => void o.core.call('ai.cancel', { runId }, 'node').catch(() => undefined);
    o.signal.addEventListener('abort', cancel, { once: true });
    if (o.signal.aborted) cancel();
    await finished;
  } catch (e) {
    end({ ok: false, error: errorMessage(e) });
  } finally {
    o.signal.removeEventListener('abort', quit);
    stop.abort();
  }
}
