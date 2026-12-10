import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, type AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import type { NodeRelayLine } from '@fbrx/shared';
import { loadConfig } from '../src/config';
import { buildServer, type BuiltVirtual } from '../src/server';
import { makeKernel } from '../../../packages/core/test/helpers';
import type { Kernel } from '../../../packages/core/src/kernel';

const self = { agent: 'coder', token: `fbrx_node_${'t'.repeat(43)}`, serverToken: `fbrx_nodesrv_${'s'.repeat(43)}`, server: 'http://10.88.0.1:9445', preset: 'supervised' };

describe('An AI Node answering its server (the FBRX Server Node)', () => {
  let dir: string;
  let s: BuiltVirtual;
  let kernel: Kernel;
  let cleanupKernel: () => Promise<void>;
  const ask = (path: string, token: string | null, payload?: unknown) => s.app.inject({ method: payload ? 'POST' : 'GET', url: path, headers: token ? { authorization: `Bearer ${token}` } : {}, payload: payload as never });
  const lines = (body: string) => body.trim().split('\n').map((l) => JSON.parse(l) as NodeRelayLine);

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'fbrx-node-routes-'));
    const port = await new Promise<number>((resolve, reject) => {
      const probe = createServer();
      probe.once('error', reject);
      probe.listen(0, '127.0.0.1', () => {
        const p = (probe.address() as AddressInfo).port;
        probe.close(() => resolve(p));
      });
    });
    // The node's core: it runs the agent its server's chats name.
    process.env.FBRX_NODE = '1';
    ({ kernel, cleanup: cleanupKernel } = await makeKernel({ localApiPort: port, server: true }));
    delete process.env.FBRX_NODE;
    kernel.localApi.setConsoleToken('fbrx_console_node');
    writeFileSync(join(dir, 'console.token'), 'fbrx_console_node\n', { mode: 0o600 });
    writeFileSync(join(dir, 'node.json'), JSON.stringify(self));
    const config = loadConfig({ FBRX_V_DATA_DIR: dir, FBRX_V_ROLES: 'node,ai', FBRX_V_TLS: 'off', FBRX_V_LOG_LEVEL: 'silent', FBRX_V_SYS_ROOT: join(dir, 'no-sysfs'), FBRX_V_ADMIN_USER: 'sam', FBRX_V_ADMIN_PASSWORD: 'correct horse battery', FBRX_V_CORE_URL: `http://127.0.0.1:${port}/`, FBRX_V_CORE_TOKEN_FILE: join(dir, 'console.token'), FBRX_V_NODE_SETTINGS: join(dir, 'node.json') });
    expect(config.nodes.self).toEqual(self);
    s = await buildServer(config, {});
  });
  afterAll(async () => {
    await s?.close();
    await cleanupKernel?.();
    rmSync(dir, { recursive: true, force: true });
  });

  it('answers only its server’s token', async () => {
    expect((await ask('/v1/node/health', null)).statusCode).toBe(401);
    expect((await ask('/v1/node/health', self.serverToken)).statusCode).toBe(401);
    expect((await ask('/v1/node/chat', `fbrx_node_${'x'.repeat(43)}`, { agent: { id: 'coder', name: 'Coder' }, prompt: 'hi', sessionId: null })).statusCode).toBe(401);
    expect((await ask('/v1/node/health', self.token)).json()).toEqual({ agent: 'coder', version: expect.any(String), ready: true, app: null, doing: null });
  });

  it('opens its terminal to its server alone (here, a computer that is not an FBRX Server, it has none)', async () => {
    await s.app.listen({ port: 0, host: '127.0.0.1' });
    const url = `ws://127.0.0.1:${(s.app.server.address() as AddressInfo).port}/v1/node/terminal?cols=80&rows=24`;
    const closed = (token: string) =>
      new Promise<number>((resolve) => {
        const ws = new WebSocket(url, { headers: { authorization: `Bearer ${token}`, 'x-fbrx-actor': 'sam' } });
        ws.once('close', (code: number) => resolve(code));
        ws.once('error', () => undefined);
      });
    expect(await closed(self.serverToken)).toBe(4401);
    expect(await closed(self.token)).toBe(4409);
  });

  it('runs the agent as its server says, and sends back what it does as it happens, then the chat to carry on in', async () => {
    const ran: string[] = [];
    vi.spyOn(kernel.cliAgents, 'run').mockImplementation(async (app, o) => {
      ran.push(`${app}: ${o.prompt}${o.sessionId ? ` (in ${o.sessionId})` : ''}`);
      o.onEvent({ kind: 'tool', id: 'b1', name: 'Bash', input: { command: 'npm test' } });
      o.onEvent({ kind: 'tool-done', id: 'b1', name: 'Bash', output: '12 passed', failed: false, durationMs: 900 });
      o.onEvent({ kind: 'text', text: 'All green.' });
      return { ok: true, text: 'All green.', sessionId: 'claude-1', model: 'claude-opus', exitCode: 0, error: null, tokens: { input: 7, output: 3 } };
    });
    const agent = { id: 'coder', name: 'Coder', node: { app: 'claude-code', preset: 'supervised' } };
    const first = await ask('/v1/node/chat', self.token, { agent, prompt: 'run the tests', sessionId: null });
    expect(first.statusCode).toBe(200);
    const got = lines(first.body);
    expect(got.slice(0, -1)).toEqual([
      { event: { kind: 'tool', id: expect.any(String), name: 'Bash', input: { command: 'npm test' } } },
      { event: { kind: 'tool-done', id: expect.any(String), name: 'Bash', output: '12 passed', failed: false, durationMs: 900 } },
      { event: { kind: 'text', text: 'All green.' } },
    ]);
    const result = got.at(-1)! as Extract<NodeRelayLine, { result: unknown }>;
    expect(result.result).toMatchObject({ ok: true, text: 'All green.', model: 'Claude Code · claude-opus', error: null, tokens: { input: 7, output: 3 } });
    // The next message carries on in the node's chat, where the app keeps its own session.
    const again = lines((await ask('/v1/node/chat', self.token, { agent, prompt: 'and lint', sessionId: result.result.sessionId })).body);
    expect(again.at(-1)).toMatchObject({ result: { ok: true, sessionId: result.result.sessionId } });
    expect(ran).toEqual(['claude-code: run the tests', 'claude-code: and lint (in claude-1)']);
  });
});
