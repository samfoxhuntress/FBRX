import { useEffect, useMemo, useRef, useState } from 'react';
import type { AvailabilityIncident, AvailabilityReport, AvailabilityRole, HaEvent } from '@fbrx/shared';
import { Callout, Card, Empty, formatDate, Modal, Page, Select, Status, Table } from '@fbrx/ui';
import { api } from '../api';
import { KIND_TONE, KIND_WORDS } from './ha';

/** How long, in words a person reads at a glance: 2 s, 4 min 10 s, 3 h 5 min, 2 d 4 h. */
export function lasted(ms: number): string {
  const s = Math.round(ms / 1000);
  if (ms < 100) return 'under a second';
  if (ms < 10_000) return `${(ms / 1000).toFixed(1)} s`;
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return s % 60 ? `${m} min ${s % 60} s` : `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 48) return m % 60 ? `${h} h ${m % 60} min` : `${h} h`;
  return h % 24 ? `${Math.floor(h / 24)} d ${h % 24} h` : `${Math.floor(h / 24)} d`;
}

/** Uptime, never rounded up to 100% when there was any downtime. */
export function uptime(p: number | null): string {
  if (p === null) return '—';
  if (p >= 100) return '100%';
  const d = p >= 99.9 ? 3 : 2;
  return `${(Math.floor(p * 10 ** d) / 10 ** d).toFixed(d)}%`;
}

const monthName = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' });
const when = (iso: string) => new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' });
const STATE_WORDS = { up: 'Up', down: 'Down', none: 'Not recorded, or on standby' } as const;

/** Every outage of the month, any role, overlapping ones as one (a server that stopped is one outage, not five). */
function outagesTogether(roles: AvailabilityRole[]): number {
  const all = roles.flatMap((r) => r.outages.map((o) => [Date.parse(o.from), Date.parse(o.to)] as const)).sort((a, b) => a[0] - b[0]);
  let n = 0;
  let end = -Infinity;
  for (const [a, b] of all) {
    if (a > end) n++;
    end = Math.max(end, b);
  }
  return n;
}

export function AvailabilityPage() {
  const [month, setMonth] = useState<string | null>(null);
  const [r, setR] = useState<AvailabilityReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setError(null);
    api<AvailabilityReport>('GET', `/v1/availability${month ? `?month=${month}` : ''}`).then(
      (x) => live && setR(x),
      (e: Error) => live && setError(e.message),
    );
    return () => {
      live = false;
    };
  }, [month]);
  const lowest = useMemo(() => (r ? [...r.roles].filter((x) => x.uptimePct !== null).sort((a, b) => a.uptimePct! - b.uptimePct!)[0] : undefined), [r]);
  return (
    <Page
      title="Availability"
      description="Each role’s uptime, its outages, and every incident and switchover, month by month. In a pair, both servers count as one."
      actions={r && r.months.length > 0 ? <Select value={r.month} onChange={(e) => setMonth(e.target.value)} options={r.months.map((m) => ({ value: m, label: monthName(m) }))} style={{ width: 180 }} aria-label="Month" /> : undefined}
    >
      {error ? (
        <Callout tone="critical" title="The report did not load">{error}</Callout>
      ) : !r ? (
        <Empty title="Loading…" />
      ) : (
        <>
          {r.partnerMissing && <Callout tone="warning" title="Only this server’s half">{r.partnerMissing}</Callout>}
          <div className="av-tiles">
            <section className="fx-card fx-stat">
              <span className="fx-stat-label">Lowest uptime</span>
              <span className="fx-stat-value">{lowest ? uptime(lowest.uptimePct) : '—'}</span>
              <span className="fx-stat-foot">{lowest ? lowest.label : 'Nothing recorded yet'}</span>
            </section>
            <section className="fx-card fx-stat">
              <span className="fx-stat-label">Outages</span>
              <span className="fx-stat-value">{outagesTogether(r.roles)}</span>
              <span className="fx-stat-foot">{lasted(Math.max(0, ...r.roles.map((x) => x.downMs)))} down at most</span>
            </section>
            <section className="fx-card fx-stat">
              <span className="fx-stat-label">Incidents</span>
              <span className="fx-stat-value">{r.incidents.length}</span>
              <span className="fx-stat-foot">{r.incidents.filter((i) => i.severity === 'critical').length} critical</span>
            </section>
            <section className="fx-card fx-stat">
              <span className="fx-stat-label">Takeovers and switchovers</span>
              <span className="fx-stat-value">{r.events.length}</span>
              <span className="fx-stat-foot">{r.events.filter((e) => e.kind === 'takeover').length} unplanned</span>
            </section>
          </div>
          <Roles r={r} />
          <Outages roles={r.roles} />
          <Incidents incidents={r.incidents} servers={r.servers} />
          <Events events={r.events} servers={r.servers} />
        </>
      )}
    </Page>
  );
}

function Roles({ r }: { r: AvailabilityReport }) {
  const from = Date.parse(r.from);
  const span = Math.max(1, Date.parse(r.to) - from);
  const end = new Date(r.to);
  const days = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth() + 1, 0)).getUTCDate();
  const monthMs = days * 86_400_000;
  // Ticks on the 1st, 8th, 15th, 22nd and 29th, placed on the whole month (the current one is drawn up to now).
  const ticks = [1, 8, 15, 22, 29].filter((d) => d <= days).map((d) => ({ d, at: ((d - 1) * 86_400_000) / monthMs }));
  const scale = span / monthMs;
  return (
    <Card title="Roles" subtitle={`${monthName(r.month)}${r.servers.length > 1 ? `, ${r.servers.join(' and ')} together` : ''}. A role is down while its server is not running, while a critical alert about it is open, and in the gap a takeover leaves.`}>
      {!r.roles.length ? (
        <Empty title="Nothing recorded this month" />
      ) : (
        <div className="av-roles">
          {r.roles.map((role) => (
            <div className="av-role" key={role.role}>
              <div className="av-role-name">
                <b>{role.label}</b>
                <span className="fx-muted">{role.downMs ? `${lasted(role.downMs)} down` : role.uptimePct === null ? 'Not recorded' : 'No downtime'}</span>
              </div>
              <div className="av-role-pct">{uptime(role.uptimePct)}</div>
              <Timeline role={role} from={from} span={span} scale={scale} />
            </div>
          ))}
          <div className="av-role av-axis" aria-hidden>
            <div />
            <div />
            <div className="av-ticks">
              {ticks.map((t) => (
                <span key={t.d} style={{ left: `${t.at * 100}%` }}>
                  {new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), t.d)).toLocaleDateString(undefined, { day: 'numeric', month: 'short', timeZone: 'UTC' })}
                </span>
              ))}
            </div>
          </div>
          <div className="av-legend">
            <span><i className="av-key up" /> Up</span>
            <span><i className="av-key down" /> Down</span>
            <span><i className="av-key none" /> Not recorded, or on standby</span>
          </div>
        </div>
      )}
    </Card>
  );
}

/** A role's month as one bar: up, down (always wide enough to see) and nothing recorded, with what is under the pointer. */
function Timeline({ role, from, span, scale }: { role: AvailabilityRole; from: number; span: number; scale: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const [tip, setTip] = useState<{ x: number; band: AvailabilityRole['bands'][number] } | null>(null);
  const move = (e: React.MouseEvent) => {
    const box = ref.current!.getBoundingClientRect();
    const x = Math.min(Math.max(0, e.clientX - box.left), box.width);
    const t = from + (x / box.width / scale) * span;
    // The band under the pointer; a short outage near it wins (it would be too thin to hit).
    const slack = (6 / box.width / scale) * span;
    const near = role.bands.find((b) => b.state === 'down' && Date.parse(b.from) - slack <= t && Date.parse(b.to) + slack >= t);
    const band = near ?? role.bands.find((b) => Date.parse(b.from) <= t && Date.parse(b.to) > t);
    setTip(band ? { x, band } : null);
  };
  return (
    <div className="av-track" ref={ref} onMouseMove={move} onMouseLeave={() => setTip(null)} role="img" aria-label={`${role.label}: ${uptime(role.uptimePct)} up, ${role.outages.length} outage${role.outages.length === 1 ? '' : 's'}`}>
      <div className="av-bar" style={{ width: `${scale * 100}%` }}>
        {role.bands.map((b) => {
          const w = ((Date.parse(b.to) - Date.parse(b.from)) / span) * 100;
          return <span key={b.from} className={`av-band ${b.state}`} style={{ left: `${((Date.parse(b.from) - from) / span) * 100}%`, width: `${w}%` }} />;
        })}
      </div>
      {tip && (
        <div className="av-tip" style={{ left: tip.x }}>
          <b>{STATE_WORDS[tip.band.state]}</b>
          <span>
            {when(tip.band.from)} – {when(tip.band.to)} ({lasted(Date.parse(tip.band.to) - Date.parse(tip.band.from))})
          </span>
          {tip.band.state === 'down' && <span>{role.outages.find((o) => o.from === tip.band.from)?.why ?? ''}</span>}
        </div>
      )}
    </div>
  );
}

function Outages({ roles }: { roles: AvailabilityRole[] }) {
  const rows = roles.flatMap((r) => r.outages.map((o) => ({ ...o, role: r.label }))).sort((a, b) => a.from.localeCompare(b.from));
  if (!rows.length) return null;
  return (
    <Card title="Outages" subtitle="Each time a role was down, with why." flush>
      <Table<(typeof rows)[number]>
        rows={rows}
        rowKey={(o) => `${o.role}-${o.from}`}
        columns={[
          { key: 'w', header: 'When', width: 190, render: (o) => <span title={formatDate(o.from)}>{when(o.from)}</span> },
          { key: 'r', header: 'Role', width: 160, render: (o) => <b>{o.role}</b> },
          { key: 'l', header: 'For', width: 120, render: (o) => lasted(o.ms) },
          { key: 'y', header: 'Why', render: (o) => o.why ?? <span className="fx-muted">Not known</span> },
        ]}
      />
    </Card>
  );
}

const TONE = { info: 'neutral', warning: 'warning', critical: 'critical' } as const;

function Incidents({ incidents, servers }: { incidents: AvailabilityIncident[]; servers: string[] }) {
  if (!incidents.length) return <Card title="Incidents"><p className="fx-secondary">No warnings or critical alerts this month.</p></Card>;
  return (
    <Card title="Incidents" subtitle="Warnings and critical alerts, and how long each lasted." flush>
      <Table<AvailabilityIncident>
        rows={incidents}
        rowKey={(i) => `${i.server}-${i.id}`}
        columns={[
          { key: 'w', header: 'When', width: 190, render: (i) => <span title={formatDate(i.startedAt)}>{when(i.startedAt)}</span> },
          { key: 's', header: '', width: 110, render: (i) => <Status tone={TONE[i.severity]}>{i.severity === 'critical' ? 'Critical' : 'Warning'}</Status> },
          { key: 't', header: 'What', render: (i) => <>{i.title}{servers.length > 1 && <small className="fx-muted"> · {i.server}</small>}</> },
          { key: 'l', header: 'For', width: 140, render: (i) => (i.endedAt ? lasted(i.ms) : <Status tone="warning">Still open</Status>) },
        ]}
      />
    </Card>
  );
}

function Events({ events, servers }: { events: Array<HaEvent & { server: string }>; servers: string[] }) {
  const [open, setOpen] = useState<(HaEvent & { server: string }) | null>(null);
  if (!events.length) return null;
  return (
    <Card title="Takeovers and switchovers" subtitle="Click one for what happened, step by step." flush>
      <Table<HaEvent & { server: string }>
        rows={events}
        rowKey={(e) => `${e.server}-${e.id}`}
        onRowClick={(e) => e.steps.length && setOpen(e)}
        columns={[
          { key: 'w', header: 'When', width: 190, render: (e) => <span title={formatDate(e.at)}>{when(e.at)}</span> },
          { key: 'k', header: '', width: 140, render: (e) => <Status tone={KIND_TONE[e.kind] ?? 'neutral'}>{KIND_WORDS[e.kind]}</Status> },
          { key: 't', header: 'What', render: (e) => <>{e.text}{servers.length > 1 && <small className="fx-muted"> · {e.server}</small>}</> },
        ]}
      />
      {open && (
        <Modal title={open.text} description={formatDate(open.at)} onClose={() => setOpen(null)}>
          <ol className="ha-steps">
            {open.steps.map((s, i) => (
              <li key={i}>
                <span className="ha-steps-at">{new Date(s.at).toLocaleTimeString()}</span>
                <span>{s.text}</span>
              </li>
            ))}
          </ol>
        </Modal>
      )}
    </Card>
  );
}
