import { describe, expect, it } from 'vitest';
import { makeKernel } from './helpers';

// The local model loads ahead of time only when it answers first: not when new chats run on an FBRX Server or Hermes
// Agent answers first (2.7.1, asked for by Sam), where it would sit in memory for nothing.
describe('loading the local model when FBRX starts', () => {
  it('only when it answers first', async () => {
    const { kernel, cleanup } = await makeKernel();
    try {
      kernel.settings.update({ runtime: { enabled: true, autoStart: true }, ai: { defaultProvider: 'local', agents: [{ kind: 'fbrx' }], server: null } } as never);
      expect(kernel.runtimeWanted()).toBe(true);
      kernel.settings.update({ ai: { agents: [{ kind: 'hermes' }, { kind: 'fbrx' }] } } as never);
      expect(kernel.runtimeWanted()).toBe(false);
      kernel.settings.update({ ai: { agents: [{ kind: 'fbrx' }], server: '0123456789abcdef0123456789abcdef' } } as never);
      expect(kernel.runtimeWanted()).toBe(false);
      kernel.settings.update({ ai: { server: null } } as never);
      expect(kernel.runtimeWanted()).toBe(true);
      // Set not to start by itself, or another model first: never.
      kernel.settings.update({ runtime: { autoStart: false } } as never);
      expect(kernel.runtimeWanted()).toBe(false);
    } finally {
      await cleanup();
    }
  });
});
