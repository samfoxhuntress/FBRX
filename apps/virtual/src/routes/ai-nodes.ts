import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { SERVER_AGENT_ID } from '@fbrx/shared';
import { audited, need, type VirtualContext } from '../context';

/**
 * The AI Nodes (2.8.0, Virtual machines → AI Nodes, and each agent's row on AI → Agents): operators see them;
 * administrators start, stop and rebuild them. A Locked node starts only this way.
 */
export async function aiNodeRoutes(app: FastifyInstance, ctx: VirtualContext) {
  app.get('/v1/ai-nodes', async (req) => {
    need(req, 'operator');
    return ctx.aiNodes.view();
  });

  const id = (p: unknown) => z.object({ id: z.string().regex(SERVER_AGENT_ID) }).parse(p).id;

  app.post('/v1/ai-nodes/:id/start', async (req) => {
    const user = need(req, 'admin');
    const agentId = id(req.params);
    return audited(ctx, req, 'ai-node.start', agentId, async () => (await ctx.aiNodes.start(agentId, { username: user.username, admin: true, from: 'console' }), { ok: true }));
  });

  app.post('/v1/ai-nodes/:id/stop', async (req) => {
    const user = need(req, 'admin');
    const agentId = id(req.params);
    return audited(ctx, req, 'ai-node.stop', agentId, async () => (await ctx.aiNodes.stop(agentId, { username: user.username }), { ok: true }));
  });

  app.post('/v1/ai-nodes/:id/rebuild', async (req) => {
    const user = need(req, 'admin');
    const agentId = id(req.params);
    return audited(ctx, req, 'ai-node.rebuild', agentId, async () => (await ctx.aiNodes.rebuild(agentId, { username: user.username }), { ok: true }));
  });
}
