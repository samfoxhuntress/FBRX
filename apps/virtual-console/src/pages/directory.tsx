import { useState } from 'react';
import {
  DIRECTORY_ADMINS,
  directoryPasswordProblem,
  directoryRulesWords,
  directoryUserProblem,
  type DirectoryComputer,
  type DirectoryGroup,
  type DirectoryJoinCode,
  type DirectoryRules,
  type DirectoryStatus,
  type DirectoryUser,
  type VirtualRole,
} from '@fbrx/shared';
import { Button, Callout, Card, CopyText, Empty, Field, formatDate, Input, Modal, Page, Select, Status, Table, timeAgo, Toggle, useAction, useConfirm } from '@fbrx/ui';
import { api } from '../api';
import { useApp, usePoll } from '../state';

const OS_WORDS: Record<DirectoryComputer['os'], string> = { windows: 'Windows', mac: 'macOS', linux: 'Linux' };
const CONSOLE_WORDS: Record<VirtualRole, string> = { admin: 'Administrator', operator: 'Operator', viewer: 'Viewer' };
const CONSOLE_CHOICES = [
  { value: '', label: 'No access to this console' },
  { value: 'viewer', label: 'Viewer: looks only' },
  { value: 'operator', label: 'Operator: runs virtual machines (create, start, screens, snapshots, ISOs)' },
  { value: 'admin', label: 'Administrator: everything, including the server, BIOS and people' },
];
/** Fewest characters for a password this server checks. */
const MIN_PASSWORD = 10;

/**
 * The FBRX directory: everyone's one account. Each person signs in here with it, with what they may do in this
 * console and whether they may use Fabrix on your network; and they get the same account on the computers that join
 * (their groups, Administrators making them administrators there, the password rules).
 */
export function DirectoryPage() {
  const st = usePoll<DirectoryStatus>('/v1/directory', 5000);
  const s = st.data;
  return (
    <Page title="Directory" description="Everyone's one account: signing in here, what each may do, and the same account on every computer that joins.">
      {!s ? (
        st.error ? <Callout tone="critical" title="The directory does not answer">{st.error}</Callout> : <Empty title="Loading…" />
      ) : (
        <>
          <Moved s={s} reload={st.reload} />
          <People s={s} reload={st.reload} />
          <Groups s={s} reload={st.reload} />
          <Computers s={s} reload={st.reload} />
          <Rules s={s} reload={st.reload} />
        </>
      )}
    </Page>
  );
}

function computersWords(u: DirectoryUser, s: DirectoryStatus): string {
  if (u.computers === 'all') return 'Every computer';
  if (!u.computers.length) return 'None';
  const names = u.computers.map((id) => s.computers.find((c) => c.id === id)?.name).filter(Boolean);
  return names.length ? names.join(', ') : 'None yet';
}

/** Once, after the update: the console accounts that became people here. */
function Moved({ s, reload }: { s: DirectoryStatus; reload: () => Promise<void> }) {
  const app = useApp();
  const { run, busy } = useAction();
  if (!s.moved || !app.can('admin')) return null;
  const renamed = s.moved.people.filter((p) => p.from !== p.to);
  return (
    <Callout
      tone="info"
      title="The console's accounts are people in the directory now"
      actions={
        <Button size="sm" loading={busy === 'ok'} onClick={() => void run('ok', () => api('DELETE', '/v1/directory/moved').then(reload))}>
          Got it
        </Button>
      }
    >
      Everyone has one account: {s.moved.people.map((p) => `${p.to} (${CONSOLE_WORDS[p.console].toLowerCase()})`).join(', ')}. They keep their passwords and what they may do in this console; administrators are in Administrators. None of them has an account on a computer until you give them one.
      {renamed.length > 0 && ` Names that did not fit the directory changed, and the old ones still sign in: ${renamed.map((p) => `${p.from} is now ${p.to}`).join(', ')}.`}
    </Callout>
  );
}

function People({ s, reload }: { s: DirectoryStatus; reload: () => Promise<void> }) {
  const app = useApp();
  const [editing, setEditing] = useState<DirectoryUser | 'new' | null>(null);
  const { run, busy } = useAction();
  const { confirm, dialog } = useConfirm();
  return (
    <Card
      title="People"
      subtitle="One account each: they sign in here with it, and get it on the computers you pick. Computers start with their password and ask them to choose their own, which from then on is that computer's."
      flush
      actions={
        app.can('admin') ? (
          <Button size="sm" variant="primary" icon="plus" onClick={() => setEditing('new')}>
            Add a person
          </Button>
        ) : undefined
      }
    >
      <Table<DirectoryUser>
        rows={s.users}
        rowKey={(u) => u.username}
        columns={[
          {
            key: 'n',
            header: 'Account',
            render: (u) => (
              <span className="time-job-name">
                <b>{u.username}</b>
                {(u.fullName || u.formerly) && <small className="fx-muted">{[u.fullName, u.formerly && `formerly ${u.formerly}`].filter(Boolean).join(' · ')}</small>}
              </span>
            ),
          },
          { key: 'k', header: 'This console', render: (u) => (u.console ? CONSOLE_WORDS[u.console] : <span className="fx-muted">No access</span>) },
          {
            key: 'f',
            header: 'Fabrix',
            render: (u) => (
              <Toggle
                checked={u.fabrix}
                disabled={!app.can('operator') || busy === `f:${u.username}`}
                title={u.fabrix ? 'May use Fabrix on your network' : 'May not use Fabrix on your network'}
                onChange={(on) => void run(`f:${u.username}`, () => api('PUT', `/v1/directory/users/${u.username}/fabrix`, { on }).then(reload))}
              />
            ),
          },
          { key: 'g', header: 'Groups', render: (u) => (u.groups.length ? u.groups.map((g) => (g === DIRECTORY_ADMINS ? 'Administrators' : g)).join(', ') : <span className="fx-muted">None</span>) },
          { key: 'c', header: 'Computers', render: (u) => computersWords(u, s) },
          { key: 's', header: 'State', render: (u) => (!u.enabled ? <Status tone="warning">Turned off</Status> : !u.signIn ? <Status tone="warning">Needs a password</Status> : <Status tone="good">Can sign in</Status>) },
          {
            key: 'a',
            header: '',
            width: 96,
            render: (u) =>
              app.can('admin') && (
                <div className="fx-actions" style={{ justifyContent: 'flex-end', flexWrap: 'nowrap' }}>
                  <Button size="sm" variant="ghost" icon="edit" aria-label={`Change ${u.username}`} onClick={() => setEditing(u)} />
                  <Button
                    size="sm"
                    variant="ghost"
                    icon="trash"
                    aria-label={`Remove ${u.username}`}
                    disabled={u.username === app.me.user.username}
                    loading={busy === `d:${u.username}`}
                    onClick={async () => {
                      if (await confirm({ title: `Remove ${u.username} from the directory?`, body: 'They can no longer sign in here. Computers disable their account and keep it, with its files. Nothing is deleted.', confirmLabel: 'Remove', danger: true }))
                        void run(`d:${u.username}`, () => api('DELETE', `/v1/directory/users/${u.username}`).then(reload), 'Removed: computers disable the account');
                    }}
                  />
                </div>
              ),
          },
        ]}
        empty={<Empty title="Nobody yet">Add each person who signs in here or to your computers.</Empty>}
      />
      {editing && <PersonDialog user={editing === 'new' ? null : editing} s={s} onClose={() => setEditing(null)} reload={reload} />}
      {dialog}
    </Card>
  );
}

function PersonDialog({ user, s, onClose, reload }: { user: DirectoryUser | null; s: DirectoryStatus; onClose: () => void; reload: () => Promise<void> }) {
  const app = useApp();
  const self = user?.username === app.me.user.username;
  const [username, setUsername] = useState(user?.username ?? '');
  const [fullName, setFullName] = useState(user?.fullName ?? '');
  const [groups, setGroups] = useState<string[]>(user?.groups ?? []);
  const [all, setAll] = useState(user ? user.computers === 'all' : true);
  const [picked, setPicked] = useState<string[]>(user && user.computers !== 'all' ? user.computers : []);
  const [enabled, setEnabled] = useState(user?.enabled ?? true);
  const [access, setAccess] = useState<string>(user?.console ?? '');
  const [fabrix, setFabrix] = useState(user?.fabrix ?? true);
  const [password, setPassword] = useState('');
  const { run, busy } = useAction();
  const name = username.trim().toLowerCase();
  const nameProblem = user ? null : name ? directoryUserProblem(name) : null;
  const onComputers = all || picked.length > 0;
  // A person moved here without a first password needs one before any computer gives them an account.
  const needsPassword = !user || (!user.passwordWaiting && onComputers) || !user.signIn;
  const pwProblem = password
    ? password.length < MIN_PASSWORD
      ? `At least ${MIN_PASSWORD} characters`
      : onComputers
        ? directoryPasswordProblem(password, s.rules)
        : null
    : needsPassword
      ? user
        ? `Give ${user.username} a password: ${user.signIn ? 'their computers start with it' : 'they have none here yet'}`
        : 'Give a password'
      : null;
  const body = { fullName, groups, computers: all ? 'all' : picked, enabled, console: access ? (access as VirtualRole) : null, fabrix, ...(password ? { password } : {}) };
  const save = () =>
    void run(
      'save',
      () => (user ? api('PUT', `/v1/directory/users/${user.username}`, body) : api('POST', '/v1/directory/users', { username: name, ...body })).then(() => (onClose(), reload())),
      user ? 'Saved: computers apply it' : 'Added',
    );
  return (
    <Modal
      title={user ? `Change ${user.username}` : 'Add a person'}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={busy === 'save'} disabled={!!nameProblem || !name || !!pwProblem} onClick={save}>
            {user ? 'Save' : 'Add'}
          </Button>
        </>
      }
    >
      <div className="fx-form">
        {!user && (
          <Field label="Account name" error={nameProblem ?? undefined} help="What they type to sign in: small letters, numbers, - or _ (up to 20).">
            <Input value={username} maxLength={20} autoFocus onChange={(e) => setUsername(e.target.value)} placeholder="jane" />
          </Field>
        )}
        <Field label="Full name">
          <Input value={fullName} maxLength={64} onChange={(e) => setFullName(e.target.value)} placeholder="Jane Doe" />
        </Field>
        <Field
          label={user ? 'New password' : 'Password'}
          error={(password || user) && pwProblem ? pwProblem : undefined}
          help={
            user
              ? 'Leave it empty to keep theirs. A new one is what they sign in with here, and each of their computers starts with it again (they choose their own at their next sign-in there).'
              : `They sign in with it here; each computer they get an account on starts with it and asks them to choose their own. ${onComputers ? `${directoryRulesWords(s.rules)[0]}.` : `At least ${MIN_PASSWORD} characters.`}`
          }
        >
          <Input type="password" value={password} autoComplete="new-password" onChange={(e) => setPassword(e.target.value)} />
        </Field>
        <Field label="This console" help={self ? 'Another administrator can change your own access.' : 'What they may do in this server\'s console. Sign-in elsewhere (Fabrix, their computers) does not need it.'}>
          <Select value={access} disabled={self} onChange={(e) => setAccess(e.target.value)} options={CONSOLE_CHOICES} />
        </Field>
        <Toggle checked={fabrix} onChange={setFabrix} label="May use Fabrix on your network" />
        <Field label="Groups" help="Administrators makes them an administrator of their computers.">
          <div className="files-who">
            {s.groups.map((g) => (
              <Toggle key={g.name} checked={groups.includes(g.name)} onChange={(on) => setGroups(on ? [...groups, g.name] : groups.filter((x) => x !== g.name))} label={g.builtIn ? 'Administrators' : g.name} />
            ))}
          </div>
        </Field>
        <Field label="Computers">
          <Toggle checked={all} onChange={setAll} label="Every computer in the directory, and those that join later" />
          {!all && (
            <div className="files-who" style={{ marginTop: 8 }}>
              {s.computers.length ? s.computers.map((c) => <Toggle key={c.id} checked={picked.includes(c.id)} onChange={(on) => setPicked(on ? [...picked, c.id] : picked.filter((x) => x !== c.id))} label={c.name} />) : <span className="fx-muted">No computer has joined yet.</span>}
            </div>
          )}
        </Field>
        {user && !self && <Toggle checked={enabled} onChange={setEnabled} label={enabled ? 'Can sign in' : 'Turned off: nobody can sign in, here or on a computer; the accounts and their files stay'} />}
      </div>
    </Modal>
  );
}

function Groups({ s, reload }: { s: DirectoryStatus; reload: () => Promise<void> }) {
  const app = useApp();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const { run, busy } = useAction();
  const { confirm, dialog } = useConfirm();
  return (
    <Card title="Groups" subtitle="Each group is made on the computers, with its members in it, for folders and apps that go by group. Administrators is built in." flush>
      <Table<DirectoryGroup>
        rows={s.groups}
        rowKey={(g) => g.name}
        columns={[
          { key: 'n', header: 'Group', render: (g) => <span className="time-job-name"><b>{g.builtIn ? 'Administrators' : g.name}</b>{g.description && <small className="fx-muted">{g.description}</small>}</span> },
          { key: 'm', header: 'Members', render: (g) => s.users.filter((u) => u.groups.includes(g.name)).map((u) => u.username).join(', ') || <span className="fx-muted">Nobody</span> },
          {
            key: 'a',
            header: '',
            width: 60,
            render: (g) =>
              app.can('admin') &&
              !g.builtIn && (
                <Button
                  size="sm"
                  variant="ghost"
                  icon="trash"
                  aria-label={`Remove ${g.name}`}
                  loading={busy === `g:${g.name}`}
                  onClick={async () => {
                    if (await confirm({ title: `Remove the group ${g.name}?`, body: 'Its members leave it on their computers. The group itself stays on them, with whatever permissions it has.', confirmLabel: 'Remove', danger: true }))
                      void run(`g:${g.name}`, () => api('DELETE', `/v1/directory/groups/${g.name}`).then(reload), 'Group removed');
                  }}
                />
              ),
          },
        ]}
      />
      {app.can('admin') && (
        <div className="fx-actions files-add">
          <Input value={name} placeholder="Group name" aria-label="Group name" maxLength={32} onChange={(e) => setName(e.target.value)} style={{ width: 180 }} />
          <Input value={description} placeholder="What it is for (optional)" aria-label="Description" maxLength={64} onChange={(e) => setDescription(e.target.value)} style={{ width: 260 }} />
          <Button icon="plus" loading={busy === 'add'} disabled={!name.trim()} onClick={() => void run('add', () => api('POST', '/v1/directory/groups', { name: name.trim().toLowerCase(), description }).then(() => (setName(''), setDescription(''), reload())), 'Group added')}>
            Add group
          </Button>
        </div>
      )}
      {dialog}
    </Card>
  );
}

function appliedWords(c: DirectoryComputer, version: number) {
  if (!c.applied) return <Status tone="warning">Not applied yet</Status>;
  if (!c.applied.ok) return <span title={c.applied.problems.join('\n')}><Status tone="critical">{c.applied.problems[0] ?? 'Did not apply'}</Status></span>;
  if (c.applied.version < version) return <Status tone="warning">Changes waiting</Status>;
  return c.applied.problems.length ? <span title={c.applied.problems.join('\n')}><Status tone="warning">Up to date, with {c.applied.problems.length} note{c.applied.problems.length === 1 ? '' : 's'}</Status></span> : <Status tone="good">Up to date</Status>;
}

function Computers({ s, reload }: { s: DirectoryStatus; reload: () => Promise<void> }) {
  const app = useApp();
  const [code, setCode] = useState<{ code: DirectoryJoinCode; value: string } | null>(null);
  const [making, setMaking] = useState(false);
  const [label, setLabel] = useState('');
  const [uses, setUses] = useState('1');
  const { run, busy } = useAction();
  const { confirm, dialog } = useConfirm();
  return (
    <Card
      title="Computers"
      subtitle="A computer joins with a join code, in FBRX OS: Settings, Directory. Someone with administrator rights on it applies the directory's changes there (the system asks for their password)."
      flush
      actions={
        app.can('admin') ? (
          <Button size="sm" variant="primary" icon="key" onClick={() => (setMaking(true), setLabel(''), setUses('1'))}>
            New join code
          </Button>
        ) : undefined
      }
    >
      <Table<DirectoryComputer>
        rows={s.computers}
        rowKey={(c) => c.id}
        columns={[
          { key: 'n', header: 'Computer', render: (c) => <span className="time-job-name"><b>{c.name}</b><small className="fx-muted">{OS_WORDS[c.os]}</small></span> },
          { key: 'a', header: 'Accounts', render: (c) => appliedWords(c, s.version) },
          { key: 'l', header: 'Last seen', render: (c) => (c.lastSeenAt ? <span title={formatDate(c.lastSeenAt)}>{timeAgo(c.lastSeenAt)}</span> : '—') },
          {
            key: 'x',
            header: '',
            width: 60,
            render: (c) =>
              app.can('admin') && (
                <Button
                  size="sm"
                  variant="ghost"
                  icon="trash"
                  aria-label={`Remove ${c.name}`}
                  loading={busy === `c:${c.id}`}
                  onClick={async () => {
                    if (await confirm({ title: `Remove ${c.name} from the directory?`, body: 'It stops getting changes. The accounts on it stay as they are.', confirmLabel: 'Remove', danger: true }))
                      void run(`c:${c.id}`, () => api('DELETE', `/v1/directory/computers/${c.id}`).then(reload), 'Computer removed');
                  }}
                />
              ),
          },
        ]}
        empty={<Empty title="No computers yet">Make a join code, then join each computer with it in FBRX OS (Settings, Directory).</Empty>}
      />
      {s.codes.length > 0 && (
        <div className="files-add">
          <b>Join codes</b>
          {s.codes.map((c) => (
            <div key={c.id} className="fx-actions" style={{ justifyContent: 'space-between' }}>
              <span>
                {c.label || 'Join code'} <span className="fx-muted">· {c.usesLeft} use{c.usesLeft === 1 ? '' : 's'} left · until {formatDate(c.expiresAt)}</span>
              </span>
              {app.can('admin') && (
                <Button size="sm" variant="ghost" icon="trash" aria-label="Remove this join code" loading={busy === `k:${c.id}`} onClick={() => void run(`k:${c.id}`, () => api('DELETE', `/v1/directory/codes/${c.id}`).then(reload), 'Join code removed')} />
              )}
            </div>
          ))}
        </div>
      )}
      {making && (
        <Modal
          title="New join code"
          onClose={() => setMaking(false)}
          footer={
            <>
              <Button onClick={() => setMaking(false)}>Cancel</Button>
              <Button
                variant="primary"
                loading={busy === 'code'}
                onClick={() =>
                  void run('code', async () => {
                    const made = await api<{ code: DirectoryJoinCode; value: string }>('POST', '/v1/directory/codes', { label, uses: Math.min(Math.max(Number(uses) || 1, 1), 500), days: 7 });
                    setMaking(false);
                    setCode(made);
                    await reload();
                  })
                }
              >
                Make it
              </Button>
            </>
          }
        >
          <div className="fx-form">
            <Field label="Label" help="Where it is for, so you know it in the list.">
              <Input value={label} maxLength={64} onChange={(e) => setLabel(e.target.value)} placeholder="Front office" />
            </Field>
            <Field label="Computers it joins" help="It works for a week.">
              <Input value={uses} inputMode="numeric" onChange={(e) => setUses(e.target.value.replace(/\D/g, '').slice(0, 3))} style={{ width: 90 }} />
            </Field>
          </div>
        </Modal>
      )}
      {code && (
        <Modal title="Join code" onClose={() => setCode(null)} footer={<Button variant="primary" onClick={() => setCode(null)}>Done</Button>}>
          <p className="fx-secondary">In FBRX OS on each computer: Settings, Directory. Pick this server (save it there first and trust its certificate), then type this code. It is shown only now.</p>
          <CopyText value={code.value} />
          {s.certificate && (
            <p className="fx-secondary">
              When the computer saves this server, it shows a certificate fingerprint: it must be this one.
              <br />
              <span className="mono" style={{ wordBreak: 'break-all' }}>{s.certificate}</span>
            </p>
          )}
          <p className="fx-muted">
            Joins {code.code.usesLeft} computer{code.code.usesLeft === 1 ? '' : 's'}, until {formatDate(code.code.expiresAt)}.
          </p>
        </Modal>
      )}
      {dialog}
    </Card>
  );
}

function Rules({ s, reload }: { s: DirectoryStatus; reload: () => Promise<void> }) {
  const app = useApp();
  const [name, setName] = useState(s.name);
  const [r, setR] = useState<DirectoryRules>(s.rules);
  const { run, busy } = useAction();
  const num = (k: keyof DirectoryRules, v: string) => setR({ ...r, [k]: Number(v.replace(/\D/g, '').slice(0, 4)) || 0 });
  const changed = name !== s.name || JSON.stringify(r) !== JSON.stringify(s.rules);
  return (
    <Card title="Password rules" subtitle="Each computer applies them as its own rules. Windows keeps at most 14 as its fewest characters; a computer that is also in a Windows domain follows the domain's.">
      <div className="fx-form">
        <Field label="The directory's name" help="Shown on the computers that join.">
          <Input value={name} maxLength={80} disabled={!app.can('admin')} onChange={(e) => setName(e.target.value)} style={{ maxWidth: 320 }} />
        </Field>
        <Field label="Fewest characters">
          <Input value={String(r.minLength)} inputMode="numeric" disabled={!app.can('admin')} onChange={(e) => num('minLength', e.target.value)} style={{ width: 90 }} />
        </Field>
        <Toggle checked={r.complex} disabled={!app.can('admin')} onChange={(complex) => setR({ ...r, complex })} label="Capitals, small letters and numbers" />
        <Field label="Days before a password must change" help="0: never. Forced changes make people pick weaker passwords; most advice is to change only after a leak.">
          <Input value={String(r.maxAgeDays)} inputMode="numeric" disabled={!app.can('admin')} onChange={(e) => num('maxAgeDays', e.target.value)} style={{ width: 90 }} />
        </Field>
        <Field label="Wrong passwords in a row before the account waits" help="0: no lockout.">
          <Input value={String(r.lockoutAttempts)} inputMode="numeric" disabled={!app.can('admin')} onChange={(e) => num('lockoutAttempts', e.target.value)} style={{ width: 90 }} />
        </Field>
        {r.lockoutAttempts > 0 && (
          <Field label="Minutes it waits">
            <Input value={String(r.lockoutMinutes)} inputMode="numeric" disabled={!app.can('admin')} onChange={(e) => num('lockoutMinutes', e.target.value)} style={{ width: 90 }} />
          </Field>
        )}
        {app.can('admin') && changed && (
          <div className="fx-actions">
            <Button variant="primary" loading={busy === 'rules'} onClick={() => void run('rules', () => api('PUT', '/v1/directory/settings', { name, rules: r }).then(reload), 'Saved: computers apply it')}>
              Save
            </Button>
            <Button variant="ghost" onClick={() => (setName(s.name), setR(s.rules))}>
              Cancel
            </Button>
          </div>
        )}
      </div>
    </Card>
  );
}
