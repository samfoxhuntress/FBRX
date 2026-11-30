import { z } from 'zod';
import type { HaEvent } from './ha';

/**
 * FBRX Server's availability report: for a month, each role's uptime, its outages, every incident and every takeover
 * or switchover. Each server keeps a log of its roles' states as they change; in a pair, the report merges both servers'
 * logs, so a role counts as up while either server serves it.
 *
 * A role is "down" while its server is not running (a restart, a power cut), while a critical alert about it is open,
 * and in the gap a takeover leaves (from the moment the partner fell silent until the standby serves). "Standby" (the
 * pair's other server serves) and time nothing was recorded count neither way.
 */
export type AvailabilityState = 'up' | 'down' | 'standby';

/** One stretch of one role on one server, from (inclusive) to (exclusive). */
export interface AvailabilitySpan {
  role: string;
  server: string;
  state: AvailabilityState;
  from: string;
  to: string;
  why: string | null;
}

/** A role over the period, the pair counted as one. */
export interface AvailabilityRole {
  role: string;
  label: string;
  /** Time it served, and time it should have and did not (ms). */
  upMs: number;
  downMs: number;
  /** upMs out of upMs + downMs, as a percentage; null when there is nothing to count. */
  uptimePct: number | null;
  /** Each time it was down, in order. */
  outages: Array<{ from: string; to: string; ms: number; why: string | null }>;
  /** The period in order, for drawing: up, down, or nothing recorded (standby counts here too). */
  bands: Array<{ from: string; to: string; state: 'up' | 'down' | 'none' }>;
}

export interface AvailabilityIncident {
  id: string;
  server: string;
  role: string | null;
  severity: 'info' | 'warning' | 'critical';
  title: string;
  startedAt: string;
  endedAt: string | null;
  /** How long it lasted (to the end of the period when still open). */
  ms: number;
}

export interface AvailabilityReport {
  /** The month, as 2026-11. */
  month: string;
  from: string;
  /** The end of the month, or now for the current one. */
  to: string;
  /** Months with something recorded, newest first. */
  months: string[];
  /** The servers whose logs it merges (this one first). */
  servers: string[];
  /** Why the partner's log is missing (it did not answer), when paired. */
  partnerMissing: string | null;
  roles: AvailabilityRole[];
  incidents: AvailabilityIncident[];
  /** Takeovers, switchovers and hand-backs, both servers', in order. */
  events: Array<HaEvent & { server: string }>;
}

/** A month's bounds (UTC): its first instant, and the first of the next. */
export function monthBounds(month: string): { from: Date; to: Date } {
  const m = /^(\d{4})-(\d{2})$/.exec(month);
  if (!m) throw new Error(`Not a month: ${month} (like 2026-11)`);
  const y = Number(m[1]);
  const mo = Number(m[2]) - 1;
  if (mo < 0 || mo > 11) throw new Error(`Not a month: ${month} (like 2026-11)`);
  return { from: new Date(Date.UTC(y, mo, 1)), to: new Date(Date.UTC(y, mo + 1, 1)) };
}

export const monthOf = (d: Date) => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;

/**
 * One role over [from, to), from the spans of every server: up where any server had it up, down where one had it down
 * and none up, nothing where none recorded it (or all were on standby).
 */
export function mergeRole(role: string, label: string, spans: AvailabilitySpan[], from: Date, to: Date): AvailabilityRole {
  const lo = from.getTime();
  const hi = to.getTime();
  const mine = spans
    .filter((s) => s.role === role)
    .map((s) => ({ ...s, a: Math.max(lo, Date.parse(s.from)), b: Math.min(hi, Date.parse(s.to)) }))
    .filter((s) => s.b > s.a);
  const cuts = [...new Set([lo, hi, ...mine.flatMap((s) => [s.a, s.b])])].sort((x, y) => x - y);
  const bands: AvailabilityRole['bands'] = [];
  const outages: AvailabilityRole['outages'] = [];
  let upMs = 0;
  let downMs = 0;
  for (let i = 0; i + 1 < cuts.length; i++) {
    const a = cuts[i]!;
    const b = cuts[i + 1]!;
    const here = mine.filter((s) => s.a <= a && s.b >= b);
    const state: 'up' | 'down' | 'none' = here.some((s) => s.state === 'up') ? 'up' : here.some((s) => s.state === 'down') ? 'down' : 'none';
    if (state === 'up') upMs += b - a;
    if (state === 'down') downMs += b - a;
    const last = bands.at(-1);
    if (last && last.state === state && Date.parse(last.to) === a) last.to = new Date(b).toISOString();
    else bands.push({ from: new Date(a).toISOString(), to: new Date(b).toISOString(), state });
    if (state === 'down') {
      // Each server's reason (one stopped, the other took over), once each.
      const whys = [...new Set(here.filter((s) => s.state === 'down' && s.why).map((s) => s.why!))];
      const o = outages.at(-1);
      if (o && Date.parse(o.to) === a) {
        o.to = new Date(b).toISOString();
        o.ms += b - a;
        const known = o.why ? o.why.split('; ') : [];
        const more = whys.filter((w) => !known.includes(w));
        if (more.length) o.why = [...known, ...more].join('; ');
      } else outages.push({ from: new Date(a).toISOString(), to: new Date(b).toISOString(), ms: b - a, why: whys.length ? whys.join('; ') : null });
    }
  }
  return { role, label, upMs, downMs, uptimePct: upMs + downMs > 0 ? (upMs / (upMs + downMs)) * 100 : null, outages, bands };
}

const when = z.string().refine((x) => !Number.isNaN(Date.parse(x)), 'a date and time (ISO 8601)');
const MONTH = /^\d{4}-\d{2}$/;

/** A report as a server sends it to FBRX Command (checked there before it is kept). */
export const AvailabilityReportSchema = z.object({
  month: z.string().regex(MONTH),
  from: when,
  to: when,
  months: z.array(z.string().regex(MONTH)).max(240),
  servers: z.array(z.string().min(1).max(253)).min(1).max(2),
  partnerMissing: z.string().max(600).nullable(),
  roles: z
    .array(
      z.object({
        role: z.string().max(40),
        label: z.string().max(80),
        upMs: z.number().min(0),
        downMs: z.number().min(0),
        uptimePct: z.number().min(0).max(100).nullable(),
        outages: z.array(z.object({ from: when, to: when, ms: z.number().min(0), why: z.string().max(1200).nullable() })).max(2000),
        bands: z.array(z.object({ from: when, to: when, state: z.enum(['up', 'down', 'none']) })).max(5000),
      }),
    )
    .max(20),
  incidents: z
    .array(z.object({ id: z.string().max(64), server: z.string().max(253), role: z.string().max(64).nullable(), severity: z.enum(['info', 'warning', 'critical']), title: z.string().max(200), startedAt: when, endedAt: when.nullable(), ms: z.number().min(0) }))
    .max(5000),
  events: z
    .array(z.object({ id: z.number(), at: when, kind: z.string().max(40), text: z.string().max(2000), steps: z.array(z.object({ at: when, text: z.string().max(300) })).max(60), server: z.string().max(253) }))
    .max(2000),
});

/** FBRX Command's availability page: the latest report each server (or pair) sent for a month. */
export interface OrgAvailability {
  month: string;
  /** Months with reports, newest first. */
  months: string[];
  reports: Array<{ servers: string; receivedAt: string; report: AvailabilityReport }>;
}
