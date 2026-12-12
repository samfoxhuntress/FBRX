import { useState } from 'react';
import type { VirtualAuditEntry } from '@fbrx/shared';
import { Button, Card, Empty, Field, formatDate, Grid, Input, Page, Status, Table, Tabs, timeAgo, useAction, useConfirm } from '@fbrx/ui';
import { api } from '../api';
import { usePoll, useRoute } from '../state';

/**
 * Audit & apps (Users & audit before 2.7.1): everything people did here, the apps that may look, and your own
 * password. People and what each may do here are in Directory, everyone's one account: Who may use this console says
 * so, with the way there.
 */
export function AccessPage() {
  const [, go] = useRoute();
  const [tab, setTab] = useState<'audit' | 'apps' | 'me'>('audit');
  return (
    <Page
      title="Audit & apps"
      description="Everything people did on this server, the apps that may look at it, and your password. People and what each may do here are in Directory."
      actions={
        <Button icon="users" onClick={() => go('directory')}>
          People are in Directory
        </Button>
      }
    >
      <Tabs active={tab} onChange={setTab} tabs={[{ id: 'audit', label: 'Audit log' }, { id: 'apps', label: 'Apps with access' }, { id: 'me', label: 'My password' }]} />
      {tab === 'audit' && <Audit />}
      {tab === 'apps' && <Apps />}
      {tab === 'me' && <MyPassword />}
    </Page>
  );
}

interface AppToken {
  id: string;
  name: string;
  createdBy: string;
  createdAt: string;
  lastUsedAt: string | null;
}

/**
 * Apps with access: Fabrix on a computer that was let look at this server (FBRX OS → FBRX Server → Let Fabrix look), to
 * troubleshoot the network. Each can only look (a viewer), never change; revoke one and it is locked out at once.
 */
function Apps() {
  const { busy, run } = useAction();
  const { confirm, dialog } = useConfirm();
  const apps = usePoll<{ tokens: AppToken[] }>('/v1/auth/app-tokens', 30000);
  if (!apps.data) return <Empty title="Loading…" />;
  if (!apps.data.tokens.length) return <Empty title="No app has access">Fabrix on a computer gets a look at this server when someone lets it (FBRX OS → FBRX Server → Let Fabrix look).</Empty>;
  return (
    <Card title="Apps with access" subtitle="They can look at this server, its gate and MiniDome, but never change anything." flush>
      <Table
        rows={apps.data.tokens}
        rowKey={(t) => t.id}
        columns={[
          { key: 'n', header: 'App', render: (t) => <div><div className="fx-cell-title">{t.name}</div><div className="fx-cell-sub">Let in by {t.createdBy} {timeAgo(t.createdAt)}</div></div> },
          { key: 'l', header: 'Last looked', render: (t) => (t.lastUsedAt ? timeAgo(t.lastUsedAt) : 'Not yet') },
          {
            key: 'x',
            header: '',
            render: (t) => (
              <Button
                size="sm"
                variant="danger"
                loading={busy === t.id}
                onClick={async () => {
                  if (await confirm({ title: `Revoke ${t.name}?`, body: 'It can no longer look at this server.', confirmLabel: 'Revoke', danger: true })) await run(t.id, async () => { await api('DELETE', `/v1/auth/app-tokens/${t.id}`); await apps.reload(); });
                }}
              >
                Revoke
              </Button>
            ),
          },
        ]}
      />
      {dialog}
    </Card>
  );
}

function Audit() {
  const log = usePoll<{ entries: VirtualAuditEntry[] }>('/v1/audit?limit=300', 15000);
  return (
    <Card flush>
      <Table
        rows={log.data?.entries ?? []}
        rowKey={(e) => e.id}
        empty={<Empty title="Nothing yet" />}
        columns={[
          { key: 'a', header: 'When', render: (e) => <span title={formatDate(e.at)}>{timeAgo(e.at)}</span> },
          { key: 'w', header: 'Who', render: (e) => e.actor },
          { key: 'd', header: 'What', render: (e) => <span className="mono">{e.action}</span> },
          { key: 't', header: 'On', render: (e) => e.target ?? '—' },
          { key: 'o', header: '', render: (e) => <Status tone={e.outcome === 'success' ? 'good' : 'critical'}>{e.outcome === 'success' ? 'Done' : 'Failed'}</Status> },
          { key: 'x', header: 'Details', render: (e) => <span className="fx-cell-sub mono vt-details">{e.details ?? ''}</span> },
        ]}
      />
    </Card>
  );
}

function MyPassword() {
  const { busy, run } = useAction();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  return (
    <Grid cols={2}>
      <Card title="Change my password" subtitle="Signs you out on every other browser.">
        <div className="fx-form">
          <Field label="Current password">
            <Input type="password" value={current} onChange={(e) => setCurrent(e.target.value)} autoComplete="current-password" />
          </Field>
          <Field label="New password" help="At least 10 characters.">
            <Input type="password" value={next} onChange={(e) => setNext(e.target.value)} autoComplete="new-password" />
          </Field>
          <Button variant="primary" disabled={!current || next.length < 10} loading={busy === 'pw'} onClick={() => void run('pw', async () => { await api('POST', '/v1/auth/password', { current, next }); setCurrent(''); setNext(''); }, 'Password changed')}>
            Change password
          </Button>
        </div>
      </Card>
    </Grid>
  );
}
