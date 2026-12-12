import type { FastifyInstance } from 'fastify';
import { need, type VirtualContext } from '../context';

/** Hermes Agent on this server, for the agent editor (AI → Agents): whether its own account (fbrx-hermes) has it. */
export async function hermesRoutes(app: FastifyInstance, ctx: VirtualContext) {
  app.get<{ Querystring: { fresh?: string } }>('/v1/hermes', async (req) => {
    const user = need(req, 'operator');
    return ctx.hermes.view(user.username, req.query.fresh === '1');
  });
}
