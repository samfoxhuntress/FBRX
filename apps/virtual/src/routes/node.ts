import { timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { AgentRunSpecSchema, type NodeRelayLine } from '@fbrx/shared';
import { bearer, type VirtualContext } from '../context';
import { unauthorized } from '../errors';
import { nodeChat } from '../node-chat';

const ChatSchema = z.object({ agent: AgentRunSpecSchema, prompt: z.string().min(1).max(100_000), sessionId: z.string().max(64).nullable() });

/**
 * What an AI Node answers its server (the FBRX Server Node, 2.8.0), with the token the server made for it: whether its
 * FBRX is ready, and a chat's answer as it is written. Only on a node; nobody else's token opens these.
 */
export async function nodeRoutes(app: FastifyInstance, ctx: VirtualContext) {
  const self = ctx.config.nodes.self;
  if (!self) return;
  const fromServer = (req: FastifyRequest) => {
    const t = bearer(req);
    if (!t || t.length !== self.token.length || !timingSafeEqual(Buffer.from(t), Buffer.from(self.token))) throw unauthorized('Only this node’s server may ask it');
  };

  app.get('/v1/node/health', async (req) => {
    fromServer(req);
    const core = await ctx.core.state();
    // Ready once its core runs and its agent's app is installed; meanwhile, what it is doing, for the person waiting.
    const app = ctx.nodeApp;
    return { agent: self.agent, version: ctx.version, ready: core.running && (app?.ready() ?? true), app: app?.status() ?? null, doing: app?.doing() ?? null };
  });

  app.post('/v1/node/chat', { bodyLimit: 512 * 1024 }, async (req, reply) => {
    fromServer(req);
    const ask = ChatSchema.parse(req.body);
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store' });
    const hangUp = new AbortController();
    res.on('close', () => {
      if (!res.writableFinished) hangUp.abort();
    });
    const send = (l: NodeRelayLine) => {
      if (!res.writableEnded) res.write(`${JSON.stringify(l)}\n`);
    };
    // No update of its app starts while a chat runs.
    const release = ctx.nodeApp?.hold();
    try {
      await nodeChat({ core: ctx.core, ask, send, signal: hangUp.signal });
    } finally {
      release?.();
    }
    res.end();
  });
}
