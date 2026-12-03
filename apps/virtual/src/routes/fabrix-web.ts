import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { audited, need, type VirtualContext } from '../context';

/**
 * Fabrix on your network, in the console: where phones open the page (with a QR code), who is signed in on it, and
 * for administrators turning it on, its port, and letting the gate's networks reach it.
 */
export async function fabrixWebRoutes(app: FastifyInstance, ctx: VirtualContext) {
  app.get('/v1/fabrix-web', async (req) => {
    const user = need(req, 'viewer');
    const st = await ctx.fabrixWeb.status();
    // Who signed in where is for administrators.
    return user.role === 'admin' ? st : { ...st, sessions: [] };
  });

  app.put('/v1/fabrix-web', async (req) => {
    need(req, 'admin');
    const body = z.object({ enabled: z.boolean().optional(), port: z.number().int().optional(), name: z.string().max(40).optional() }).strict().parse(req.body);
    const target = body.enabled === false ? 'off' : `port ${body.port ?? ctx.fabrixWeb.settings().port}`;
    await audited(ctx, req, 'fabrixweb.update', target, () => ctx.fabrixWeb.update(body), body);
    return ctx.fabrixWeb.status();
  });

  /** On a gate: the rules that let each network reach the page, and its name, added to what is being edited. */
  app.post('/v1/fabrix-web/gate', async (req) => {
    const user = need(req, 'admin');
    return audited(ctx, req, 'fabrixweb.gate.open', null, () => ctx.fabrixWeb.openGate(user.username));
  });

  app.delete<{ Params: { id: string } }>('/v1/fabrix-web/sessions/:id', async (req) => {
    need(req, 'admin');
    await audited(ctx, req, 'fabrixweb.signout', req.params.id, () => ctx.fabrixWeb.endSession(req.params.id));
    return { ok: true };
  });
}
