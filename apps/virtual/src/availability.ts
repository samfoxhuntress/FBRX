import { z } from 'zod';
import {
  mergeRole,
  monthBounds,
  monthOf,
  SERVER_ROLE_CATALOG,
  type AvailabilityIncident,
  type AvailabilityReport,
  type AvailabilitySpan,
  type AvailabilityState,
  type FbrxAlert,
  type HaEvent,
} from '@fbrx/shared';
import type { Db } from '@fbrx/shared/node';

/** The roles are looked at this often; the log notes it is still running more often, to time a stop closely. */
const SAMPLE_MS = 10_000;
const SEEN_MS = 2_000;
/** A gap longer than this between the last note and a start is time the server was not running. */
const GAP_MS = 3 * SEEN_MS;
const KEEP_MONTHS = 13;

export interface AvailabilityLogOptions {
  db: Db;
  /** The roles this server has now. */
  roles: () => string[];
  /** A role's state now: standby (the pair's other server serves), down (and why), or up. */
  probe: (role: string) => { state: AvailabilityState; why?: string | null };
  log: (level: 'info' | 'warn' | 'error', msg: string) => void;
  now?: () => number;
}

interface Row {
  id: number;
  role: string;
  state: AvailabilityState;
  why: string | null;
  since: string;
  until: string | null;
  seen: string;
}

/**
 * This server's availability log: each role's state as it changes (up, down, standby), kept for a year. A stretch is
 * open while it lasts and noted as still running every two seconds, so after a stop (a restart, a power cut) the log
 * knows when it stopped and counts the time until it started again as down.
 */
export class AvailabilityLog {
  private timers: NodeJS.Timeout[] = [];

  constructor(private readonly o: AvailabilityLogOptions) {
    o.db.exec(`CREATE TABLE IF NOT EXISTS availability (
      id INTEGER PRIMARY KEY AUTOINCREMENT, role TEXT NOT NULL, state TEXT NOT NULL, why TEXT,
      since TEXT NOT NULL, until TEXT, seen TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS availability_since ON availability (since);
    CREATE INDEX IF NOT EXISTS availability_open ON availability (role, until);`);
  }

  private now(): number {
    return this.o.now?.() ?? Date.now();
  }

  private iso(ms = this.now()): string {
    return new Date(ms).toISOString();
  }

  start(): void {
    this.recover();
    this.sample();
    const every = (ms: number, fn: () => void) => {
      const t = setInterval(() => {
        try {
          fn();
        } catch (e) {
          this.o.log('warn', `Availability: ${(e as Error).message}`);
        }
      }, ms);
      t.unref?.();
      this.timers.push(t);
    };
    every(SAMPLE_MS, () => this.sample());
    every(SEEN_MS, () => this.o.db.run('UPDATE availability SET seen = ? WHERE until IS NULL', this.iso()));
    every(24 * 3600_000, () => this.prune());
  }

  stop(): void {
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
    // A clean stop: the stretches end now, and the time until the next start counts as down.
    this.o.db.run('UPDATE availability SET seen = ? WHERE until IS NULL', this.iso());
  }

  /** At start: what was open when the server stopped ends where it was last noted, and the time since is down. */
  private recover(): void {
    const open = this.o.db.all<Row>('SELECT * FROM availability WHERE until IS NULL');
    if (!open.length) return;
    const now = this.now();
    this.o.db.tx(() => {
      for (const r of open) {
        this.o.db.run('UPDATE availability SET until = ? WHERE id = ?', r.seen, r.id);
        // Down only where it was serving: a standby that stopped left nothing undone.
        if (r.state !== 'standby' && now - Date.parse(r.seen) > GAP_MS) {
          this.o.db.run('INSERT INTO availability (role, state, why, since, until, seen) VALUES (?, ?, ?, ?, ?, ?)', r.role, 'down', 'FBRX Server was not running (a restart or a power cut)', r.seen, this.iso(now), this.iso(now));
        }
      }
    });
  }

  /** Looks at each role now and notes a change. */
  sample(): void {
    const roles = this.o.roles();
    const now = this.iso();
    const open = new Map(this.o.db.all<Row>('SELECT * FROM availability WHERE until IS NULL').map((r) => [r.role, r]));
    this.o.db.tx(() => {
      for (const role of roles) {
        const p = this.o.probe(role);
        const why = p.state === 'down' ? (p.why ?? null) : null;
        const was = open.get(role);
        if (was && was.state === p.state && (was.why ?? null) === why) continue;
        if (was) this.o.db.run('UPDATE availability SET until = ?, seen = ? WHERE id = ?', now, now, was.id);
        this.o.db.run('INSERT INTO availability (role, state, why, since, until, seen) VALUES (?, ?, ?, ?, NULL, ?)', role, p.state, why, now, now);
      }
      // A role taken off the server: its stretch ends.
      for (const [role, r] of open) if (!roles.includes(role)) this.o.db.run('UPDATE availability SET until = ?, seen = ? WHERE id = ?', now, now, r.id);
    });
  }

  /**
   * A takeover's gap: nothing served from the moment the partner fell silent until this server served. Noted as down
   * for each role here, so the report counts it even when the other server never comes back.
   */
  gap(fromIso: string, why: string): void {
    const to = this.iso();
    if (Date.parse(fromIso) >= Date.parse(to)) return;
    this.o.db.tx(() => {
      for (const role of this.o.roles()) this.o.db.run('INSERT INTO availability (role, state, why, since, until, seen) VALUES (?, ?, ?, ?, ?, ?)', role, 'down', why, fromIso, to, to);
    });
  }

  /** The stretches that overlap [from, to), open ones ending now. */
  spans(server: string, from: Date, to: Date): AvailabilitySpan[] {
    const now = this.iso();
    return this.o.db
      .all<Row>('SELECT * FROM availability WHERE since < ? AND (until IS NULL OR until > ?) ORDER BY since, id', to.toISOString(), from.toISOString())
      .map((r) => ({ role: r.role, server, state: r.state, from: r.since, to: r.until ?? now, why: r.why }));
  }

  /** Months with something noted, newest first. */
  months(): string[] {
    const first = this.o.db.get<{ since: string }>('SELECT since FROM availability ORDER BY since LIMIT 1');
    if (!first) return [monthOf(new Date(this.now()))];
    const out: string[] = [];
    const d = new Date(Date.parse(first.since));
    const end = new Date(this.now());
    for (let y = d.getUTCFullYear(), m = d.getUTCMonth(); y < end.getUTCFullYear() || (y === end.getUTCFullYear() && m <= end.getUTCMonth()); m === 11 ? (y++, (m = 0)) : m++) out.push(monthOf(new Date(Date.UTC(y, m, 1))));
    return out.reverse();
  }

  private prune(): void {
    const d = new Date(this.now());
    const cut = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - KEEP_MONTHS, 1)).toISOString();
    this.o.db.run('DELETE FROM availability WHERE until IS NOT NULL AND until < ?', cut);
  }
}

/** One server's half of a month's report: its log, its incidents, what happened to the pair there. */
export interface AvailabilityPart {
  server: string;
  spans: AvailabilitySpan[];
  incidents: AvailabilityIncident[];
  events: Array<HaEvent & { server: string }>;
  months: string[];
}

const when = z.string().refine((x) => !Number.isNaN(Date.parse(x)));
/** The partner's half, as it arrives. */
export const AvailabilityPartSchema = z.object({
  server: z.string().max(253),
  spans: z.array(z.object({ role: z.string().max(40), server: z.string().max(253), state: z.enum(['up', 'down', 'standby']), from: when, to: when, why: z.string().max(300).nullable() })).max(50_000),
  incidents: z.array(z.object({ id: z.string().max(64), server: z.string().max(253), role: z.string().max(64).nullable(), severity: z.enum(['info', 'warning', 'critical']), title: z.string().max(200), startedAt: when, endedAt: when.nullable(), ms: z.number() })).max(5000),
  events: z.array(z.object({ id: z.number(), at: when, kind: z.string().max(40), text: z.string().max(2000), steps: z.array(z.object({ at: when, text: z.string().max(300) })).max(60), server: z.string().max(253) })).max(2000),
  months: z.array(z.string().regex(/^\d{4}-\d{2}$/)).max(200),
});

/** The period a month's report covers: the month, up to now for the current one (null: it has not begun). */
export function reportPeriod(month: string, now: number): { from: Date; to: Date } | null {
  const { from, to } = monthBounds(month);
  if (from.getTime() > now) return null;
  return { from, to: new Date(Math.min(to.getTime(), now)) };
}

/** This server's half of a month's report. */
export function availabilityPart(o: { server: string; log: AvailabilityLog; alerts: (from: Date, to: Date) => FbrxAlert[]; events: (from: Date, to: Date) => HaEvent[]; month: string; now: number }): AvailabilityPart {
  const period = reportPeriod(o.month, o.now);
  if (!period) return { server: o.server, spans: [], incidents: [], events: [], months: o.log.months() };
  const { from, to } = period;
  const incidents = o
    .alerts(from, to)
    // Warnings and critical alerts are incidents; information (a switchover, a device that joined) is not.
    .filter((a) => a.severity !== 'info')
    .map((a): AvailabilityIncident => {
      const end = a.endedAt ? Math.min(Date.parse(a.endedAt), to.getTime()) : to.getTime();
      return { id: a.id, server: o.server, role: a.source.role ?? null, severity: a.severity, title: a.title, startedAt: a.startedAt, endedAt: a.endedAt ?? null, ms: Math.max(0, end - Math.max(Date.parse(a.startedAt), from.getTime())) };
    });
  const events = o
    .events(from, to)
    .filter((e) => ['takeover', 'switchover', 'handback', 'stopped', 'both-active'].includes(e.kind))
    .map((e) => ({ ...e, server: o.server }));
  return { server: o.server, spans: o.log.spans(o.server, from, to), incidents, events, months: o.log.months() };
}

const ROLE_ORDER = ['gate', 'minidome', 'files', 'command', 'directory', 'ai', 'virtual', 'time', 'dns'];

export function roleLabel(role: string): string {
  if (role === 'directory') return 'FBRX directory';
  return SERVER_ROLE_CATALOG.find((r) => r.id === role)?.name ?? role;
}

/** A month's report on this server: its half, and the partner's when paired (or why it is missing). */
export async function monthReport(
  o: { part: (month: string) => AvailabilityPart; ha: { pairNet(): unknown; partnerAvailability(month: string): Promise<unknown>; partnerName(): string | null; serverName(): string } },
  month: string,
  now: number,
): Promise<AvailabilityReport> {
  const parts: AvailabilityPart[] = [o.part(month)];
  let missing: string | null = null;
  if (o.ha.pairNet()) {
    try {
      parts.push(AvailabilityPartSchema.parse(await o.ha.partnerAvailability(month)) as AvailabilityPart);
    } catch (e) {
      missing = `${o.ha.partnerName() ?? 'The other server'} did not send its half (${(e as Error).message}): this is ${o.ha.serverName()}'s alone.`;
    }
  }
  return availabilityReport(month, now, parts, missing);
}

/** The month's report from both servers' halves (this one first). */
export function availabilityReport(month: string, now: number, parts: AvailabilityPart[], partnerMissing: string | null): AvailabilityReport {
  const period = reportPeriod(month, now) ?? { from: monthBounds(month).from, to: monthBounds(month).from };
  const spans = parts.flatMap((p) => p.spans);
  const rank = (r: string) => (ROLE_ORDER.includes(r) ? ROLE_ORDER.indexOf(r) : ROLE_ORDER.length);
  const roles = [...new Set(spans.map((x) => x.role))].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  return {
    month,
    from: period.from.toISOString(),
    to: period.to.toISOString(),
    months: [...new Set([monthOf(new Date(now)), ...parts.flatMap((p) => p.months)])].sort().reverse(),
    servers: parts.map((p) => p.server),
    partnerMissing,
    roles: roles.map((r) => mergeRole(r, roleLabel(r), spans, period.from, period.to)),
    incidents: parts.flatMap((p) => p.incidents).sort((a, b) => a.startedAt.localeCompare(b.startedAt)),
    events: parts.flatMap((p) => p.events).sort((a, b) => a.at.localeCompare(b.at)),
  };
}
