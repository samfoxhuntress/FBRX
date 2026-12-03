import { useEffect, useState, type ReactNode } from 'react';
import type { AvailabilityReport } from '@fbrx/shared';
import { availabilityMonthName, AvailabilityView, Callout, Empty, Page, Select, Tabs } from '@fbrx/ui';
import { api } from '../api';
import { useRoute } from '../state';
import { HaPage } from './ha';

/**
 * Availability, one page (two before 2.7.1): the report (each role's uptime and every incident, for one server or a
 * pair) and High availability (pairing two servers, and how the pair stands). ha opens its second tab.
 */
export function AvailabilityHub({ tab }: { tab?: string }) {
  const [, go] = useRoute();
  const active = tab === 'pair' ? 'pair' : 'report';
  const tabs = (
    <Tabs
      active={active}
      onChange={(t) => go('availability', t === 'report' ? undefined : t)}
      tabs={[
        { id: 'report', label: 'Report' },
        { id: 'pair', label: 'High availability' },
      ]}
    />
  );
  return active === 'pair' ? <HaPage tabs={tabs} /> : <AvailabilityPage tabs={tabs} />;
}

export function AvailabilityPage({ tabs }: { tabs?: ReactNode }) {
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
  return (
    <Page
      title="Availability"
      description="Each role’s uptime, its outages, and every incident and switchover, month by month. In a pair, both servers count as one."
      actions={r && r.months.length > 0 ? <Select value={r.month} onChange={(e) => setMonth(e.target.value)} options={r.months.map((m) => ({ value: m, label: availabilityMonthName(m) }))} style={{ width: 180 }} aria-label="Month" /> : undefined}
    >
      {tabs}
      {error ? (
        <Callout tone="critical" title="The report did not load">{error}</Callout>
      ) : !r ? (
        <Empty title="Loading…" />
      ) : (
        <>
          {r.partnerMissing && <Callout tone="warning" title="Only this server’s half">{r.partnerMissing}</Callout>}
          <AvailabilityView report={r} />
        </>
      )}
    </Page>
  );
}
