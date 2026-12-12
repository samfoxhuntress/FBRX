import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { SERVER_AGENT_ID, ServerAgentSchema, nodeFit } from '@fbrx/shared';
import { audited, need, type VirtualContext } from '../context';
import { badRequest } from '../errors';
import { serverResources } from '../resources';

/**
 * The Agents tab (2.8.0, AI → Agents): this server's named agents, who each is given to and where. Operators see
 * them; administrators make, change, order and remove them.
 */
export async function agentRoutes(app: FastifyInstance, ctx: VirtualContext) {
  app.get('/v1/agents', async (req) => {
    const user = need(req, 'operator');
    return ctx.agents.view(user.username, user.role);
  });

  app.put<{ Params: { id: string } }>('/v1/agents/:id', async (req) => {
    need(req, 'admin');
    const agent = ServerAgentSchema.parse(req.body);
    if (agent.id !== req.params.id) throw badRequest('The agent in the body is not the one in the address');
    // A node bigger than this server could ever give is refused; one that only would not start now is saved.
    if (agent.node) {
      const never = nodeFit(agent.node, await serverResources(ctx)).never;
      if (never) throw badRequest(never);
    }
    const { instructions, ...shown } = agent;
    // A node it no longer has goes, with its disk (its size or preset changed: the next start uses the new one).
    return audited(ctx, req, 'agents.put', agent.id, async () => { const r = await ctx.agents.put(agent); await ctx.aiNodes.reconcile(); return r; }, { ...shown, instructions: instructions.length });
  });

  app.delete<{ Params: { id: string } }>('/v1/agents/:id', async (req) => {
    need(req, 'admin');
    const id = z.string().regex(SERVER_AGENT_ID).parse(req.params.id);
    return audited(ctx, req, 'agents.remove', id, async () => (await ctx.agents.remove(id), await ctx.aiNodes.reconcile(), { ok: true }));
  });

  app.post('/v1/agents/order', async (req) => {
    need(req, 'admin');
    const { ids } = z.object({ ids: z.array(z.string().regex(SERVER_AGENT_ID)).min(1).max(50) }).strict().parse(req.body);
    return audited(ctx, req, 'agents.order', null, async () => (await ctx.agents.order(ids), { ok: true }), { ids });
  });
}
