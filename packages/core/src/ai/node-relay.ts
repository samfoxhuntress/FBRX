import { connect } from 'node:net';
import type { NodeRelayLine, NodeRelayRequest, NodeRunEvent, NodeRunResult } from '@fbrx/shared';

/**
 * An agent in an AI Node of its own (2.8.0), on FBRX Server: this core does not run it. It asks FBRX Virtual, through
 * the socket only the core may open (FBRX_NODE_RELAY_SOCKET), which starts the node as its preset allows and passes the
 * message on; the node's own FBRX runs the agent, and its answer comes back as it is written. Hanging up stops the run.
 */
export type NodeRelayEvent = NodeRunEvent | { kind: 'status'; text: string };

export class NodeRelayConnection {
  constructor(private readonly o: { socketPath: string; connectImpl?: typeof connect }) {}

  run(req: NodeRelayRequest, o: { signal?: AbortSignal; onEvent: (e: NodeRelayEvent) => void }): Promise<NodeRunResult> {
    return new Promise((resolve) => {
      let text = '';
      let settled = false;
      const done = (r: Partial<NodeRunResult> & { ok: boolean }) => {
        if (settled) return;
        settled = true;
        o.signal?.removeEventListener('abort', stop);
        sock.destroy();
        resolve({ text, sessionId: req.sessionId, model: null, error: null, tokens: { input: 0, output: 0 }, ...r });
      };
      const sock = (this.o.connectImpl ?? connect)(this.o.socketPath);
      const stop = () => done({ ok: false, error: 'Stopped' });
      if (o.signal?.aborted) return stop();
      o.signal?.addEventListener('abort', stop, { once: true });
      let buf = '';
      sock.setEncoding('utf8');
      sock.on('connect', () => sock.write(`${JSON.stringify(req)}\n`));
      sock.on('data', (chunk: string) => {
        buf += chunk;
        let nl: number;
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line) continue;
          let m: NodeRelayLine;
          try {
            m = JSON.parse(line) as NodeRelayLine;
          } catch {
            continue;
          }
          if ('event' in m) {
            if (m.event.kind === 'text') text += m.event.text;
            o.onEvent(m.event);
          } else if ('status' in m) o.onEvent({ kind: 'status', text: m.status });
          else if ('result' in m) done({ ...m.result, text: m.result.text || text });
        }
      });
      sock.on('error', (e: NodeJS.ErrnoException) => done({ ok: false, error: e.code === 'ENOENT' || e.code === 'ECONNREFUSED' ? 'FBRX Virtual is not passing chats to AI Nodes (it is not running, or too old)' : `The chat relay to AI Nodes failed (${e.message})` }));
      sock.on('close', () => done({ ok: false, error: text ? 'The AI Node stopped answering partway' : 'The AI Node did not answer' }));
    });
  }
}
