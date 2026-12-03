import { existsSync } from 'node:fs';
import { createServer as createHttpServer, type Server } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { hostname } from 'node:os';
import { join } from 'node:path';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import { z, ZodError } from 'zod';
import {
  ATTACHMENTS_PER_MESSAGE,
  FABRIX_WEB_SESSION_DAYS,
  type ApprovalRequest,
  type AttachmentInfo,
  type ConversationSummary,
  type EffectiveSettings,
  type FabrixWebChat,
  type FabrixWebHello,
  type FabrixWebThread,
  type OpenConversation,
  type StarterAiStatus,
} from '@fbrx/shared';
import type { VirtualContext } from '../context';
import { VirtualError, badRequest, forbidden, notFound, unauthorized, unavailable } from '../errors';
import type { TlsMaterial } from '../tls';
import { limitsFor, type FabrixWeb, type PagePerson } from './service';

const COOKIE = 'fbrx_fabrix';
/** A picture or a file from a phone: smaller than the console's, which phones rarely need more than. */
const ATTACHMENT_BYTES = 12 * 1024 * 1024;
const ATTACHMENT_BASE64 = Math.ceil((ATTACHMENT_BYTES * 4) / 3) + 16;

declare module 'fastify' {
  interface FastifyRequest {
    page: PagePerson | null;
  }
}

/** What a question is about, in a line or two: the command it would run, or what it was given. */
export function detailOf(input: unknown): string | null {
  if (input === null || input === undefined) return null;
  const o = typeof input === 'object' ? (input as Record<string, unknown>) : null;
  const main = o && ['command', 'path', 'url', 'name', 'id'].map((k) => o[k]).find((v) => typeof v === 'string');
  const text = typeof main === 'string' ? main : JSON.stringify(input);
  return text.length > 400 ? `${text.slice(0, 400)}…` : text;
}

function cookie(req: FastifyRequest): string | null {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === COOKIE) return decodeURIComponent(v.join('='));
  }
  return null;
}

/**
 * The Fabrix page's own server, on its own port: the page (built with the console, as fabrix.html) and what it calls.
 * The page signs in with a cookie only it can read, and every call checks that the person still may use Fabrix.
 */
export async function buildFabrixWebServer(ctx: VirtualContext, web: FabrixWeb, tls: TlsMaterial | null): Promise<FastifyInstance> {
  const app = Fastify({
    logger: false,
    trustProxy: ctx.config.trustProxy,
    bodyLimit: ATTACHMENT_BASE64 + 64 * 1024,
    serverFactory: (h) => (tls ? createHttpsServer({ key: tls.key, cert: tls.cert }, h) : createHttpServer(h)) as Server,
  }) as unknown as FastifyInstance;
  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
        fontSrc: ["'self'", 'https://fonts.gstatic.com', 'data:'],
        imgSrc: ["'self'", 'data:', 'blob:'],
        connectSrc: ["'self'"],
        frameAncestors: ["'none'"],
        formAction: ["'self'"],
      },
    },
    crossOriginEmbedderPolicy: false,
  });
  await app.register(rateLimit, { max: 600, timeWindow: '1 minute' });

  const actor = (p: PagePerson) => `${p.username}@fabrix`;
  const core = <T>(p: PagePerson, method: string, params: unknown = {}) => ctx.core.call<T>(method, params, actor(p));
  // What each person attached, until they send it (an id alone never lets someone use another's file).
  const attached = new Map<string, { userId: string; at: number }>();

  app.decorateRequest('page', null);
  app.addHook('onRequest', async (req) => {
    req.page = web.session(cookie(req));
    // Calls come from the page itself: a request another site makes the browser send is refused.
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.url.startsWith('/api/')) {
      const origin = req.headers.origin;
      if (origin && origin !== 'null') {
        let host: string | null = null;
        try {
          host = new URL(origin).host;
        } catch {
          /* not a web address */
        }
        if (host !== req.headers.host) throw forbidden('That request did not come from this page');
      }
    }
  });
  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof ZodError) return reply.status(400).send({ error: { message: err.issues.map((i) => i.message).join('; ') } });
    if (err instanceof VirtualError) return reply.status(err.status).send({ error: { message: err.message } });
    const status = (err as { statusCode?: number }).statusCode ?? 500;
    if (status >= 500) ctx.log.error({ err }, 'Fabrix on your network');
    return reply.status(status).send({ error: { message: status === 429 ? 'Too many tries: wait a minute' : status >= 500 ? 'Something went wrong on the server' : (err as Error).message } });
  });

  const me = (req: FastifyRequest): PagePerson => {
    if (!req.page) throw unauthorized('Sign in first');
    return req.page;
  };
  const mine = (p: PagePerson, id: string) => {
    if (!web.owns(p.userId, id)) throw notFound('That chat is not one of yours');
  };
  const setCookie = (reply: FastifyReply, value: string, maxAge: number) =>
    reply.header('set-cookie', `${COOKIE}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${tls ? '; Secure' : ''}`);

  // ---------------------------------------------------------------------------------------------- the page

  const dir = ctx.config.consoleDir;
  const built = !!dir && existsSync(join(dir, 'fabrix.html'));
  if (built) {
    await app.register(fastifyStatic, { root: dir!, serve: false });
    app.get('/', async (_req, reply) => reply.header('cache-control', 'no-cache').sendFile('fabrix.html'));
    for (const f of ['fabrix.webmanifest', 'fabrix-icon.svg', 'fabrix-icon.png']) app.get(`/${f}`, async (_req, reply) => reply.sendFile(f));
    app.get<{ Params: { '*': string } }>('/assets/*', async (req, reply) => {
      const file = req.params['*'];
      if (!/^[\w.-]+$/.test(file)) throw notFound('Not found');
      return reply.header('cache-control', 'public, max-age=31536000, immutable').sendFile(`assets/${file}`);
    });
  } else {
    app.get('/', async () => ({ product: 'Fabrix on your network', page: 'not bundled (build apps/virtual-console)' }));
  }

  // ---------------------------------------------------------------------------------------------- signing in

  app.get('/api/hello', async (req): Promise<FabrixWebHello> => {
    const state = await ctx.core.state();
    let name = 'Fabrix';
    let note: string | null = null;
    if (state.running) {
      try {
        name = (await ctx.core.call<EffectiveSettings>('settings.get', {}, 'fabrix-page')).settings.ai.agentName || name;
        const starter = await ctx.core.call<StarterAiStatus>('ai.starter', {}, 'fabrix-page');
        if (starter.state === 'preparing') note = `${name} is getting ready (${starter.modelName || 'its model'}): it answers in a few minutes.`;
        else if (starter.state === 'failed' || starter.state === 'idle') note = `${name} has no model yet: an administrator picks one in the server's console.`;
      } catch {
        /* the name stays Fabrix */
      }
    } else {
      note = state.installed ? `${name} is not answering right now: try again in a minute.` : `This server has no AI yet: an administrator adds it (the ai role).`;
    }
    const p = req.page;
    return { name, server: hostname(), me: p && { username: p.username, fullName: p.fullName, access: p.access, approves: p.approves }, ready: state.running, note };
  });

  app.post('/api/sign-in', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req, reply) => {
    const body = z.object({ username: z.string().min(1).max(64), password: z.string().min(1).max(200) }).parse(req.body);
    try {
      const { token, person } = await web.signIn(body.username, body.password, req.headers['user-agent'], req.ip);
      ctx.audit.record(person.username, 'fabrix.signin', null, 'success', { ip: req.ip });
      setCookie(reply, token, FABRIX_WEB_SESSION_DAYS * 86400);
      return { me: { username: person.username, fullName: person.fullName, access: person.access, approves: person.approves } };
    } catch (e) {
      ctx.audit.record(body.username, 'fabrix.signin', null, 'failure', { ip: req.ip });
      throw e;
    }
  });

  app.post('/api/sign-out', async (req, reply) => {
    web.signOut(cookie(req));
    setCookie(reply, '', 0);
    return { ok: true };
  });

  // ---------------------------------------------------------------------------------------------- chats

  app.get('/api/chats', async (req): Promise<{ chats: FabrixWebChat[] }> => {
    const p = me(req);
    const ids = web.chatsOf(p.userId);
    if (!ids.size) return { chats: [] };
    const all = await core<ConversationSummary[]>(p, 'ai.conversations.list');
    return { chats: all.filter((c) => ids.has(c.id)).map((c) => ({ id: c.id, title: c.title, updatedAt: c.updatedAt, messageCount: c.messageCount })) };
  });

  app.get<{ Params: { id: string } }>('/api/chats/:id', async (req): Promise<FabrixWebThread> => {
    const p = me(req);
    mine(p, req.params.id);
    const c = await core<OpenConversation>(p, 'ai.conversations.get', { id: req.params.id });
    const waiting = c.run ? (await core<ApprovalRequest[]>(p, 'approvals.list')).filter((a) => a.runId === c.run!.runId) : [];
    return {
      id: c.id,
      title: c.title,
      messages: c.messages
        .filter((m): m is typeof m & { role: 'user' | 'assistant' } => m.role === 'user' || m.role === 'assistant')
        .filter((m) => m.role === 'user' || m.content || m.toolCalls?.length)
        .map((m) => ({ id: m.id, role: m.role, text: m.content, createdAt: m.createdAt, files: (m.attachments ?? []).map((a) => a.name), steps: (m.toolCalls ?? []).map((t) => ({ name: t.name, status: t.status })) })),
      run: c.run ? { runId: c.run.runId, step: c.run.steps.at(-1)?.detail ?? null, reply: c.run.reply?.text ?? '' } : null,
      waiting: waiting.map((a) => ({ id: a.id, title: a.toolTitle, risk: a.risk, reason: a.reason, detail: detailOf(a.input) })),
    };
  });

  app.post('/api/chats', async (req) => {
    const p = me(req);
    const body = z
      .object({ conversationId: z.string().max(80).optional(), message: z.string().max(20000), online: z.boolean().optional(), attachments: z.array(z.string().max(64)).max(ATTACHMENTS_PER_MESSAGE).optional() })
      .parse(req.body);
    if (!body.message.trim() && !body.attachments?.length) throw badRequest('Write something first');
    if (body.conversationId) mine(p, body.conversationId);
    for (const id of body.attachments ?? []) if (attached.get(id)?.userId !== p.userId) throw badRequest('Attach that file again');
    const limits = limitsFor(p.access);
    const r = await core<{ runId: string; conversationId: string; limits?: unknown }>(p, 'ai.chat', {
      message: body.message,
      ...(body.conversationId ? { conversationId: body.conversationId } : { offline: p.access === 'answers' || !body.online }),
      ...(body.attachments?.length ? { attachments: body.attachments } : {}),
      ...(limits ? { limits } : {}),
      // Hermes Agent answers here too when the server has it and this person may have it on a phone.
      ...(ctx.hermes.allows(p.username, p.approves ? 'admin' : p.access === 'all' ? 'operator' : 'viewer', 'phones') ? { hermes: true } : {}),
    });
    // A core from before limits would have given this run everything: stopped at once.
    if (limits && !r.limits) {
      await core(p, 'ai.cancel', { runId: r.runId }).catch(() => undefined);
      throw unavailable('This server’s AI is older than its console: an administrator updates FBRX Server');
    }
    if (!body.conversationId) web.remember(p.userId, r.conversationId);
    for (const id of body.attachments ?? []) attached.delete(id);
    ctx.audit.record(p.username, 'fabrix.chat', r.conversationId, 'success', { length: body.message.length, attachments: body.attachments?.length ?? 0, answersOnly: !!limits });
    return { conversationId: r.conversationId, runId: r.runId };
  });

  app.post<{ Params: { id: string } }>('/api/chats/:id/stop', async (req) => {
    const p = me(req);
    mine(p, req.params.id);
    const c = await core<OpenConversation>(p, 'ai.conversations.get', { id: req.params.id });
    if (c.run) await core(p, 'ai.cancel', { runId: c.run.runId });
    return { ok: true };
  });

  app.delete<{ Params: { id: string } }>('/api/chats/:id', async (req) => {
    const p = me(req);
    mine(p, req.params.id);
    await core(p, 'ai.conversations.delete', { id: req.params.id });
    web.forget(req.params.id);
    ctx.audit.record(p.username, 'fabrix.delete', req.params.id);
    return { ok: true };
  });

  // What the AI asks before it acts: administrators answer on the page (only in their own chats); for everyone else
  // it waits for an administrator.
  app.post<{ Params: { id: string } }>('/api/chats/:id/answer', async (req) => {
    const p = me(req);
    mine(p, req.params.id);
    if (!p.approves) throw forbidden('An administrator answers this one');
    const body = z.object({ question: z.string().max(80), yes: z.boolean() }).parse(req.body);
    const c = await core<OpenConversation>(p, 'ai.conversations.get', { id: req.params.id });
    const q = c.run ? (await core<ApprovalRequest[]>(p, 'approvals.list')).find((a) => a.id === body.question && a.runId === c.run!.runId) : undefined;
    if (!q) throw notFound('That question was answered already');
    await core(p, 'approvals.resolve', { id: q.id, decision: body.yes ? 'approve' : 'deny' });
    ctx.audit.record(p.username, 'fabrix.answer', q.tool, 'success', { yes: body.yes, conversationId: req.params.id });
    return { ok: true };
  });

  app.post('/api/attachments', { bodyLimit: ATTACHMENT_BASE64 + 64 * 1024 }, async (req) => {
    const p = me(req);
    const body = z.object({ name: z.string().min(1).max(260), data: z.string().max(ATTACHMENT_BASE64), mime: z.string().max(120).optional() }).parse(req.body);
    const info = await core<AttachmentInfo>(p, 'ai.attachments.add', body);
    const now = Date.now();
    for (const [id, a] of attached) if (now - a.at > 3600_000) attached.delete(id);
    attached.set(info.id, { userId: p.userId, at: now });
    return { id: info.id, name: info.name };
  });

  app.setNotFoundHandler((_req, reply) => reply.status(404).send({ error: { message: 'Not found' } }));
  await app.ready();
  return app;
}
