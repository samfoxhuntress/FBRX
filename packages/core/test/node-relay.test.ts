import { createServer, type Server, type Socket } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import type { NodeRelayLine, NodeRelayRequest, OpenConversation } from '@fbrx/shared';
import { NodeRelayConnection, type NodeRelayEvent } from '../src/ai/node-relay';
import { makeKernel, waitFor } from './helpers';

const dir = mkdtempSync(join(tmpdir(), 'fbrx-node-relay-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** FBRX Virtual's end of the socket, as a test plays it: each request is answered by `answer`. */
function pretendVirtual(path: string, answer: (req: NodeRelayRequest, send: (l: NodeRelayLine) => void, sock: Socket) => void): Promise<{ server: Server; asked: NodeRelayRequest[] }> {
  const asked: NodeRelayRequest[] = [];
  const server = createServer((sock) => {
    let buf = '';
    sock.setEncoding('utf8');
    sock.on('data', (chunk: string) => {
      buf += chunk;
      const nl = buf.indexOf('\n');
      if (nl < 0) return;
      const req = JSON.parse(buf.slice(0, nl)) as NodeRelayRequest;
      asked.push(req);
      answer(req, (l) => sock.write(`${JSON.stringify(l)}\n`), sock);
    });
    sock.on('error', () => undefined);
  });
  return new Promise((resolve) => server.listen(path, () => resolve({ server, asked })));
}

const request: NodeRelayRequest = { agent: 'coder', conversationId: 'conv_1', prompt: 'fix the build', sessionId: null, actor: 'console:sam' };

// FBRX Server runs on Linux: the relay's socket is a Unix one (as Hermes Agent's, in hermes-socket.test.ts).
describe.skipIf(process.platform === 'win32')('The chat relay to AI Nodes, the core’s side', () => {
  it('sends the message and takes the answer as it comes: the node’s state, its tools, its text, then how it ended', async () => {
    const path = join(dir, 'a.sock');
    const { server, asked } = await pretendVirtual(path, (_req, send, sock) => {
      send({ status: 'Coder’s AI Node is starting' });
      send({ event: { kind: 'tool', id: 't1', name: 'Bash', input: { command: 'npm test' } } });
      send({ event: { kind: 'tool-done', id: 't1', output: 'ok', failed: false, durationMs: 40 } });
      send({ event: { kind: 'text', text: 'Fixed ' } });
      send({ event: { kind: 'text', text: 'it.' } });
      send({ result: { ok: true, text: '', sessionId: 'node-conv-9', model: 'claude-opus', error: null, tokens: { input: 10, output: 4 } } });
      sock.end();
    });
    const events: NodeRelayEvent[] = [];
    const r = await new NodeRelayConnection({ socketPath: path }).run(request, { onEvent: (e) => events.push(e) });
    expect(asked).toEqual([request]);
    expect(events.map((e) => e.kind)).toEqual(['status', 'tool', 'tool-done', 'text', 'text']);
    expect(r).toEqual({ ok: true, text: 'Fixed it.', sessionId: 'node-conv-9', model: 'claude-opus', error: null, tokens: { input: 10, output: 4 } });
    server.close();
  });

  it('says plainly when nothing is relaying, when the node stops partway, and when the asker stops', async () => {
    const none = await new NodeRelayConnection({ socketPath: join(dir, 'none.sock') }).run(request, { onEvent: () => undefined });
    expect(none).toMatchObject({ ok: false, error: 'FBRX Virtual is not passing chats to AI Nodes (it is not running, or too old)' });

    const path = join(dir, 'b.sock');
    const { server } = await pretendVirtual(path, (_req, send, sock) => {
      send({ event: { kind: 'text', text: 'Half' } });
      sock.end();
    });
    expect(await new NodeRelayConnection({ socketPath: path }).run(request, { onEvent: () => undefined })).toMatchObject({ ok: false, text: 'Half', error: 'The AI Node stopped answering partway' });
    server.close();

    const slow = join(dir, 'c.sock');
    let hungUp = false;
    const s2 = await pretendVirtual(slow, (_req, send, sock) => {
      send({ event: { kind: 'text', text: 'Thinking' } });
      sock.on('close', () => (hungUp = true));
    });
    const stop = new AbortController();
    const going = new NodeRelayConnection({ socketPath: slow }).run(request, { signal: stop.signal, onEvent: () => stop.abort() });
    expect(await going).toMatchObject({ ok: false, text: 'Thinking', error: 'Stopped' });
    await waitFor(() => hungUp);
    s2.server.close();
  });

  it('has an agent in an AI Node answer a server’s chat through FBRX Virtual, carrying on in the node’s own chat', async () => {
    const path = join(dir, 'kernel.sock');
    let n = 0;
    const { server, asked } = await pretendVirtual(path, (req, send, sock) => {
      n++;
      send({ status: 'Coder’s AI Node is starting' });
      send({ event: { kind: 'text', text: `Answer ${n} to ${req.prompt}` } });
      send({ result: { ok: true, text: `Answer ${n} to ${req.prompt}`, sessionId: 'node-chat-1', model: 'claude-opus', error: null, tokens: { input: 5, output: 5 } } });
      sock.end();
    });
    process.env.FBRX_NODE_RELAY_SOCKET = path;
    const { kernel, cleanup } = await makeKernel({ server: true });
    delete process.env.FBRX_NODE_RELAY_SOCKET;
    try {
      const console_ = { origin: 'user' as const, actor: 'console:sam' };
      const agent = { id: 'coder', name: 'Coder', node: { app: 'claude-code' as const, preset: 'supervised' as const } };
      const first = (await kernel.call('ai.chat', { message: 'fix the build', agent }, console_)) as { conversationId: string };
      const conv = () => kernel.call('ai.conversations.get', { id: first.conversationId }, console_) as Promise<OpenConversation>;
      await waitFor(async () => (await conv()).messages.some((m) => m.role === 'assistant'));
      expect(asked[0]).toEqual({ agent: 'coder', conversationId: first.conversationId, prompt: 'fix the build', sessionId: null, actor: 'console:sam' });
      expect((await conv()).messages.filter((m) => m.role === 'assistant')).toEqual([expect.objectContaining({ content: 'Answer 1 to fix the build', providerId: 'node', model: 'Coder · claude-opus' })]);
      // The next message carries on in the node's chat (the earlier messages are the node's own to remember).
      await waitFor(() => kernel.call('ai.chat', { conversationId: first.conversationId, message: 'and the tests', agent }, console_).then(() => true, (e: Error) => (/already has a response/.test(e.message) ? null : Promise.reject(e))));
      await waitFor(async () => (await conv()).messages.filter((m) => m.role === 'assistant').length === 2);
      expect(asked[1]).toMatchObject({ prompt: 'and the tests', sessionId: 'node-chat-1' });
      expect((await conv()).failed).toBeNull();
    } finally {
      await cleanup();
      server.close();
    }
  });

  it('keeps a failed answer on its chat, for a console that reads the chat, until the next message', async () => {
    const path = join(dir, 'fails.sock');
    let fail = true;
    const { server } = await pretendVirtual(path, (_req, send, sock) => {
      send(fail ? { result: { ok: false, text: '', sessionId: null, model: null, error: "Writer's AI provider has run out of credit. Your administrator has been told.", tokens: { input: 0, output: 0 } } } : { result: { ok: true, text: 'Here it is.', sessionId: 'w1', model: null, error: null, tokens: { input: 1, output: 1 } } });
      sock.end();
    });
    process.env.FBRX_NODE_RELAY_SOCKET = path;
    const { kernel, cleanup } = await makeKernel({ server: true });
    delete process.env.FBRX_NODE_RELAY_SOCKET;
    try {
      const console_ = { origin: 'user' as const, actor: 'console:sam' };
      const agent = { id: 'writer', name: 'Writer', node: { app: 'claude-code' as const, preset: 'trusted' as const } };
      const { conversationId } = (await kernel.call('ai.chat', { message: 'draft the newsletter', agent }, console_)) as { conversationId: string };
      const conv = () => kernel.call('ai.conversations.get', { id: conversationId }, console_) as Promise<OpenConversation>;
      await waitFor(async () => (await conv()).failed);
      expect((await conv()).failed).toEqual({ error: "Writer's AI provider has run out of credit. Your administrator has been told.", at: expect.any(String) });
      fail = false;
      await waitFor(() => kernel.call('ai.chat', { conversationId, message: 'try again', agent }, console_).then(() => true, (e: Error) => (/already has a response/.test(e.message) ? null : Promise.reject(e))));
      await waitFor(async () => (await conv()).messages.some((m) => m.role === 'assistant'));
      expect((await conv()).failed).toBeNull();
    } finally {
      await cleanup();
      server.close();
    }
  });
});

describe('An AI Node’s own core', () => {
  it('on the node itself, runs the app its server names, right there', async () => {
    process.env.FBRX_NODE = '1';
    const { kernel, cleanup } = await makeKernel({ server: true });
    delete process.env.FBRX_NODE;
    try {
      const ran: Array<{ app: string; prompt: string; model: string | null | undefined }> = [];
      vi.spyOn(kernel.cliAgents, 'run').mockImplementation(async (app, o) => {
        ran.push({ app, prompt: o.prompt, model: o.model });
        o.onEvent({ kind: 'text', text: 'Done on the node' });
        return { ok: true, text: 'Done on the node', sessionId: 'claude-session-1', model: 'claude-opus', exitCode: 0, error: null, tokens: { input: 3, output: 4 } };
      });
      const server = { origin: 'user' as const, actor: 'console:node' };
      const agent = { id: 'coder', name: 'Coder', model: 'opus', node: { app: 'claude-code' as const, preset: 'supervised' as const } };
      const { conversationId } = (await kernel.call('ai.chat', { message: 'fix the build', agent }, server)) as { conversationId: string };
      await waitFor(async () => ((await kernel.call('ai.conversations.get', { id: conversationId }, server)) as OpenConversation).messages.some((m) => m.role === 'assistant'));
      expect(ran).toEqual([{ app: 'claude-code', prompt: 'fix the build', model: 'opus' }]);
      const conv = (await kernel.call('ai.conversations.get', { id: conversationId }, server)) as OpenConversation;
      expect(conv.messages.at(-1)).toMatchObject({ role: 'assistant', content: 'Done on the node', providerId: 'claude-code' });
    } finally {
      await cleanup();
    }
  });
});
