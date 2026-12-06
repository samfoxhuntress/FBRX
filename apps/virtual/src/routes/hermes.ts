import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { HermesPolicySchema } from '@fbrx/shared';
import { audited, need, type VirtualContext } from '../context';

/**
 * Hermes Agent on this server, on the console's AI page: whether its own account (fbrx-hermes) has it, where it stands among
 * the agents behind this server's chats, and (administrators) who may have it answer, from the console and from phones.
 */
export async function hermesRoutes(app: FastifyInstance, ctx: VirtualContext) {
  app.get<{ Querystring: { fresh?: string } }>('/v1/hermes', async (req) => {
    const user = need(req, 'operator');
    return ctx.hermes.view(user.username, user.role, req.query.fresh === '1');
  });

  app.put('/v1/hermes', async (req) => {
    const user = need(req, 'admin');
    const body = z
      .object({
        on: z.boolean().optional(),
        first: z.boolean().optional(),
        profile: z.string().regex(/^[A-Za-z0-9._-]{0,64}$/, 'A profile name is letters, digits, dots, dashes and underscores').optional(),
        model: z.string().max(200).optional(),
        policy: HermesPolicySchema.optional(),
      })
      .strict()
      .parse(req.body);
    const target = body.on === false ? 'off' : body.on ? (body.first === false ? 'second' : 'first') : 'settings';
    await audited(ctx, req, 'hermes.update', target, () => ctx.hermes.update(body, user.username), body);
    return ctx.hermes.view(user.username, user.role);
  });
}
