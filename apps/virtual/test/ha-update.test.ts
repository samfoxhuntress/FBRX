import { describe, expect, it } from 'vitest';
import { PairUpdate, type PairOps, type ServerUpdater } from '../src/ha/update';

const store = () => {
  const m = new Map<string, string>();
  return { get: <T>(k: string) => (m.has(k) ? (JSON.parse(m.get(k)!) as T) : null), put: (k: string, v: unknown) => void (v === null ? m.delete(k) : m.set(k, JSON.stringify(v))) };
};

/** A pair in memory: what happens, in order. */
function pair(o: { partnerReady?: string | null; mine?: string | null; partnerComesBack?: boolean } = {}) {
  const log: string[] = [];
  const events: string[] = [];
  const s = { state: 'active', partner: { state: 'standby', version: '1.5.1' }, me: '1.5.1' };
  const updater: ServerUpdater = {
    installed: () => s.me,
    check: async () => (log.push('check here'), o.mine === undefined ? '1.6.0' : o.mine),
    commit: async () => void log.push('commit here'),
  };
  const ops: PairOps = {
    name: () => 'srv-1',
    partnerName: () => 'srv-2',
    state: () => s.state,
    partnerHello: async () => ({ ...s.partner }),
    partnerUpdate: async (step) => {
      log.push(`${step} there`);
      if (step === 'check') return { version: o.partnerReady === undefined ? '1.6.0' : o.partnerReady };
      // It restarts and comes back updated, as the standby.
      if (o.partnerComesBack !== false) setTimeout(() => (s.partner = { state: 'standby', version: '1.6.0' }), 30);
      return { version: null };
    },
    switchover: async () => {
      log.push('switchover');
      s.state = 'standby';
      s.partner.state = 'active';
    },
    event: (text) => void events.push(text),
  };
  const st = store();
  const u = new PairUpdate({ pair: ops, updater, store: st, log: () => undefined, waitMs: 500, pollMs: 10 });
  return { u, log, events, s, st, ops, updater };
}

const until = async (f: () => boolean) => {
  for (let i = 0; i < 400 && !f(); i++) await new Promise((r) => setTimeout(r, 10));
};

describe('High availability: updating the pair', () => {
  it('updates the standby first, switches over to it, then updates this server', async () => {
    const p = pair();
    expect(p.u.start('Sam').state).toBe('running');
    await until(() => p.log.includes('commit here'));
    expect(p.log).toEqual(['check here', 'check there', 'commit there', 'switchover', 'commit here']);
    expect(p.u.status().target).toBe('1.6.0');
    expect(p.u.status().steps.map((x) => x.text)).toEqual([
      'Sam started updating the pair',
      'FBRX Server 1.6.0 is ready on srv-2 and srv-1',
      'Updating srv-2, the standby',
      'srv-2 runs FBRX Server 1.6.0, and is the standby again',
      'Switching over to srv-2',
      'Updating srv-1: its console restarts',
    ]);
    // After its restart, this server says how it went.
    p.s.me = '1.6.0';
    const again = new PairUpdate({ pair: p.ops, updater: p.updater, store: p.st, log: () => undefined });
    expect(again.status()).toMatchObject({ state: 'done', target: '1.6.0' });
    expect(again.status().steps.at(-1)!.text).toBe('srv-1 runs FBRX Server 1.6.0: both servers are updated');
    expect(p.events).toEqual(['The pair runs FBRX Server 1.6.0']);
  });

  it('stops, and this server keeps serving, when the standby does not come back updated', async () => {
    const p = pair({ partnerComesBack: false });
    p.u.start('Sam');
    await until(() => p.u.status().state !== 'running');
    expect(p.u.status().state).toBe('failed');
    expect(p.log).not.toContain('switchover');
    expect(p.log).not.toContain('commit here');
    expect(p.u.status().steps.at(-1)!.text).toMatch(/^Stopped: srv-2 did not come back with FBRX Server 1\.6\.0 in time/);
    expect(p.s.state).toBe('active');
  });

  it('does nothing when both run the newest, and is started from the server that serves only', async () => {
    const p = pair({ partnerReady: null, mine: null });
    p.u.start('Sam');
    await until(() => p.u.status().state !== 'running');
    expect(p.u.status()).toMatchObject({ state: 'done' });
    expect(p.u.status().steps.at(-1)!.text).toBe('Both servers run FBRX Server 1.5.1, the newest');
    p.s.state = 'standby';
    expect(() => p.u.start('Sam')).toThrow(/from the server that serves/);
  });
});
