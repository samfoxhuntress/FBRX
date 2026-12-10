import { request, type RequestOptions } from 'node:https';
import type { IncomingMessage } from 'node:http';
import { WebSocket } from 'ws';
import { VIRTUAL_DEFAULT_PORT } from '@fbrx/shared';

/** Where a node's console answers: its address on the nodes' network, and its port. */
export interface NodeAddress {
  host: string;
  port: number;
}

export const nodeAddress = (ip: string): NodeAddress => ({ host: ip, port: VIRTUAL_DEFAULT_PORT });

/**
 * This server's calls to an AI Node's FBRX (2.8.0): HTTPS to the node's console on the nodes' network, trusting only
 * the certificate this server made for that node (no other machine on the network can pass for it), with the token
 * this server calls it with. Resolves with the answer as it starts to come (its body still streaming).
 */
export function nodeRequest(o: { to: NodeAddress; cert: string; token: string; method: 'GET' | 'POST'; path: string; body?: unknown; signal?: AbortSignal; timeoutMs?: number }): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    const body = o.body === undefined ? null : JSON.stringify(o.body);
    const opts: RequestOptions = {
      host: o.to.host,
      port: o.to.port,
      method: o.method,
      path: o.path,
      ca: o.cert,
      // The certificate is this node's own, made by this server: which name it carries does not matter.
      checkServerIdentity: () => undefined,
      headers: { authorization: `Bearer ${o.token}`, ...(body ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } : {}) },
      ...(o.signal ? { signal: o.signal } : {}),
      timeout: o.timeoutMs ?? 10_000,
    };
    const req = request(opts, (res) => {
      // Once it answers, a long answer may take its time.
      req.setTimeout(0);
      resolve(res);
    });
    req.on('timeout', () => req.destroy(new Error('it did not answer in time')));
    req.on('error', reject);
    req.end(body ?? undefined);
  });
}

/**
 * A WebSocket to a node's console (its terminal), on the same terms: its certificate alone, this server's token for
 * it, and the person this server says is at the other end.
 */
export function nodeSocket(o: { to: NodeAddress; cert: string; token: string; path: string; actor: string }): WebSocket {
  return new WebSocket(`wss://${o.to.host}:${o.to.port}${o.path}`, {
    ca: o.cert,
    // As for its HTTPS (TLS takes undefined for a name that does; ws's typings say boolean).
    checkServerIdentity: (() => undefined) as unknown as () => boolean,
    headers: { authorization: `Bearer ${o.token}`, 'x-fbrx-actor': o.actor },
    handshakeTimeout: 10_000,
  });
}

/** A short JSON answer from a node (its health), or null when it does not answer as it should. */
export async function nodeJson<T>(o: { to: NodeAddress; cert: string; token: string; path: string; signal?: AbortSignal; timeoutMs?: number }): Promise<T | null> {
  try {
    const res = await nodeRequest({ ...o, method: 'GET' });
    let text = '';
    res.setEncoding('utf8');
    for await (const chunk of res) text += chunk as string;
    return res.statusCode === 200 ? (JSON.parse(text) as T) : null;
  } catch {
    return null;
  }
}
