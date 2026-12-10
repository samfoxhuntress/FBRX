import { timingSafeEqual } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lookup } from 'node:dns/promises';
import { createServer, request as httpRequest, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { BlockList, connect, isIP, type Socket } from 'node:net';
import type { Duplex } from 'node:stream';
import { NODE_AI_APP_NAMES, type NodeAiApp, type NodePresetRules } from '@fbrx/shared';
import { errorMessage } from './errors';

/**
 * What an AI Node reaches outside itself (2.8.0): only this server, at the nodes' gateway. Its AI provider, through
 * this server's core, which adds the key (whatever its preset); its agent's app, as this server keeps it; and, for a
 * node whose preset allows any site, the internet through a web proxy, never the office network or this server. A
 * request is a node's only when it comes from that node's address with the token it calls this server with.
 */

/** Who is asking, as the node manager knows them. */
export interface GatewayNode {
  agentId: string;
  /** Its preset's internet: none or its provider (through the provider gateway only), or any site. */
  internet: NodePresetRules['internet'];
  /** The server's AI provider whose key its app uses (null: none that fits). */
  providerId: string | null;
  /** The app its agent runs (null: Fabrix's own agent or Hermes Agent). */
  app: NodeAiApp | null;
}

/** An app as this server keeps it for its nodes: ready (packed and checked), or why not yet. */
export interface GatewayApp {
  kept: { version: string; sha256: string; size: number; path: string } | null;
  message: string | null;
}

/** Addresses a node never reaches through the proxy: private networks, this server, link-local, multicast. */
const CLOSED = new BlockList();
for (const [net, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.168.0.0', 16], ['224.0.0.0', 4], ['240.0.0.0', 4]] as const) CLOSED.addSubnet(net, bits, 'ipv4');
for (const [net, bits] of [['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]] as const) CLOSED.addSubnet(net, bits, 'ipv6');

/** An address no node may reach through the proxy. */
export function closedAddress(ip: string): boolean {
  const v4 = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)?.[1];
  if (v4) return CLOSED.check(v4, 'ipv4');
  const family = isIP(ip);
  if (!family) return true;
  return CLOSED.check(ip, family === 4 ? 'ipv4' : 'ipv6');
}

const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** The token an app sent in its key's place: Anthropic's header, Google's, a bearer token, or Google's ?key=. */
function tokenOf(req: IncomingMessage, url: URL): string | null {
  const h = req.headers;
  const bearer = /^Bearer\s+(.+)$/i.exec(h.authorization ?? '')?.[1];
  const v = (typeof h['x-api-key'] === 'string' && h['x-api-key']) || (typeof h['x-goog-api-key'] === 'string' && h['x-goog-api-key']) || bearer || url.searchParams.get('key');
  return v || null;
}

/** The proxy's own sign-in (http://<agent>:<token>@gateway:port). */
function proxyLogin(req: IncomingMessage): { agent: string; token: string } | null {
  const basic = /^Basic\s+(.+)$/i.exec(String(req.headers['proxy-authorization'] ?? ''))?.[1];
  if (!basic) return null;
  const [agent, ...rest] = Buffer.from(basic, 'base64').toString('utf8').split(':');
  return agent && rest.length ? { agent, token: rest.join(':') } : null;
}

export class NodeGateway {
  private providerServer: Server | null = null;
  private proxyServer: Server | null = null;

  constructor(
    private readonly o: {
      host: string;
      providerPort: number;
      proxyPort: number;
      /** The node this is, from where it comes from and the token it sent (null: none). */
      who: (ip: string, agentId: string, token: string) => Promise<GatewayNode | null> | GatewayNode | null;
      /** Sends an app's request on to the core, which adds the provider's key (CoreLink.forward). */
      forward: (providerId: string, path: string, req: IncomingMessage, res: ServerResponse) => void;
      /** The app as this server keeps it (NodeApps). */
      app?: (app: NodeAiApp) => GatewayApp;
      /** A node asking to go back to the FBRX Server Node before (from its own terminal). */
      rollback?: (agentId: string) => Promise<{ from: string; to: string }>;
      audit?: (agentId: string, what: string, details: Record<string, unknown>) => void;
      /** Names to addresses (tests give their own). */
      resolve?: (host: string) => Promise<string[]>;
      /** Connects to an address the proxy allowed (tests give their own). */
      dial?: (ip: string, port: number) => Socket;
    },
  ) {}

  async listen(): Promise<{ providerPort: number; proxyPort: number }> {
    if (!this.providerServer) {
      const providers = createServer((req, res) => void this.provider(req, res));
      await new Promise<void>((resolve, reject) => {
        providers.once('error', reject);
        providers.listen(this.o.providerPort, this.o.host, () => resolve());
      });
      this.providerServer = providers;
      const proxy = createServer((req, res) => void this.plain(req, res));
      proxy.on('connect', (req: IncomingMessage, sock: Duplex, head: Buffer) => void this.tunnel(req, sock, head));
      await new Promise<void>((resolve, reject) => {
        proxy.once('error', reject);
        proxy.listen(this.o.proxyPort, this.o.host, () => resolve());
      });
      this.proxyServer = proxy;
    }
    return { providerPort: (this.providerServer.address() as { port: number }).port, proxyPort: (this.proxyServer!.address() as { port: number }).port };
  }

  async close(): Promise<void> {
    for (const s of [this.providerServer, this.proxyServer]) if (s) await new Promise((r) => s.close(() => r(null)));
    this.providerServer = null;
    this.proxyServer = null;
  }

  /** /p/<agent>/<the provider's own path>: the app's request, on to its provider with the server's key. */
  private async provider(req: IncomingMessage, res: ServerResponse) {
    const deny = (status: number, message: string) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { type: 'fbrx_gateway', message } }));
    };
    const url = new URL(req.url ?? '/', 'http://gateway');
    if (url.pathname.startsWith('/a/')) return this.appPackage(req, res, url, deny);
    const m = /^\/p\/([a-z0-9-]{1,40})(\/.*)$/.exec(url.pathname);
    const token = tokenOf(req, url);
    const node = m && token ? await Promise.resolve(this.o.who(req.socket.remoteAddress ?? '', m[1]!, token)).catch(() => null) : null;
    if (!m || !node) return deny(401, 'Only an AI Node of this server, with its own token, reaches its AI provider here');
    if (!node.providerId) return deny(401, 'This agent has no AI provider with a key on its server: an administrator chooses one under AI → Agents');
    url.searchParams.delete('key');
    const query = url.searchParams.toString();
    this.o.forward(node.providerId, `${m[2]}${query ? `?${query}` : ''}`, req, res);
  }

  /**
   * /a/<agent>: the app its agent runs, as this server keeps it (its version and checksum); /a/<agent>/package: the app
   * itself, for the node to install. A node gets only its own agent's app.
   */
  private async appPackage(req: IncomingMessage, res: ServerResponse, url: URL, deny: (status: number, message: string) => void) {
    const m = /^\/a\/([a-z0-9-]{1,40})(\/package|\/rollback)?$/.exec(url.pathname);
    const token = tokenOf(req, url);
    const method = m?.[2] === '/rollback' ? 'POST' : 'GET';
    const node = m && token && req.method === method ? await Promise.resolve(this.o.who(req.socket.remoteAddress ?? '', m[1]!, token)).catch(() => null) : null;
    if (!m || !node) return deny(401, 'Only an AI Node of this server, with its own token, gets its app here');
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify(body));
    };
    // Back to the FBRX Server Node before: the node is answered, then made again from that image.
    if (m[2] === '/rollback') {
      req.resume();
      if (!this.o.rollback) return json(409, { error: { message: 'This server does not update its nodes' } });
      return void this.o.rollback(node.agentId).then(
        (r) => json(202, r),
        (e: unknown) => json(409, { error: { message: errorMessage(e) } }),
      );
    }
    if (!node.app) return json(200, { app: null });
    const a = this.o.app?.(node.app) ?? { kept: null, message: null };
    if (!a.kept) return json(503, { app: node.app, message: a.message ?? `This server is getting ${NODE_AI_APP_NAMES[node.app]} from its maker` });
    if (!m[2]) return json(200, { app: node.app, version: a.kept.version, sha256: a.kept.sha256, size: a.kept.size });
    this.o.audit?.(node.agentId, 'ai-node.app', { app: node.app, version: a.kept.version });
    res.writeHead(200, { 'content-type': 'application/gzip', 'content-length': String(a.kept.size), 'x-fbrx-app-version': a.kept.version, 'x-fbrx-app-sha256': a.kept.sha256 });
    createReadStream(a.kept.path)
      .on('error', () => res.destroy())
      .pipe(res);
  }

  /** Who is asking the proxy, and whether their preset lets them reach any site. */
  private async proxyNode(req: IncomingMessage): Promise<GatewayNode | 'denied'> {
    const login = proxyLogin(req);
    const node = login ? await Promise.resolve(this.o.who(req.socket.remoteAddress ?? '', login.agent, login.token)).catch(() => null) : null;
    return node && node.internet === 'any' ? node : 'denied';
  }

  /** The address a host name is reached at, when no node may be kept from it (null: it is closed to nodes). */
  private async open(host: string): Promise<string | null> {
    const ips = isIP(host) ? [host] : await (this.o.resolve ?? (async (h: string) => (await lookup(h, { all: true })).map((a) => a.address)))(host).catch(() => []);
    // Every address it has must be open, so a name cannot point a node at the office network.
    if (!ips.length || ips.some(closedAddress)) return null;
    return ips[0]!;
  }

  private dial(ip: string, port: number): Socket {
    return (this.o.dial ?? ((a, p) => connect(p, a)))(ip, port);
  }

  /** HTTPS through the proxy (CONNECT host:port): a tunnel to an open address. */
  private async tunnel(req: IncomingMessage, sock: Duplex, head: Buffer) {
    sock.on('error', () => undefined);
    const node = await this.proxyNode(req);
    const [host, portText] = (req.url ?? '').split(/:(?=\d+$)/);
    const port = Number(portText);
    if (node === 'denied') return void sock.end('HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="FBRX AI Nodes"\r\n\r\n');
    const ip = host && port > 0 && port < 65536 ? await this.open(host.replace(/^\[|\]$/g, '')) : null;
    if (!ip) return void sock.end('HTTP/1.1 403 Forbidden\r\n\r\nNot a site an AI Node may reach\r\n');
    this.o.audit?.(node.agentId, 'ai-node.web', { host, port });
    const up = this.dial(ip, port);
    up.on('connect', () => {
      sock.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) up.write(head);
      up.pipe(sock);
      sock.pipe(up);
    });
    up.on('error', () => sock.end('HTTP/1.1 502 Bad Gateway\r\n\r\n'));
    sock.on('close', () => up.destroy());
  }

  /** Plain HTTP through the proxy (GET http://host/…): passed on to an open address. */
  private async plain(req: IncomingMessage, res: ServerResponse) {
    const node = await this.proxyNode(req);
    if (node === 'denied') return void res.writeHead(407, { 'proxy-authenticate': 'Basic realm="FBRX AI Nodes"' }).end();
    let target: URL;
    try {
      target = new URL(req.url ?? '');
    } catch {
      return void res.writeHead(400).end();
    }
    if (target.protocol !== 'http:') return void res.writeHead(400).end();
    const ip = await this.open(target.hostname.replace(/^\[|\]$/g, ''));
    if (!ip) return void res.writeHead(403).end('Not a site an AI Node may reach\n');
    this.o.audit?.(node.agentId, 'ai-node.web', { host: target.hostname, port: Number(target.port || 80) });
    const headers: Record<string, string | string[] | undefined> = { ...req.headers, host: target.host };
    delete headers['proxy-authorization'];
    delete headers['proxy-connection'];
    const port = Number(target.port || 80);
    const up = httpRequest({ createConnection: () => this.dial(ip, port), method: req.method, path: `${target.pathname}${target.search}`, headers }, (r) => {
      res.writeHead(r.statusCode ?? 502, r.headers);
      r.pipe(res);
    });
    up.on('error', (e) => {
      if (!res.headersSent) res.writeHead(502);
      res.end(`The site could not be reached (${errorMessage(e)})\n`);
    });
    req.pipe(up);
  }
}
