import { execFileSync } from 'node:child_process';
import { chmodSync, chownSync, mkdirSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { dirname } from 'node:path';
import { z } from 'zod';
import { SERVER_AGENT_ID, type NodeRelayLine, type NodeRelayRequest } from '@fbrx/shared';
import { errorMessage } from './errors';

const RequestSchema = z.object({
  agent: z.string().regex(SERVER_AGENT_ID),
  conversationId: z.string().min(1).max(64),
  prompt: z.string().min(1).max(100_000),
  sessionId: z.string().max(64).nullable(),
  actor: z.string().min(1).max(200),
});

/**
 * The chat relay to AI Nodes, this server's side (2.8.0): the socket the core passes node agents' chats to. Only root
 * and the core's account (by its group) may open it. One request line in; lines back as the node answers (ask).
 */
export class NodeRelayServer {
  private server: Server | null = null;

  constructor(
    private readonly o: {
      path: string;
      /** The group that may connect (the core's account); null: root alone (development and tests). */
      group: string | null;
      ask: (req: NodeRelayRequest, send: (l: NodeRelayLine) => void, signal: AbortSignal) => Promise<void>;
      log?: (msg: string) => void;
    },
  ) {}

  async listen(): Promise<void> {
    if (this.server) return;
    mkdirSync(dirname(this.o.path), { recursive: true });
    rmSync(this.o.path, { force: true });
    const server = createServer((sock) => {
      const hangUp = new AbortController();
      sock.on('close', () => hangUp.abort());
      sock.on('error', () => undefined);
      sock.setEncoding('utf8');
      let buf = '';
      let asked = false;
      const send = (l: NodeRelayLine) => {
        if (!sock.destroyed) sock.write(`${JSON.stringify(l)}\n`);
      };
      sock.on('data', (chunk: string) => {
        if (asked) return;
        buf += chunk;
        if (buf.length > 512 * 1024) return sock.destroy();
        const nl = buf.indexOf('\n');
        if (nl < 0) return;
        asked = true;
        let req: NodeRelayRequest;
        try {
          req = RequestSchema.parse(JSON.parse(buf.slice(0, nl)));
        } catch {
          send({ result: { ok: false, text: '', sessionId: null, model: null, error: 'The request to the AI Node relay was not understood', tokens: { input: 0, output: 0 } } });
          return sock.end();
        }
        this.o
          .ask(req, send, hangUp.signal)
          .catch((e) => {
            this.o.log?.(`AI Node relay: ${errorMessage(e)}`);
            send({ result: { ok: false, text: '', sessionId: req.sessionId, model: null, error: errorMessage(e), tokens: { input: 0, output: 0 } } });
          })
          .finally(() => sock.end());
      });
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(this.o.path, () => resolve());
    });
    this.server = server;
    chmodSync(this.o.path, 0o660);
    if (this.o.group) {
      // Without the AI role there is no core account: the socket stays root's alone.
      try {
        const gid = Number(execFileSync('getent', ['group', this.o.group], { encoding: 'utf8' }).split(':')[2]);
        if (Number.isInteger(gid)) chownSync(this.o.path, 0, gid);
      } catch {
        this.o.log?.(`No ${this.o.group} group on this server: the chat relay to AI Nodes is root's alone`);
      }
    }
  }

  close(): Promise<void> {
    const s = this.server;
    this.server = null;
    return s ? new Promise((r) => s.close(() => r())) : Promise.resolve();
  }
}
