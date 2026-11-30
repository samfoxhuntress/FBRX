import { useState } from 'react';
import type { OrgAvailability } from '@fbrx/shared';
import { availabilityMonthName, AvailabilityView, Callout, Empty, lowestUptime, Page, Select, Tabs, timeAgo, uptime } from '@fbrx/ui';
import { useQuery } from '../state';

/**
 * The monthly availability report of the organization's FBRX Servers: each server (a pair as one) sends its own with
 * its alerts, every hour; this shows the latest of each, drawn as on the server's console.
 */
export function AvailabilityPage() {
  const [month, setMonth] = useState<string | null>(null);
  const [pick, setPick] = useState<string | null>(null);
  const q = useQuery<OrgAvailability>(`/v1/admin/availability${month ? `?month=${month}` : ''}`, [month]);
  const d = q.data;
  const shown = d?.reports.find((r) => r.servers === pick) ?? d?.reports[0];
  return (
    <Page
      title="Availability"
      description="Each FBRX Server’s uptime by role, its outages, and every incident and switchover, month by month. A pair counts as one."
      actions={d && d.months.length > 0 ? <Select value={d.month} onChange={(e) => (setMonth(e.target.value), setPick(null))} options={d.months.map((m) => ({ value: m, label: availabilityMonthName(m) }))} style={{ width: 180 }} aria-label="Month" /> : undefined}
    >
      {q.error ? (
        <Callout tone="critical" title="The reports did not load">{q.error}</Callout>
      ) : !d ? (
        <Empty title="Loading…" />
      ) : !d.reports.length ? (
        <Empty title="No reports yet">An FBRX Server sends its report here every hour once its alerts come to FBRX Command (Alerts → From FBRX Servers): give it this organization’s address and secret as its webhook.</Empty>
      ) : (
        <>
          {d.reports.length > 1 && <Tabs active={shown!.servers} onChange={setPick} tabs={d.reports.map((r) => ({ id: r.servers, label: `${r.servers} · ${uptime(lowestUptime(r.report))}` }))} />}
          <p className="fx-muted" style={{ margin: 0 }}>
            {shown!.servers} · sent {timeAgo(shown!.receivedAt)}
          </p>
          {shown!.report.partnerMissing && <Callout tone="warning" title="Only one server’s half">{shown!.report.partnerMissing}</Callout>}
          <AvailabilityView report={shown!.report} />
        </>
      )}
    </Page>
  );
}
