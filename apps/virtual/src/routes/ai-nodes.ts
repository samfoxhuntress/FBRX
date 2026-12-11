import type { FastifyInstance } from 'fastify';
import { WebSocket } from 'ws';
import { z } from 'zod';
import { SERVER_AGENT_ID, type AiNodeDetail } from '@fbrx/shared';
import { allows } from '../auth';
import { audited, need, type VirtualContext } from '../context';
import { conflict, forbidden } from '../errors';
import { nodeSocket } from '../node-link';
import { clampSize } from '../host-terminal';

/**
 * The AI Nodes (2.8.0, Virtual machines → AI Nodes, and each agent's row on AI → Agents): operators see them;
 * administrators start, stop and rebuild them. A Locked node starts only this way. Nobody signs in to a node: people
 * sign in here, and a node's page is open to the agent's people too (its status); its terminal, to administrators,
 * relayed to the node, which records it as it records its own.
 */
export async function aiNodeRoutes(app: FastifyInstance, ctx: VirtualContext) {
  app.get('/v1/ai-nodes', async (req) => {
    need(req, 'operator');
    return ctx.aiNodes.view();
  });

  const id = (p: unknown) => z.object({ id: z.string().regex(SERVER_AGENT_ID) }).parse(p).id;

  app.get('/v1/ai-nodes/:id', async (req): Promise<AiNodeDetail> => {
    const user = need(req, 'viewer');
    const agentId = id(req.params);
    // Operators see every node; anyone else, the nodes of the agents given to them here.
    if (!allows(user.role, 'operator') && !ctx.agents.forPerson(user.username, user.role, 'console').some((a) => a.id === agentId)) throw forbidden('This agent is not given to you');
    const d = await ctx.aiNodes.detail(agentId);
    const backups = ctx.time ? await ctx.time.nodeBackup(agentId).catch(() => null) : null;
    return { ...d, terminal: allows(user.role, 'admin') && d.node.state === 'running', backups };
  });

  // Updates: an administrator installs the newest FBRX Server Node now (a Locked node waits for this), or holds a node.
  app.post('/v1/ai-nodes/:id/install', async (req) => {
    const user = need(req, 'admin');
    const agentId = id(req.params);
    return audited(ctx, req, 'ai-node.install', agentId, async () => (await ctx.aiNodes.install(agentId, { username: user.username }), { ok: true }));
  });

  app.post('/v1/ai-nodes/:id/hold', async (req) => {
    const user = need(req, 'admin');
    const agentId = id(req.params);
    const { hold } = z.object({ hold: z.boolean() }).parse(req.body);
    ctx.aiNodes.hold(agentId, hold, { username: user.username });
    return { ok: true };
  });

  const ticketFor = (agentId: string) => `node-terminal:${agentId}`;

  app.post('/v1/ai-nodes/:id/terminal', async (req) => {
    const user = need(req, 'admin');
    const agentId = id(req.params);
    if (!(await ctx.aiNodes.link(agentId))) throw conflict('The AI Node is not running: start it first');
    return { ticket: ctx.tickets.issue(ticketFor(agentId), user.username), path: `/v1/ai-nodes/${agentId}/terminal/ws` };
  });

  // The node's own shell, relayed: what is typed goes to the node, what it shows comes back, both as they are.
  app.get('/v1/ai-nodes/:id/terminal/ws', { websocket: true }, (socket, req) => {
    const agentId = SERVER_AGENT_ID.test((req.params as { id?: string }).id ?? '') ? (req.params as { id: string }).id : '';
    const q = req.query as { ticket?: string; cols?: string; rows?: string };
    const who = agentId ? ctx.tickets.take(String(q.ticket ?? ''), ticketFor(agentId)) : null;
    if (!who) return socket.close(4401, 'Ask for a new terminal ticket');
    void (async () => {
      const link = await ctx.aiNodes.link(agentId);
      if (!link) return socket.close(4409, 'The AI Node is not running');
      const size = clampSize({ cols: Number(q.cols), rows: Number(q.rows) });
      const up = nodeSocket({ ...link, path: `/v1/node/terminal?cols=${size.cols}&rows=${size.rows}`, actor: who });
      const early: Array<{ data: Buffer; binary: boolean }> = [];
      socket.on('message', (data: Buffer, binary: boolean) => {
        if (up.readyState === WebSocket.OPEN) up.send(data, { binary });
        else if (early.length < 64) early.push({ data, binary });
      });
      up.on('open', () => {
        for (const m of early.splice(0)) up.send(m.data, { binary: m.binary });
        ctx.audit.record(who, 'ai-node.terminal', agentId, 'success', null);
      });
      up.on('message', (data: Buffer, binary: boolean) => {
        if (socket.readyState === WebSocket.OPEN) socket.send(data, { binary });
      });
      up.on('close', (code: number, reason: Buffer) => socket.close(code >= 4000 && code < 5000 ? code : 1000, reason.toString().slice(0, 120) || 'The node ended the session'));
      up.on('error', (e: Error) => socket.close(4502, `The AI Node's terminal could not be reached (${e.message})`.slice(0, 120)));
      socket.on('close', () => up.close());
    })();
  });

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
