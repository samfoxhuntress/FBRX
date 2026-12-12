import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { ASSIST_MODES, ASSIST_PRIORITIES, ASSIST_TOOLS, ATTACHMENT_MAX_BYTES, ATTACHMENTS_PER_MESSAGE, isCidr, MESH_TRAFFIC_CLASSES, SERVER_AGENT_ID, type ApprovalRequest, type ConversationSummary, type MeshNetworkStatus, type MeshTrafficClass, type EffectiveSettings, type MeshStatus, type SecretMeta, type SystemStatus, type VirtualRole } from '@fbrx/shared';
import { allows } from '../auth';
import { audited, need, type VirtualContext } from '../context';
import { badRequest, forbidden } from '../errors';

/**
 * The server's own FBRX core, through FBRX Virtual: its AI provider, FBRX Mesh and Mesh Assist. The core trusts this
 * console as the person at the computer, so every method is listed here with the role it needs, and the arguments
 * of the ones that change things are narrowed to what the Mesh & AI page does.
 */
interface Rule {
  role: VirtualRole;
  /** Checks or narrows the arguments (throws to refuse). */
  params?: (params: unknown, run: Runner, role: VirtualRole) => unknown | Promise<unknown>;
  /** Trims the answer to what this console shows. */
  result?: (result: unknown, role: VirtualRole) => unknown;
}

type Runner = <T>(method: string, params?: unknown) => Promise<T>;

const ROLE_NAME = z.string().regex(/^[a-z][a-z0-9-]{0,31}$/);
/** The largest attachment, as base64. */
const ATTACHMENT_BASE64 = Math.ceil((ATTACHMENT_MAX_BYTES * 4) / 3) + 16;
const MODEL_ID = z.string().regex(/^[a-z0-9][a-z0-9._-]{0,99}$/);
const AssistPatch = z
  .object({
    request: z.enum(ASSIST_MODES),
    onStepLimit: z.boolean(),
    onProviderError: z.boolean(),
    agentMayConsult: z.boolean(),
    offer: z.enum(ASSIST_MODES),
    tools: z.enum(ASSIST_TOOLS),
    maxConcurrent: z.number().int().min(1).max(8),
    maxSteps: z.number().int().min(1).max(100),
    priority: z.enum(ASSIST_PRIORITIES),
    allowPreempt: z.boolean(),
    roles: z.array(ROLE_NAME).max(16),
    controller: z.boolean(),
  })
  .partial()
  .strict();
const Provider = z
  .object({
    id: z.string().min(1).max(64).regex(/^[a-z0-9][a-z0-9-_]*$/),
    type: z.enum(['local-runtime', 'ollama', 'openai-compatible', 'openai', 'anthropic']),
    name: z.string().min(1).max(120),
    enabled: z.boolean(),
    baseUrl: z.string().url().optional(),
    apiKeySecret: z.string().regex(/^[A-Za-z0-9_.-]{1,80}$/).optional(),
    defaultModel: z.string().max(200).optional(),
    cloud: z.boolean(),
  })
  .strict();
const NetworkPatch = z
  .object({
    preferMesh: z.boolean(),
    subnets: z.array(z.string().refine(isCidr, 'Enter a network like 10.20.0.0/24')).max(8),
    trafficClass: z.enum(MESH_TRAFFIC_CLASSES),
    jumbo: z.boolean(),
  })
  .partial()
  .strict();
const SettingsPatch = z
  .object({
    ai: z.object({ defaultProvider: z.string().max(64), defaultModel: z.string().max(200), agentName: z.string().min(1).max(40), providers: z.array(Provider).max(32) }).partial().strict(),
    mesh: z.object({ incoming: z.enum(['ask', 'allow', 'deny']), assist: AssistPatch, network: NetworkPatch }).partial().strict(),
    // The built-in model's context window: 0 is Auto.
    runtime: z.object({ contextSize: z.number().int().refine((n) => n === 0 || (n >= 2048 && n <= 262144), 'Auto (0), or 2,048 to 262,144 tokens') }).strict(),
  })
  .partial()
  .strict();

function settingsView(r: unknown) {
  const e = r as EffectiveSettings;
  const s = e.settings;
  return {
    settings: {
      general: { deviceName: s.general.deviceName },
      ai: { defaultProvider: s.ai.defaultProvider, defaultModel: s.ai.defaultModel, agentName: s.ai.agentName, providers: s.ai.providers },
      mesh: s.mesh,
      runtime: { contextSize: s.runtime.contextSize },
    },
    locked: e.locked,
  };
}

function statusView(r: unknown) {
  const s = r as SystemStatus;
  return { product: s.product, version: s.version, hostname: s.hostname, deviceName: s.deviceName, startedAt: s.startedAt, pendingApprovals: s.pendingApprovals, activeRuns: s.activeRuns, aiHalt: s.aiHalt ?? null, vault: { state: s.vault.state } };
}

const RULES: Record<string, Rule> = {
  'system.status': { role: 'viewer', result: statusView },
  'settings.get': { role: 'viewer', result: settingsView },
  'ai.providers': { role: 'viewer' },
  // Pairing codes let a computer join: administrators only.
  'mesh.status': { role: 'viewer', result: (r, role) => (allows(role, 'admin') ? r : { ...(r as MeshStatus), pairing: null }) },
  'mesh.assist.helpers': { role: 'viewer' },
  'mesh.network.test': { role: 'operator', params: (p) => z.object({ peerId: z.string().max(80).optional() }).strict().parse(p) },
  'mesh.assist.sessions': { role: 'viewer' },
  'approvals.list': { role: 'viewer' },

  'mesh.assist.send': {
    role: 'operator',
    params: (p) =>
      z
        .object({ peerIds: z.union([z.literal('any'), z.array(z.string().max(80)).min(1).max(32)]), goal: z.string().min(1).max(20000), priority: z.enum(ASSIST_PRIORITIES).optional(), tools: z.enum(ASSIST_TOOLS).optional() })
        .strict()
        .parse(p),
  },
  'mesh.assist.followUp': { role: 'operator', params: (p) => z.object({ sessionId: z.string().max(80), text: z.string().min(1).max(20000) }).strict().parse(p) },
  'mesh.assist.cancel': { role: 'operator', params: (p) => z.object({ sessionId: z.string().max(80) }).strict().parse(p) },
  // The work queue: everyone sees it; operators run a request next, change its priority or cancel it; administrators
  // pause it and read the log of who asked what.
  'mesh.assist.queue': { role: 'viewer' },
  'mesh.assist.manage': {
    role: 'operator',
    params: (p) => z.object({ sessionId: z.string().max(80), action: z.enum(['cancel', 'front', 'priority']), priority: z.enum(ASSIST_PRIORITIES).optional() }).strict().parse(p),
  },
  'mesh.assist.pause': { role: 'admin', params: (p) => z.object({ paused: z.boolean() }).strict().parse(p) },
  'mesh.assist.log': {
    role: 'admin',
    params: (p) =>
      z
        .object({
          direction: z.enum(['in', 'out']).optional(),
          status: z.enum(['waiting-approval', 'queued', 'running', 'done', 'denied', 'error', 'cancelled']).optional(),
          peerId: z.string().max(128).optional(),
          person: z.string().max(400).optional(),
          text: z.string().max(200).optional(),
          limit: z.number().int().min(1).max(500).optional(),
        })
        .strict()
        .parse(p),
  },
  'mesh.assist.tally': { role: 'admin', params: (p) => z.object({ by: z.enum(['device', 'person']), direction: z.enum(['in', 'out']).optional() }).strict().parse(p) },
  // Operators answer Mesh Assist's own questions ("Help <computer>?"); everything else waits for an administrator.
  'approvals.resolve': {
    role: 'operator',
    params: async (p, run, role) => {
      const a = z.object({ id: z.string().max(80), decision: z.enum(['approve', 'deny']), remember: z.boolean().optional() }).strict().parse(p);
      if (!allows(role, 'admin')) {
        const pending = (await run<ApprovalRequest[]>('approvals.list')).find((x) => x.id === a.id);
        if (pending && pending.tool !== 'mesh.assist') throw forbidden('Only administrators answer this one');
        if (a.remember) throw forbidden('Only administrators make a standing rule');
      }
      return a;
    },
  },

  // Fabrix in the console: operators talk with this server's agent (it follows this server's policy, and anything it
  // wants to do that needs a yes waits for an administrator); administrators also delete chats.
  'ai.conversations.list': { role: 'operator' },
  'ai.conversations.get': { role: 'operator', params: (p) => z.object({ id: z.string().max(80) }).strict().parse(p) },
  'ai.conversations.delete': { role: 'admin', params: (p) => z.object({ id: z.string().max(80) }).strict().parse(p) },
  'ai.chat': {
    role: 'operator',
    params: (p) =>
      z.object({ conversationId: z.string().max(80).optional(), message: z.string().min(1).max(20000), offline: z.boolean().optional(), attachments: z.array(z.string().max(64)).max(ATTACHMENTS_PER_MESSAGE).optional(), agent: z.string().regex(SERVER_AGENT_ID).optional() }).strict().parse(p),
  },
  // Files for a chat (read on the server), and the ones it made, shown and downloaded here.
  'ai.attachments.add': { role: 'operator', params: (p) => z.object({ name: z.string().min(1).max(260), data: z.string().max(ATTACHMENT_BASE64), mime: z.string().max(120).optional() }).strict().parse(p) },
  'ai.attachments.remove': { role: 'operator', params: (p) => z.object({ id: z.string().max(64) }).strict().parse(p) },
  'ai.attachments.read': { role: 'operator', params: (p) => z.object({ id: z.string().max(64) }).strict().parse(p) },
  'ai.files.preview': { role: 'operator', params: (p) => z.object({ path: z.string().max(1000) }).strict().parse(p) },
  'ai.files.read': { role: 'operator', params: (p) => z.object({ path: z.string().max(1000) }).strict().parse(p) },
  'ai.cancel': { role: 'operator', params: (p) => z.object({ runId: z.string().max(80) }).strict().parse(p) },
  // The server's AI getting itself ready (the best model it runs well, on the ai role's first start).
  'ai.starter': { role: 'viewer' },
  'ai.prepareStarter': { role: 'admin' },

  'ai.models': { role: 'admin', params: (p) => z.object({ providerId: z.string().max(64) }).strict().parse(p) },
  'settings.update': { role: 'admin', params: (p) => ({ patch: z.object({ patch: SettingsPatch }).strict().parse(p).patch }), result: settingsView },
  // Which provider keys are saved (names and dates, never values).
  'vault.list': {
    role: 'admin',
    result: (r) => (r as SecretMeta[]).filter((s) => s.kind === 'api-key').map((s) => ({ name: s.name, kind: s.kind, updatedAt: s.updatedAt })),
  },
  // Only an AI provider's key, under the name that provider is set to read.
  'vault.set': {
    role: 'admin',
    params: async (p, run) => {
      const a = z.object({ name: z.string().max(80), value: z.string().min(1).max(4000) }).strict().parse(p);
      const s = (await run<EffectiveSettings>('settings.get')).settings;
      if (!s.ai.providers.some((x) => x.apiKeySecret === a.name)) throw badRequest(`${a.name} is not an AI provider's key`);
      return { name: a.name, value: a.value, kind: 'api-key', description: 'AI provider key (set from FBRX Virtual)' };
    },
  },
  // Models on this server (the built-in llama.cpp runtime): anyone looks, operators start and stop it, administrators
  // download, delete and choose (they decide what fills the disk and what this server's AI is).
  'runtime.status': { role: 'viewer' },
  'runtime.hardware': { role: 'viewer' },
  'runtime.catalog': { role: 'viewer' },
  'runtime.installed': { role: 'viewer' },
  'runtime.downloads': { role: 'viewer' },
  'runtime.logs': { role: 'operator' },
  'runtime.start': { role: 'operator' },
  'runtime.stop': { role: 'operator' },
  'runtime.installRuntime': { role: 'admin' },
  'runtime.download': { role: 'admin', params: (p) => z.object({ modelId: MODEL_ID }).strict().parse(p) },
  // A model from Hugging Face joins the list (owner/name, optionally :QUANT, or its address).
  'runtime.addModel': { role: 'admin', params: (p) => z.object({ source: z.string().min(3).max(300), name: z.string().min(1).max(80).optional() }).strict().parse(p) },
  'runtime.cancelDownload': { role: 'admin', params: (p) => z.object({ modelId: MODEL_ID }).strict().parse(p) },
  'runtime.redownload': { role: 'admin', params: (p) => z.object({ modelId: MODEL_ID }).strict().parse(p) },
  'runtime.deleteModel': { role: 'admin', params: (p) => z.object({ modelId: MODEL_ID }).strict().parse(p) },
  'runtime.useModel': { role: 'admin', params: (p) => z.object({ modelId: MODEL_ID }).strict().parse(p) },
  'mesh.setEnabled': { role: 'admin', params: (p) => z.object({ enabled: z.boolean() }).strict().parse(p) },
  'mesh.rename': { role: 'admin', params: (p) => z.object({ name: z.string().min(1).max(120) }).strict().parse(p) },
  'mesh.startPairing': { role: 'admin' },
  'mesh.cancelPairing': { role: 'admin' },
  'mesh.pair': { role: 'admin', params: (p) => z.object({ code: z.string().min(1).max(40), host: z.string().min(1).max(260) }).strict().parse(p) },
  'mesh.removeDevice': { role: 'admin', params: (p) => z.object({ id: z.string().max(80) }).strict().parse(p) },
  'mesh.setPermissions': {
    role: 'admin',
    params: (p) => z.object({ id: z.string().max(80), permissions: z.partialRecord(z.enum(['status', 'chat', 'ask', 'approve', 'workspace', 'alerts', 'control', 'assist', 'command']), z.boolean()) }).strict().parse(p),
  },
};

const READS = new Set([
  'system.status',
  'settings.get',
  'ai.providers',
  'mesh.status',
  'mesh.assist.helpers',
  'mesh.assist.sessions',
  'mesh.assist.queue',
  'mesh.assist.log',
  'mesh.assist.tally',
  'approvals.list',
  'ai.conversations.list',
  'ai.conversations.get',
  'ai.attachments.read',
  'ai.files.preview',
  'ai.files.read',
  'ai.starter',
  'vault.list',
  'ai.models',
  'mesh.network.test',
  'runtime.status',
  'runtime.hardware',
  'runtime.catalog',
  'runtime.installed',
  'runtime.downloads',
  'runtime.logs',
]);

function target(method: string, p: Record<string, unknown>): string | null {
  if (method === 'vault.set') return String(p.name);
  if (method === 'mesh.assist.send') return Array.isArray(p.peerIds) ? p.peerIds.join(', ') : 'best helper';
  if (method === 'settings.update') return Object.keys((p.patch as object) ?? {}).join(', ');
  if (method === 'runtime.addModel') return String(p.source);
  if (method === 'ai.chat') return (p.conversationId as string | undefined) ?? 'new chat';
  for (const k of ['sessionId', 'id', 'runId', 'host', 'name', 'modelId']) if (typeof p[k] === 'string') return p[k] as string;
  return null;
}

/** What the audit log keeps of the arguments (never a key, and of what someone asked only how long it was). */
function details(method: string, p: Record<string, unknown>): unknown {
  if (method === 'vault.set') return { name: p.name };
  if (method === 'mesh.assist.send' || method === 'mesh.assist.followUp') return { ...p, goal: undefined, text: undefined, length: String(p.goal ?? p.text ?? '').length };
  if (method === 'ai.chat') return { conversationId: p.conversationId, offline: p.offline, length: String(p.message ?? '').length, attachments: (p.attachments as unknown[] | undefined)?.length };
  if (method === 'ai.attachments.add') return { name: p.name, mime: p.mime, bytes: Math.floor((String(p.data ?? '').length * 3) / 4) };
  return p;
}

export async function coreRoutes(app: FastifyInstance, ctx: VirtualContext) {
  const actor = (req: FastifyRequest) => req.user?.username ?? 'admin';

  app.get('/v1/core', async (req) => {
    const user = need(req, 'viewer');
    return { ...(await ctx.core.state()), role: user.role };
  });

  // A call may carry an attached file (as base64).
  app.post('/v1/core/call', { bodyLimit: ATTACHMENT_BASE64 + 1024 * 1024 }, async (req) => {
    const user = need(req, 'viewer');
    const { method, params } = z.object({ method: z.string().max(80), params: z.unknown().optional() }).parse(req.body);
    const rule = RULES[method];
    if (!rule) throw forbidden(`This console does not call ${method}`);
    need(req, rule.role);
    const run: Runner = (m, p) => ctx.core.call(m, p ?? {}, actor(req));
    let args = rule.params ? await rule.params(params ?? {}, run, user.role) : {};
    // The agent this person chats with (AI → Agents): the one they chose, if they may have it here, else their first.
    if (method === 'ai.chat') args = ctx.agents.forChat(args as { agent?: string }, user.username, user.role, 'console');
    // A chat started on the Fabrix page is that person's own: the console neither lists nor opens it.
    const chat = (args as { id?: unknown; conversationId?: unknown }).conversationId ?? (method.startsWith('ai.conversations.') ? (args as { id?: unknown }).id : undefined);
    if (typeof chat === 'string' && ctx.fabrixWeb.isPageChat(chat)) throw forbidden('That chat is someone’s own, on the Fabrix page');
    const call = async () => {
      const out = await ctx.core.call(method, args, actor(req), method === 'mesh.pair' ? 90_000 : 60_000);
      if (method === 'ai.conversations.list') {
        const page = ctx.fabrixWeb.pageChats();
        return (out as ConversationSummary[]).filter((c) => !page.has(c.id));
      }
      return rule.result ? rule.result(out, user.role) : out;
    };
    const result = READS.has(method) ? await call() : await audited(ctx, req, `core.${method}`, target(method, args as Record<string, unknown>), call, details(method, args as Record<string, unknown>));
    // A new priority class for mesh traffic: the server's own marking follows it.
    const cls = (args as { patch?: { mesh?: { network?: { trafficClass?: MeshTrafficClass } } } }).patch?.mesh?.network?.trafficClass;
    const mark = ctx.meshMark.wanted();
    if (method === 'settings.update' && cls && mark && cls !== mark.trafficClass) await ctx.meshMark.apply(mark.port, cls).catch((e) => req.log.warn(`Mesh marking not updated: ${(e as Error).message}`));
    return { result };
  });

  /** Prefer Mesh on this server: the core's view, with the marking FBRX Virtual does as root. */
  app.get('/v1/core/network', async (req) => {
    need(req, 'viewer');
    const st = await ctx.core.call<MeshNetworkStatus>('mesh.network.status', {}, actor(req));
    const applied = await ctx.meshMark.applied();
    return {
      ...st,
      qos: { method: 'nftables', applied, canApply: true, detail: 'FBRX Virtual marks this server’s mesh traffic (nftables) and puts the marking back after every restart.', script: null },
      warnings: st.warnings.filter((w) => !/not marked/.test(w)).concat(st.preferMesh && applied === false ? ['This server does not mark its mesh traffic yet.'] : []),
    };
  });

  app.post('/v1/core/network/mark', async (req) => {
    need(req, 'admin');
    const { remove } = z.object({ remove: z.boolean().default(false) }).parse(req.body ?? {});
    const s = (await ctx.core.call<EffectiveSettings>('settings.get', {}, actor(req))).settings.mesh;
    await audited(ctx, req, remove ? 'mesh.mark.remove' : 'mesh.mark', remove ? null : `TCP ${s.port} → ${s.network.trafficClass}`, () => (remove ? ctx.meshMark.remove() : ctx.meshMark.apply(s.port, s.network.trafficClass)));
    return { applied: await ctx.meshMark.applied() };
  });
}
