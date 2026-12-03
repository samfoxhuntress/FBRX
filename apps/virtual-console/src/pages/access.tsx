import { useState } from 'react';
import type { VirtualAuditEntry, VirtualRole, VirtualUser } from '@fbrx/shared';
import { Button, Card, Empty, Field, formatDate, Grid, Input, Page, Status, Table, Tabs, timeAgo, useAction, useConfirm } from '@fbrx/ui';
import { api } from '../api';
import { usePoll, useRoute } from '../state';

const ROLE_WORDS: Record<VirtualRole, string> = { admin: 'Administrator: everything, including the server, BIOS and users', operator: 'Operator: runs virtual machines (create, start, screens, snapshots, ISOs)', viewer: 'Viewer: looks only' };

export function AccessPage() {
  const [tab, setTab] = useState<'users' | 'audit' | 'me'>('users');
  return (
    <Page title="Users & audit" description="Who may use this console, and everything they did.">
      <Tabs active={tab} onChange={setTab} tabs={[{ id: 'users', label: 'Users' }, { id: 'audit', label: 'Audit log' }, { id: 'me', label: 'My password' }]} />
      {tab === 'users' && (
        <>
          <Users />
          <Apps />
        </>
      )}
      {tab === 'audit' && <Audit />}
      {tab === 'me' && <MyPassword />}
    </Page>
  );
}

/** Who may use this console: everyone's one account is in Directory, with what each may do here. */
function Users() {
  const [, go] = useRoute();
  const users = usePoll<{ users: VirtualUser[] }>('/v1/users', 30000);
  return (
    <Card
      title="Who may use this console"
      subtitle="Everyone has one account, in Directory: there you add people and choose what each may do here (administrator, operator, viewer or nothing)."
      actions={
        <Button variant="primary" icon="users" onClick={() => go('directory')}>
          Open Directory
        </Button>
      }
      flush
    >
      <Table
        rows={users.data?.users ?? []}
        rowKey={(u) => u.id}
        empty={<Empty title="Loading…" />}
        columns={[
          { key: 'u', header: 'Person', render: (u) => <div><div className="fx-cell-title">{u.name}</div><div className="fx-cell-sub mono">{u.username}</div></div> },
          { key: 'r', header: 'This console', render: (u) => <span className="fx-badge">{ROLE_WORDS[u.role].split(':')[0]}</span> },
          { key: 'l', header: 'Last signed in', render: (u) => (u.lastLoginAt ? timeAgo(u.lastLoginAt) : 'Never') },
        ]}
      />
    </Card>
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
  if (!apps.data?.tokens.length) return null;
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
