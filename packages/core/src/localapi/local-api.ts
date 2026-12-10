import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { AGENT_SCOPE_METHODS, ATTACHMENT_MAX_BYTES, PRODUCT_NAME, type CoreMethod, type LocalApiInfo } from '@fbrx/shared';
import { safeEqual } from '@fbrx/shared/node';
import { CoreError, toCoreError } from '../errors';
import type { EventBus } from '../events';
import type { Logger } from '../logger';
import type { SettingsService } from '../settings/settings-service';
import type { CallContext } from '../api/core-api';

/** The largest request: an attached file (FBRX Server's console sends them here), as base64, with room to spare. */
const MAX_BODY = Math.ceil((ATTACHMENT_MAX_BYTES * 4) / 3) + 1024 * 1024;

export interface LocalApiDeps {
  call: (method: string, params: unknown, ctx: CallContext) => Promise<unknown>;
  events: EventBus;
  tokens: () => { full: string; agent: string } | null;
  settings: SettingsService;
  log: Logger;
  appVersion: string;
  /**
   * FBRX Server (2.8.0): an AI Node's app reaching its AI provider, through FBRX Virtual (the console's token only).
   * The provider's key is added there; the answer streams back.
   */
  forward?: (o: { providerId: string; path: string; req: IncomingMessage; res: ServerResponse; signal: AbortSignal }) => Promise<void>;
}

/**
 * full and agent: automation (scripts, other apps). console: the management console of a server that runs this core
 * headless (FBRX Virtual on FBRX Server). Its token never leaves the server (a root-only file), and it acts as the
 * person at the computer would, because on a server without a screen the console is where that person sits.
 */
type Scope = 'full' | 'agent' | 'console';

/** Even the console never reads secrets back out or touches the automation tokens. */
const CONSOLE_DENIED = new Set<string>(['vault.reveal', 'vault.reset', 'vault.changeRecovery', 'localapi.info', 'localapi.rotateToken']);

const STATUS: Record<string, number> = {
  INVALID_ARGUMENT: 400,
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  POLICY_DENIED: 403,
  MANAGED: 403,
  FEATURE_UNAVAILABLE: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  ALREADY_EXISTS: 409,
  LOCKED: 423,
  UNAVAILABLE: 503,
  TIMEOUT: 504,
  CANCELLED: 499,
};

/**
 * Local automation API. Lets scripts, other desktop apps and peer FBRX instances drive the governed core:
 *   POST /v1/rpc            { method, params }  → any core method (scope permitting)
 *   POST /v1/agent/run      { prompt, … }       → run the agent to completion
 *   POST /v1/tools/:name    { input }           → invoke a tool through the governance gate
 *   GET  /v1/events                             → server-sent events stream
 *   GET  /v1/health                             → liveness (no auth)
 * Bound to 127.0.0.1 unless remote access is enabled; every request needs a bearer token.
 */
export class LocalApiServer {
  private server: Server | null = null;
  private port = 0;
  private sseClients = new Set<ServerResponse>();
  private unsubscribe: (() => void) | null = null;
  private consoleToken: string | null = null;

  /** Accepts the server console's token (headless servers only; see Scope). */
  setConsoleToken(token: string | null) {
    this.consoleToken = token;
  }

  constructor(private readonly d: LocalApiDeps) {}

  get running() {
    return !!this.server?.listening;
  }

  info(reveal: boolean): LocalApiInfo {
    const cfg = this.d.settings.get().localApi;
    const tokens = reveal ? this.d.tokens() : null;
    return {
      enabled: cfg.enabled,
      running: this.running,
      port: cfg.port,
      url: `http://127.0.0.1:${cfg.port}`,
      token: tokens?.full ?? null,
    };
  }

  async start(): Promise<void> {
    if (this.server) await this.stop();
    const cfg = this.d.settings.get().localApi;
    this.port = cfg.port;
    const server = createServer((req, res) => void this.handle(req, res));
    server.requestTimeout = 0;
    server.headersTimeout = 30_000;
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(cfg.port, cfg.allowRemote ? '0.0.0.0' : '127.0.0.1', () => {
        server.off('error', reject);
        resolve();
      });
    });
    this.server = server;
    this.unsubscribe = this.d.events.onAny((event, payload) => this.broadcast(event, payload));
    this.d.log.info('Local API listening', { port: cfg.port, remote: cfg.allowRemote });
  }

  async stop(): Promise<void> {
    this.unsubscribe?.();
    this.unsubscribe = null;
    for (const c of this.sseClients) c.end();
    this.sseClients.clear();
    const s = this.server;
    this.server = null;
    if (s) await new Promise<void>((r) => s.close(() => r()));
  }

  private broadcast(event: string, payload: unknown) {
    if (!this.sseClients.size) return;
    const data = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const c of this.sseClients) {
      if ((c as ServerResponse & { fbrxScope?: Scope }).fbrxScope === 'agent' && !['agent', 'agent.runs', 'approval.requested', 'approval.resolved'].includes(event)) continue;
      c.write(data);
    }
  }

  private authenticate(req: IncomingMessage, url: URL): Scope | null {
    const header = req.headers.authorization ?? '';
    let presented = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
    if (!presented && url.pathname === '/v1/events') presented = url.searchParams.get('token') ?? '';
    if (!presented) return null;
    // The console works even while the vault is locked (it is how a server's vault gets unlocked).
    if (this.consoleToken && safeEqual(presented, this.consoleToken)) return 'console';
    const tokens = this.d.tokens();
    if (!tokens) return null;
    if (safeEqual(presented, tokens.full)) return 'full';
    if (safeEqual(presented, tokens.agent)) return 'agent';
    return null;
  }

  private hostAllowed(req: IncomingMessage): boolean {
    if (this.d.settings.get().localApi.allowRemote) return true;
    const host = (req.headers.host ?? '').toLowerCase();
    return [`127.0.0.1:${this.port}`, `localhost:${this.port}`, `[::1]:${this.port}`].includes(host);
  }

  private cors(req: IncomingMessage, res: ServerResponse) {
    const devOrigin = process.env.FBRX_DEV_UI_ORIGIN;
    if (devOrigin && req.headers.origin === devOrigin) {
      res.setHeader('access-control-allow-origin', devOrigin);
      res.setHeader('access-control-allow-headers', 'authorization, content-type');
      res.setHeader('access-control-allow-methods', 'GET, POST, OPTIONS');
    }
  }

  private json(res: ServerResponse, status: number, body: unknown) {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
    res.end(JSON.stringify(body));
  }

  private async body(req: IncomingMessage): Promise<any> {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      size += (chunk as Buffer).length;
      if (size > MAX_BODY) throw new CoreError('INVALID_ARGUMENT', 'Request body too large');
      chunks.push(chunk as Buffer);
    }
    if (!size) return {};
    try {
      return JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      throw new CoreError('INVALID_ARGUMENT', 'Body must be JSON');
    }
  }

  private async handle(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? '/', 'http://localhost');
    this.cors(req, res);
    if (req.method === 'OPTIONS') {
      res.writeHead(204).end();
      return;
    }
    if (!this.hostAllowed(req)) return this.json(res, 403, { error: { code: 'FORBIDDEN', message: 'Host not allowed' } });
    if (req.method === 'GET' && url.pathname === '/v1/health') {
      return this.json(res, 200, { ok: true, product: PRODUCT_NAME, version: this.d.appVersion });
    }
    const scope = this.authenticate(req, url);
    if (!scope) return this.json(res, 401, { error: { code: 'UNAUTHENTICATED', message: 'Missing or invalid token' } });
    // The console names the person signed in to it (for the audit log).
    const who = String(req.headers['x-fbrx-actor'] ?? '').replace(/[^\w.@-]/g, '').slice(0, 64) || 'admin';
    // The caller hanging up before the answer (an AI app that cancelled or gave up) stops the work it asked for.
    const hangUp = new AbortController();
    res.on('close', () => {
      if (!res.writableFinished) hangUp.abort();
    });
    const ctx: CallContext = scope === 'console' ? { origin: 'user', actor: `console:${who}`, signal: hangUp.signal } : { origin: 'api', actor: `localapi:${scope}`, signal: hangUp.signal };
    try {
      if (req.method === 'GET' && url.pathname === '/v1/events') {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
        res.write(`event: hello\ndata: ${JSON.stringify({ version: this.d.appVersion, scope })}\n\n`);
        (res as ServerResponse & { fbrxScope?: Scope }).fbrxScope = scope;
        this.sseClients.add(res);
        const ping = setInterval(() => res.write(': ping\n\n'), 25_000);
        req.on('close', () => {
          clearInterval(ping);
          this.sseClients.delete(res);
        });
        return;
      }
      const fwd = /^\/v1\/forward\/([a-z0-9][a-z0-9-_]{0,63})(\/.*)$/.exec(url.pathname);
      if (fwd) {
        if (scope !== 'console' || !this.d.forward) throw new CoreError('FORBIDDEN', 'Only FBRX Server’s console forwards to AI providers');
        return await this.d.forward({ providerId: fwd[1]!, path: `${fwd[2]}${url.search}`, req, res, signal: hangUp.signal });
      }
      if (req.method !== 'POST') return this.json(res, 405, { error: { code: 'INVALID_ARGUMENT', message: 'Method not allowed' } });
      const body = await this.body(req);
      // One check for every endpoint: the agent token reaches only its methods, the console never the vault's secrets.
      const may = <M extends string>(method: M): M => {
        if (scope === 'agent' && method !== 'agent.runToCompletion' && !AGENT_SCOPE_METHODS.includes(method as unknown as CoreMethod)) throw new CoreError('FORBIDDEN', `Token scope does not allow ${method}`);
        if (scope === 'console' && CONSOLE_DENIED.has(method)) throw new CoreError('FORBIDDEN', `The console may not call ${method}`);
        return method;
      };
      if (url.pathname === '/v1/rpc') {
        const method = may(String(body.method ?? ''));
        const result = await this.d.call(method, body.params ?? {}, ctx);
        return this.json(res, 200, { result });
      }
      if (url.pathname === '/v1/agent/run') {
        const result = await this.d.call(
          may('agent.runToCompletion'),
          { message: String(body.prompt ?? body.message ?? ''), providerId: body.providerId, model: body.model, conversationId: body.conversationId },
          ctx,
        );
        return this.json(res, 200, result);
      }
      const tool = /^\/v1\/tools\/([A-Za-z0-9_.-]+)$/.exec(url.pathname);
      if (tool) {
        const result = await this.d.call(may('tools.invoke'), { name: tool[1], input: body.input ?? {} }, ctx);
        return this.json(res, 200, result);
      }
      return this.json(res, 404, { error: { code: 'NOT_FOUND', message: 'Unknown endpoint' } });
    } catch (err) {
      const e = toCoreError(err);
      return this.json(res, STATUS[e.code] ?? 500, { error: { code: e.code, message: e.message } });
    }
  }
}
