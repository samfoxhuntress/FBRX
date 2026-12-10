import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import type { ProviderConfig } from '@fbrx/shared';

/**
 * An AI Node's app reaching its AI provider (FBRX Server, 2.8.0): FBRX Virtual takes the app's request on the nodes'
 * network and sends it here, naming the server's provider whose key the app uses; the key is added here, where it is
 * kept, and the provider's answer streams back. A node never holds a key: what it sends in the key's place is only
 * the token it calls its server with, which goes no further than FBRX Virtual.
 */

/** Where each kind of provider answers when it names no address of its own. */
const DEFAULT_URLS: Partial<Record<ProviderConfig['type'], string>> = { anthropic: 'https://api.anthropic.com', openai: 'https://api.openai.com/v1' };

const google = (u: URL) => /(^|\.)googleapis\.com$/.test(u.hostname);

/**
 * What an app's paths are relative to, for a forwarded request (null: not a provider an app can reach this way). Every
 * app on a node is given the same address (/p/<agent>), and adds its API's own paths: Anthropic's and Google's from
 * their address (/v1/messages, /v1beta/models/…), OpenAI's from the API's base, version included (/responses), so a
 * provider with a path of its own (https://example.com/api/v1) keeps it.
 */
export function forwardBase(p: ProviderConfig): string | null {
  if (p.type !== 'anthropic' && p.type !== 'openai' && p.type !== 'openai-compatible') return null;
  let u: URL;
  try {
    u = new URL(p.baseUrl ?? DEFAULT_URLS[p.type] ?? '');
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  return p.type === 'anthropic' || google(u) ? u.origin : `${u.origin}${u.pathname.replace(/\/+$/, '')}`;
}

/** How the key goes with the request: Anthropic's header, Google's, or a bearer token. */
export function keyHeader(p: ProviderConfig, base: string): [string, (key: string) => string] {
  if (p.type === 'anthropic') return ['x-api-key', (k) => k];
  if (google(new URL(base))) return ['x-goog-api-key', (k) => k];
  return ['authorization', (k) => `Bearer ${k}`];
}

/** What of the app's request goes on: its content and the API's own headers, never its credentials. */
const PASS = /^(content-type|accept|user-agent|anthropic-[a-z-]+|openai-[a-z-]+|x-stainless-[a-z-]+|x-goog-api-client|x-gemini-[a-z-]+)$/;
/** What of the answer comes back (decompressed already, so not how it was compressed). */
const BACK = /^(content-type|cache-control|retry-after|request-id|x-request-id|anthropic-[a-z-]+|openai-[a-z-]+|x-ratelimit-[a-z-]+)$/;

export async function forwardToProvider(o: { provider: ProviderConfig; key: string | null; block: string | null; path: string; req: IncomingMessage; res: ServerResponse; signal: AbortSignal; fetchImpl?: typeof fetch }): Promise<void> {
  const fail = (status: number, message: string) => {
    o.res.writeHead(status, { 'content-type': 'application/json' });
    o.res.end(JSON.stringify({ error: { type: 'fbrx_forward', message } }));
  };
  const base = forwardBase(o.provider);
  if (!base) return fail(400, `${o.provider.name} cannot be reached by an app this way`);
  if (o.block) return fail(403, `${o.provider.name}: ${o.block}`);
  if (!o.key) return fail(401, `${o.provider.name} has no key on this server: add one under AI → AI providers`);
  const at = new URL(base);
  let target: URL;
  try {
    target = new URL(`${base}${o.path.startsWith('/') ? '' : '/'}${o.path}`);
  } catch {
    return fail(400, 'That address is not the provider’s');
  }
  // Only the provider's own API: the same site, under its base (a path cannot climb out of it).
  const under = at.pathname === '/' ? '/' : `${at.pathname}/`;
  if (target.origin !== at.origin || !(target.pathname === at.pathname || target.pathname.startsWith(under)) || /(^|\/)\.\.?(\/|$)|%2e/i.test(o.path.split('?')[0]!)) return fail(400, 'That address is not the provider’s');
  // A key the app put in the address (Google's ?key=) is not passed on.
  target.searchParams.delete('key');
  const headers = new Headers();
  for (const [k, v] of Object.entries(o.req.headers)) if (PASS.test(k) && typeof v === 'string') headers.set(k, v);
  const [name, value] = keyHeader(o.provider, base);
  headers.set(name, value(o.key));
  const method = o.req.method ?? 'GET';
  let upstream: Response;
  try {
    upstream = await (o.fetchImpl ?? fetch)(target, {
      method,
      headers,
      signal: o.signal,
      ...(method === 'GET' || method === 'HEAD' ? {} : { body: Readable.toWeb(o.req) as ReadableStream, duplex: 'half' }),
    } as RequestInit);
  } catch (e) {
    return fail(502, `${o.provider.name} could not be reached (${e instanceof Error ? e.message : String(e)})`);
  }
  const back: Record<string, string> = {};
  upstream.headers.forEach((v, k) => {
    if (BACK.test(k)) back[k] = v;
  });
  o.res.writeHead(upstream.status, back);
  if (!upstream.body) return void o.res.end();
  try {
    for await (const chunk of upstream.body as unknown as AsyncIterable<Uint8Array>) o.res.write(chunk);
  } catch {
    // The asker hung up, or the provider stopped partway: the answer ends here.
  }
  o.res.end();
}
