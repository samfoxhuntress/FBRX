import { describe, expect, it } from 'vitest';
import { mergeRole, monthBounds, type AvailabilitySpan } from '@fbrx/shared';
import { Db } from '@fbrx/shared/node';
import { AvailabilityLog, availabilityPart, availabilityReport } from '../src/availability';

const T = (s: string) => `2026-11-${s}Z`;
const span = (server: string, state: AvailabilitySpan['state'], from: string, to: string, why: string | null = null): AvailabilitySpan => ({ role: 'files', server, state, from: T(from), to: T(to), why });

describe('the availability report', () => {
  it('counts a role up while either server of the pair serves it, and down only where neither does', () => {
    const { from } = monthBounds('2026-11');
    const to = new Date(T('03T00:00:00.000'));
    const r = mergeRole(
      'files',
      'File server',
      [
        // A serves until a power cut at 10:00 on the 2nd; B takes over at 10:00:02.
        span('a', 'up', '01T00:00:00.000', '02T10:00:00.000'),
        span('a', 'down', '02T10:00:00.000', '02T12:00:00.000', 'FBRX Server was not running (a restart or a power cut)'),
        span('a', 'standby', '02T12:00:00.000', '03T00:00:00.000'),
        span('b', 'standby', '01T00:00:00.000', '02T10:00:00.000'),
        span('b', 'down', '02T10:00:00.000', '02T10:00:02.000', 'a fell silent'),
        span('b', 'up', '02T10:00:02.000', '03T00:00:00.000'),
      ],
      from,
      to,
    );
    expect(r.downMs).toBe(2000);
    expect(r.upMs).toBe(2 * 86_400_000 - 2000);
    expect(r.uptimePct).toBeCloseTo(99.9988, 3);
    expect(r.outages).toEqual([{ from: T('02T10:00:00.000'), to: T('02T10:00:02.000'), ms: 2000, why: 'FBRX Server was not running (a restart or a power cut); a fell silent' }]);
    expect(r.bands.map((b) => b.state)).toEqual(['up', 'down', 'up']);
  });

  it('counts nothing where nothing was recorded, and says so', () => {
    const { from } = monthBounds('2026-11');
    const r = mergeRole('gate', 'FBRX Gate', [], from, new Date(T('02T00:00:00.000')));
    expect(r).toMatchObject({ upMs: 0, downMs: 0, uptimePct: null, outages: [], bands: [{ state: 'none' }] });
  });

  it('logs each change, the time a stopped server was not running, and the gap of a takeover', () => {
    const db = new Db(':memory:');
    let now = Date.parse(T('10T08:00:00.000'));
    let state: 'up' | 'down' | 'standby' = 'up';
    const log = new AvailabilityLog({ db, roles: () => ['files', 'gate'], probe: (role) => (role === 'gate' && state === 'down' ? { state: 'down', why: 'The internet port is down' } : { state: state === 'down' ? 'up' : state }), log: () => undefined, now: () => now });
    log.sample();
    now += 60_000;
    state = 'down';
    log.sample();
    now += 120_000;
    state = 'up';
    log.sample();
    // A stop: last noted at 08:03, started again at 08:13.
    now += 60_000;
    db.run('UPDATE availability SET seen = ? WHERE until IS NULL', new Date(now).toISOString());
    now += 10 * 60_000;
    const again = new AvailabilityLog({ db, roles: () => ['files', 'gate'], probe: () => ({ state: 'standby' }), log: () => undefined, now: () => now });
    (again as unknown as { recover(): void }).recover();
    again.sample();
    // A takeover two minutes later: the partner fell silent a second and a half before.
    now += 120_000;
    again.gap(new Date(now - 1500).toISOString(), 'srv-2 fell silent');
    const spans = again.spans('srv-1', monthBounds('2026-11').from, new Date(now));
    const gate = mergeRole('gate', 'FBRX Gate', spans, new Date(T('10T08:00:00.000')), new Date(now));
    expect(gate.outages.map((o) => [o.from.slice(11, 19), o.ms / 1000, o.why])).toEqual([
      ['08:01:00', 120, 'The internet port is down'],
      ['08:04:00', 600, 'FBRX Server was not running (a restart or a power cut)'],
      ['08:15:58', 1.5, 'srv-2 fell silent'],
    ]);
    const files = mergeRole('files', 'File server', spans, new Date(T('10T08:00:00.000')), new Date(now));
    expect(files.downMs).toBe(600_000 + 1500);
    expect(again.months()).toEqual(['2026-11']);
  });

  it('puts both servers’ halves together, with the incidents and what happened to the pair', () => {
    const db = new Db(':memory:');
    const now = Date.parse(T('20T00:00:00.000'));
    const log = new AvailabilityLog({ db, roles: () => ['files'], probe: () => ({ state: 'up' }), log: () => undefined, now: () => now - 86_400_000 });
    log.sample();
    const part = availabilityPart({
      server: 'srv-1',
      log,
      alerts: () => [
        { v: 1, id: 'a1', key: 'k', state: 'resolved', severity: 'critical', source: { app: 'fbrx-server', host: 'srv-1', role: 'files' }, rule: 'r', title: 'The shares are not offered', startedAt: T('18T10:00:00.000'), endedAt: T('18T10:05:00.000'), sentAt: T('18T10:00:00.000') },
        { v: 1, id: 'a2', key: 'k2', state: 'event', severity: 'info', source: { app: 'fbrx-server', host: 'srv-1' }, rule: 'ha_switchover', title: 'Switched over', startedAt: T('18T11:00:00.000'), sentAt: T('18T11:00:00.000') },
      ],
      events: () => [{ id: 3, at: T('18T11:00:00.000'), kind: 'switchover', text: 'Switched over to srv-2', steps: [] }, { id: 4, at: T('18T11:00:00.000'), kind: 'paired', text: 'Paired', steps: [] }],
      month: '2026-11',
      now,
    });
    expect(part.incidents.map((i) => [i.id, i.ms])).toEqual([['a1', 300_000]]);
    expect(part.events.map((e) => e.kind)).toEqual(['switchover']);
    const r = availabilityReport('2026-11', now, [part, { server: 'srv-2', spans: [], incidents: [], events: [{ id: 9, at: T('18T12:00:00.000'), kind: 'handback', text: 'Handed back', steps: [], server: 'srv-2' }], months: ['2026-10'] }], null);
    expect(r.servers).toEqual(['srv-1', 'srv-2']);
    expect(r.months).toEqual(['2026-11', '2026-10']);
    expect(r.roles.map((x) => [x.role, x.label, x.downMs])).toEqual([['files', 'File server', 0]]);
    expect(r.events.map((e) => [e.server, e.kind])).toEqual([['srv-1', 'switchover'], ['srv-2', 'handback']]);
    expect(r.to).toBe(T('20T00:00:00.000'));
  });
});
