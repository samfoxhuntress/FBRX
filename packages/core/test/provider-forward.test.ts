import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_PROVIDERS, type ProviderConfig } from '@fbrx/shared';
import { forwardOrigin, keyHeader } from '../src/ai/provider-forward';
import { freePort, makeKernel, USER } from './helpers';
import type { Kernel } from '../src/kernel';

const provider = (o: Partial<ProviderConfig>): ProviderConfig => ({ id: 'p', type: 'openai', name: 'P', enabled: true, cloud: true, ...o });

describe('Where an AI Node’s app is forwarded, and how its key goes', () => {
  it('goes to the provider’s own address, with the key the provider takes', () => {
    expect(forwardOrigin(provider({ type: 'anthropic' }))).toBe('https://api.anthropic.com');
    expect(forwardOrigin(provider({ type: 'openai' }))).toBe('https://api.openai.com');
    expect(forwardOrigin(provider({ type: 'openai-compatible', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai' }))).toBe('https://generativelanguage.googleapis.com');
    expect(forwardOrigin(provider({ type: 'local-runtime' }))).toBeNull();
    expect(forwardOrigin(provider({ type: 'mesh' }))).toBeNull();
    expect(keyHeader(provider({ type: 'anthropic' }), 'https://api.anthropic.com')[0]).toBe('x-api-key');
    expect(keyHeader(provider({ type: 'openai-compatible' }), 'https://generativelanguage.googleapis.com')[0]).toBe('x-goog-api-key');
    const [name, value] = keyHeader(provider({ type: 'openai' }), 'https://api.openai.com');
    expect([name, value('sk-1')]).toEqual(['authorization', 'Bearer sk-1']);
  });
});

describe('The server’s core adding the key for an AI Node’s app', () => {
  let kernel: Kernel;
  let cleanup: () => Promise<void>;
  let upstream: Server;
  let port = 0;
  const seen: Array<{ method: string; url: string; headers: IncomingHttpHeaders; body: string }> = [];
  const forward = (path: string, init: RequestInit & { token?: string } = {}) =>
    fetch(`http://127.0.0.1:${port}/v1/forward/${path}`, { ...init, headers: { authorization: `Bearer ${init.token ?? 'fbrx_console_fwd'}`, ...(init.headers as Record<string, string>) } });

  beforeAll(async () => {
    upstream = createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        seen.push({ method: req.method ?? '', url: req.url ?? '', headers: req.headers, body });
        res.writeHead(200, { 'content-type': 'text/event-stream', 'request-id': 'req_1', 'set-cookie': 'no=1' });
        res.write('event: message_start\ndata: {}\n\n');
        res.end('event: message_stop\ndata: {}\n\n');
      });
    });
    await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', () => r()));
    const up = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;
    port = await freePort();
    ({ kernel, cleanup } = await makeKernel({ localApiPort: port, server: true }));
    kernel.localApi.setConsoleToken('fbrx_console_fwd');
    kernel.vault.set({ name: 'ANTHROPIC_API_KEY', value: 'sk-ant-real-key-000000000000000000000' });
    kernel.settings.update({ ai: { providers: [...DEFAULT_PROVIDERS.map((p) => (p.id === 'anthropic' ? { ...p, enabled: true, baseUrl: up } : p)), { id: 'off', type: 'openai', name: 'Switched off', enabled: false, cloud: true, baseUrl: up }, { id: 'nokey', type: 'openai', name: 'No key', enabled: true, cloud: true, baseUrl: up, apiKeySecret: 'NOKEY' }] } });
  });
  afterAll(async () => {
    await cleanup?.();
    upstream?.close();
  });

  it('sends the app’s request on with the provider’s key in place of what the node sent, and streams the answer back', async () => {
    const res = await forward('anthropic/v1/messages?beta=true', { method: 'POST', headers: { 'content-type': 'application/json', 'anthropic-version': '2023-06-01', 'x-api-key': 'fbrx_nodesrv_not-a-key', cookie: 'a=b' }, body: JSON.stringify({ model: 'claude-opus-5-5', stream: true }) });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/event-stream');
    expect(res.headers.get('request-id')).toBe('req_1');
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(await res.text()).toBe('event: message_start\ndata: {}\n\nevent: message_stop\ndata: {}\n\n');
    const got = seen.at(-1)!;
    expect(got).toMatchObject({ method: 'POST', url: '/v1/messages?beta=true', body: '{"model":"claude-opus-5-5","stream":true}' });
    expect(got.headers['x-api-key']).toBe('sk-ant-real-key-000000000000000000000');
    expect(got.headers['anthropic-version']).toBe('2023-06-01');
    expect(got.headers.authorization).toBeUndefined();
    expect(got.headers.cookie).toBeUndefined();
  });

  it('says why when it cannot: no such provider, switched off, no key, or not the console asking', async () => {
    expect((await forward('nope/v1/x', { method: 'POST', body: '{}' })).status).toBe(404);
    const off = await forward('off/v1/chat/completions', { method: 'POST', body: '{}' });
    expect(off.status).toBe(403);
    expect(((await off.json()) as { error: { message: string } }).error.message).toBe('Switched off: Provider is disabled');
    const noKey = await forward('nokey/v1/chat/completions', { method: 'POST', body: '{}' });
    expect(noKey.status).toBe(401);
    expect(((await noKey.json()) as { error: { message: string } }).error.message).toBe('No key has no key on this server: add one under AI → AI providers');
    // An automation's token is not the console's.
    const { token } = (await kernel.call('localapi.info', { revealToken: true }, USER)) as { token: string };
    expect((await forward('anthropic/v1/messages', { method: 'POST', body: '{}', token })).status).toBe(403);
  });
});
