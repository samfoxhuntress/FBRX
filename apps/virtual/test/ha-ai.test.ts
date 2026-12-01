import { afterEach, describe, expect, it } from 'vitest';
import { AiMirror, type AiCore } from '../src/ha/ai';

/** An FBRX core's model runtime, in memory: downloads finish when told to. */
class FakeCore implements AiCore {
  installed: Array<{ id: string; name: string; source: 'catalog' | 'imported' }> = [];
  using: string | null = null;
  state = 'no-model';
  downloads: Array<{ modelId: string; receivedBytes: number; totalBytes: number; state: 'downloading' | 'completed' }> = [];
  calls: string[] = [];
  ai: { agents: Array<{ kind: string; profile?: string }>; hermesForComputers: boolean } = { agents: [{ kind: 'fbrx' }], hermesForComputers: false };
  hermes: { found: boolean; error: string | null } = { found: false, error: null };
  async call<T>(method: string, params: { modelId?: string; patch?: { ai: FakeCore['ai'] } }): Promise<T> {
    this.calls.push(method);
    switch (method) {
      case 'settings.get':
        return { settings: { ai: this.ai }, locked: [] } as T;
      case 'settings.update':
        this.ai = { ...this.ai, ...params.patch!.ai };
        return { settings: { ai: this.ai }, locked: [] } as T;
      case 'ai.hermes.status':
        return { ...this.hermes, path: null, version: null } as T;
      case 'runtime.status':
        return { state: this.state, modelId: this.using } as T;
      case 'runtime.installed':
        return this.installed as T;
      case 'runtime.downloads':
        return this.downloads as T;
      case 'runtime.download':
        this.downloads.push({ modelId: params.modelId!, receivedBytes: 0, totalBytes: 100, state: 'downloading' });
        return { ok: true } as T;
      case 'runtime.useModel':
        this.using = params.modelId!;
        this.state = 'running';
        return { ok: true } as T;
      case 'runtime.start':
        this.state = 'running';
        return { ok: true } as T;
      default:
        throw new Error(`no ${method}`);
    }
  }
  /** A download finishes. */
  finish(id: string) {
    const d = this.downloads.find((x) => x.modelId === id)!;
    d.receivedBytes = d.totalBytes;
    d.state = 'completed';
    this.installed.push({ id, name: id, source: 'catalog' });
  }
}

const mirrors: AiMirror[] = [];
afterEach(() => {
  for (const m of mirrors.splice(0)) m.stop();
});

function pair(o: { standbyRole?: boolean } = {}) {
  const a = new FakeCore();
  const b = new FakeCore();
  const standby = new AiMirror({ core: b, send: async () => ({}), log: () => undefined });
  const active = new AiMirror({ core: a, send: async (p) => (o.standbyRole === false ? { absent: true } : standby.receive(JSON.parse(JSON.stringify(p)))), log: () => undefined, everyMs: 60_000 });
  mirrors.push(active, standby);
  return { a, b, active, standby };
}

describe('High availability: the AI on the standby', () => {
  it('has the same agents behind the chats, and says when the standby has no Hermes Agent', async () => {
    const p = pair();
    p.active.setActive(true);
    await p.active.flush();
    expect(p.b.calls).not.toContain('settings.update');
    expect(p.active.view()).toMatchObject({ state: 'caught-up' });
    expect(p.active.view().problems).toBeUndefined();
    p.a.ai = { agents: [{ kind: 'hermes', profile: 'server' }, { kind: 'fbrx' }], hermesForComputers: true };
    await p.active.flush();
    expect(p.b.ai).toEqual(p.a.ai);
    expect(p.active.view().problems).toEqual([expect.stringMatching(/^Hermes Agent is not installed on the standby/)]);
    p.b.hermes = { found: true, error: null };
    await p.active.flush();
    expect(p.active.view().problems).toBeUndefined();
    expect(p.b.calls.filter((c) => c === 'settings.update')).toHaveLength(1);
  });

  it('downloads the model the active server uses, loads it, and says how far it is', async () => {
    const p = pair();
    p.a.installed = [{ id: 'qwen3-8b', name: 'Qwen3 8B', source: 'catalog' }];
    p.a.using = 'qwen3-8b';
    p.a.state = 'running';
    p.active.setActive(true);
    await p.active.flush();
    expect(p.b.calls).toContain('runtime.download');
    expect(p.active.view()).toMatchObject({ state: 'copying', behindMs: null, problems: ['Downloading the model on the standby (0%)'] });
    // It does not hold up a switchover.
    expect(p.active.caughtUp()).toBe(true);
    p.b.downloads[0]!.receivedBytes = 40;
    await p.active.flush();
    expect(p.active.view().problems).toEqual(['Downloading the model on the standby (40%)']);
    expect(p.b.calls.filter((c) => c === 'runtime.download')).toHaveLength(1);
    p.b.finish('qwen3-8b');
    await p.active.flush();
    expect(p.b.using).toBe('qwen3-8b');
    expect(p.b.state).toBe('running');
    expect(p.active.view()).toMatchObject({ state: 'caught-up', behind: 0 });
    // The standby says when it last heard.
    expect(p.standby.view().currentAt).not.toBeNull();
  });

  it('says so when the model was added by hand on the active server', async () => {
    const p = pair();
    p.a.installed = [{ id: 'my-model', name: 'My model', source: 'imported' }];
    p.a.using = 'my-model';
    p.a.state = 'running';
    p.active.setActive(true);
    await p.active.flush();
    expect(p.active.view().problems).toEqual(['My model was added by hand on the other server: add it on this one too (AI, Models)']);
    expect(p.b.calls).not.toContain('runtime.download');
  });

  it('shows the AI as not copied while the standby has no AI role', async () => {
    const p = pair({ standbyRole: false });
    p.a.using = 'qwen3-8b';
    p.active.setActive(true);
    await p.active.flush();
    expect(p.active.view().state).toBe('absent');
  });
});
