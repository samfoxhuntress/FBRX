import { useState } from 'react';
import { AGENT_TOOL_LEVELS, FABRIX_AGENT_ID, type AgentToolLevel, type DirectoryStatus, type HermesPolicy, type HermesServerView, type ServerAgent, type ServerAgentsView } from '@fbrx/shared';
import { Button, Callout, Card, ChoiceCards, CopyText, Empty, Field, Grid, Input, Modal, Select, Status, TextArea, Toggle, useAction, useConfirm, type StatusTone } from '@fbrx/ui';
import { api } from '../api';
import { useApp, usePoll, useRoute } from '../state';

/**
 * The Agents tab (AI → Agents, 2.8.0): this server's named agents. Each runs on one of the server's AI providers
 * (Fabrix's own agent) or as Hermes Agent, and is given to people and groups of the directory for the console, phones
 * and tablets, and their computers. A person's first agent in the list answers their chats unless they choose another.
 */

const WHO: Array<{ value: HermesPolicy['who']; title: string; description: string }> = [
  { value: 'admins', title: 'Administrators', description: 'The console’s administrators only.' },
  { value: 'chosen', title: 'People and groups you choose', description: 'The administrators, and the people and directory groups below.' },
  { value: 'everyone', title: 'Everyone who may chat here', description: 'Every person who may chat with this server.' },
];
const TOOLS: Record<AgentToolLevel, { title: string; description: string }> = {
  none: { title: 'Answers only', description: 'No tools: it answers from what it knows and what it is told.' },
  read: { title: 'Looks things up', description: 'Tools that only read or look; nothing on the server changes.' },
  all: { title: 'What this server’s policy allows', description: 'Every tool, asking first where the policy says so.' },
};
const WHERE: Array<{ key: 'console' | 'phones' | 'computers'; label: string }> = [
  { key: 'console', label: 'this console' },
  { key: 'phones', label: 'phones and tablets' },
  { key: 'computers', label: 'their computers' },
];

const blank = (n: number): ServerAgent => ({
  id: `agent-${n}`,
  name: '',
  purpose: '',
  runs: { kind: 'fabrix', providerId: null, model: '' },
  instructions: '',
  tools: 'read',
  on: true,
  access: { who: 'admins', people: [], groups: [], console: true, phones: false, computers: false },
});

/** A short id from a name: lowercase letters, digits and dashes, not one already taken. */
function idFor(name: string, taken: string[]): string {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 28) || 'agent';
  let id = base;
  for (let i = 2; taken.includes(id); i++) id = `${base}-${i}`;
  return id;
}

function whoWords(a: ServerAgent): string {
  const where = WHERE.filter((w) => a.access[w.key]).map((w) => w.label);
  const who = a.access.who === 'everyone' ? 'Everyone' : a.access.who === 'admins' ? 'Administrators' : [...a.access.groups.map((g) => `group ${g}`), ...a.access.people].join(', ') || 'Administrators';
  return where.length ? `${who}, in ${where.join(', ')}` : `${who}, nowhere yet`;
}

function runsWords(a: ServerAgent, v: ServerAgentsView): string {
  if (a.runs.kind === 'hermes') return `Hermes Agent${a.runs.profile ? `, profile ${a.runs.profile}` : ''}${a.runs.model ? `, ${a.runs.model}` : ''}`;
  const id = a.runs.providerId;
  const p = id ? (v.providers.find((x) => x.id === id)?.name ?? id) : 'this server’s AI';
  return `Fabrix on ${p}${a.runs.model ? `, ${a.runs.model}` : ''}`;
}

export function AgentsTab() {
  const app = useApp();
  const admin = app.can('admin');
  const [, go] = useRoute();
  const r = usePoll<ServerAgentsView>('/v1/agents', 30000);
  const { run, busy } = useAction();
  const { confirm, dialog } = useConfirm();
  const [editing, setEditing] = useState<{ agent: ServerAgent; isNew: boolean } | null>(null);
  const v = r.data;
  if (r.error && !v) return <Callout tone="critical">{r.error}</Callout>;
  if (!v) return <Empty title="Loading…" />;
  const ids = v.agents.map((a) => a.id);
  const move = (id: string, by: -1 | 1) => {
    const at = ids.indexOf(id);
    const next = [...ids];
    [next[at], next[at + by]] = [next[at + by]!, next[at]!];
    void run(`move-${id}`, () => api('POST', '/v1/agents/order', { ids: next }), 'Order saved').then((ok) => ok && void r.reload());
  };
  const remove = async (a: ServerAgent) => {
    if (!(await confirm({ title: `Remove ${a.name}?`, body: 'People who had it get their next agent. Chats it answered stay.', confirmLabel: 'Remove', danger: true }))) return;
    if (await run(`rm-${a.id}`, () => api('DELETE', `/v1/agents/${a.id}`), `${a.name} removed`)) void r.reload();
  };
  return (
    <>
      {dialog}
      <Card
        title="Agents"
        subtitle="Each person's first agent in this list answers their chats, unless they choose another of theirs. Offline chats always stay on this server's own models."
        actions={admin && <Button size="sm" icon="plus" variant="primary" onClick={() => setEditing({ agent: blank(v.agents.length + 1), isNew: true })}>Add an agent</Button>}
      >
        {!admin && <Callout tone="info">Only administrators change these.</Callout>}
        <div className="agents-list">
          {v.agents.map((a, i) => (
            <div key={a.id} className="agents-row">
              <div className="agents-order">{i + 1}</div>
              <div style={{ minWidth: 0, flex: 1 }}>
                <div className="fx-row" style={{ gap: 8 }}>
                  <b>{a.name}</b>
                  {a.id === FABRIX_AGENT_ID && <span className="fx-badge">this server’s own</span>}
                  {!a.on && <Status tone="neutral">off</Status>}
                  {v.mine.console.includes(a.id) && <Status tone="good">yours here</Status>}
                </div>
                {a.purpose && <div className="fx-secondary">{a.purpose}</div>}
                <div className="fx-muted" style={{ fontSize: 13 }}>
                  {runsWords(a, v)} · {TOOLS[a.tools].title.toLowerCase()} · {whoWords(a)}
                </div>
              </div>
              {admin && (
                <div className="fx-row" style={{ gap: 4 }}>
                  <Button size="sm" variant="ghost" icon="chevronUp" aria-label={`Move ${a.name} up`} title="Up" disabled={i === 0 || !!busy} onClick={() => move(a.id, -1)} />
                  <Button size="sm" variant="ghost" icon="chevronDown" aria-label={`Move ${a.name} down`} title="Down" disabled={i === v.agents.length - 1 || !!busy} onClick={() => move(a.id, 1)} />
                  <Button size="sm" onClick={() => setEditing({ agent: a, isNew: false })}>Change</Button>
                  {a.id !== FABRIX_AGENT_ID ? <Button size="sm" variant="ghost" icon="trash" aria-label={`Remove ${a.name}`} title="Remove" disabled={!!busy} onClick={() => void remove(a)} /> : <span className="agents-no-remove" aria-hidden />}
                </div>
              )}
            </div>
          ))}
        </div>
        {v.agents.some((a) => a.runs.kind === 'hermes') && v.hermes && !v.hermes.found && (
          <Callout tone="warning" title="Hermes Agent is not installed for its account">
            Agents run by Hermes are answered by this server’s own agent until it is. <a onClick={() => go('ai', 'provider')}>AI providers</a> shows how.
          </Callout>
        )}
      </Card>
      {editing && <AgentEditor start={editing.agent} isNew={editing.isNew} view={v} taken={ids} onClose={() => setEditing(null)} onSaved={() => (setEditing(null), void r.reload())} />}
    </>
  );
}

function AgentEditor({ start, isNew, view, taken, onClose, onSaved }: { start: ServerAgent; isNew: boolean; view: ServerAgentsView; taken: string[]; onClose: () => void; onSaved: () => void }) {
  const [a, setA] = useState<ServerAgent>(start);
  const dir = usePoll<DirectoryStatus>('/v1/directory', 60000);
  const { run, busy } = useAction();
  const own = a.id === FABRIX_AGENT_ID;
  const set = (patch: Partial<ServerAgent>) => setA((x) => ({ ...x, ...patch }));
  const access = (patch: Partial<HermesPolicy>) => setA((x) => ({ ...x, access: { ...x.access, ...patch } }));
  const users = (dir.data?.users ?? []).filter((u) => u.enabled);
  const groups = (dir.data?.groups ?? []).filter((g) => !g.builtIn);
  const runsValue = a.runs.kind === 'hermes' ? 'hermes' : `fabrix:${a.runs.providerId ?? ''}`;
  const save = async () => {
    const name = a.name.trim();
    const agent = { ...a, name, id: isNew ? idFor(name, taken) : a.id };
    if (await run('save', () => api('PUT', `/v1/agents/${agent.id}`, agent), `${name} saved`)) onSaved();
  };
  return (
    <Modal
      wide
      title={isNew ? 'Add an agent' : `Change ${start.name}`}
      description="What runs it, what it may do, and whom it answers."
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={busy === 'save'} disabled={!a.name.trim()} onClick={() => void save()}>Save</Button>
        </>
      }
    >
      <div className="fx-form">
      <Grid cols={2}>
        <Field label="Name">
          <Input value={a.name} maxLength={40} onChange={(e) => set({ name: e.target.value })} placeholder="Research, Help desk, Finance…" />
        </Field>
        <Field label="Purpose" help="One line people see beside its name.">
          <Input value={a.purpose} maxLength={160} onChange={(e) => set({ purpose: e.target.value })} placeholder="What it is for" />
        </Field>
        <Field label="Runs on">
          <Select
            value={runsValue}
            onChange={(e) =>
              set({ runs: e.target.value === 'hermes' ? { kind: 'hermes', profile: '', model: '' } : { kind: 'fabrix', providerId: e.target.value.slice('fabrix:'.length) || null, model: '' } })
            }
            options={[
              { value: 'fabrix:', label: 'Fabrix, on this server’s AI (AI → Models)' },
              ...view.providers.map((p) => ({ value: `fabrix:${p.id}`, label: `Fabrix, on ${p.name}` })),
              { value: 'hermes', label: 'Hermes Agent, in its own account' },
            ]}
          />
        </Field>
        <Field label="Model" help={a.runs.kind === 'hermes' ? 'Empty: the model Hermes is set up with.' : 'Empty: the provider’s own choice.'}>
          <Input value={a.runs.model} maxLength={200} onChange={(e) => set({ runs: { ...a.runs, model: e.target.value } })} placeholder={a.runs.kind === 'hermes' ? 'its own' : (view.providers.find((p) => p.id === (a.runs.kind === 'fabrix' ? a.runs.providerId : ''))?.models[0] ?? 'the default')} />
        </Field>
        {a.runs.kind === 'hermes' && (
          <Field label="Hermes profile" help="Empty: its default profile.">
            <Input value={a.runs.profile} maxLength={64} onChange={(e) => set({ runs: { kind: 'hermes', profile: e.target.value.trim(), model: a.runs.model } })} placeholder="default" />
          </Field>
        )}
      </Grid>
      {a.runs.kind === 'fabrix' ? (
        <>
          <Field label="Instructions" help="Added to Fabrix’s own in every chat with this agent.">
            <TextArea rows={3} maxLength={4000} value={a.instructions} onChange={(e) => set({ instructions: e.target.value })} placeholder="Answer for the finance team. Keep it short." />
          </Field>
          <Field label="What its tools may do">
            <ChoiceCards<AgentToolLevel> label="What its tools may do" value={a.tools} onChange={(tools) => set({ tools })} options={AGENT_TOOL_LEVELS.map((t) => ({ value: t, ...TOOLS[t] }))} />
          </Field>
        </>
      ) : (
        <Callout tone="info">Hermes Agent works under its own settings: its model, its tools and when it asks first. What it does with FBRX’s tools still goes through this server’s approvals.</Callout>
      )}
      <Field label="Whom it answers">
        <ChoiceCards<HermesPolicy['who']> label="Whom it answers" value={a.access.who} onChange={(who) => access({ who })} options={WHO} />
      </Field>
      {a.access.who === 'chosen' && (
        <Grid cols={2}>
          <Field label="People">
            <div style={{ display: 'grid', gap: 6 }}>
              {users.length ? (
                users.map((u) => {
                  const via = u.console === 'admin' ? 'administrator' : u.groups.find((g) => a.access.groups.includes(g));
                  return (
                    <Toggle
                      key={u.username}
                      checked={!!via || a.access.people.includes(u.username)}
                      disabled={!!via}
                      onChange={(on) => access({ people: on ? [...a.access.people, u.username] : a.access.people.filter((x) => x !== u.username) })}
                      label={via ? `${u.fullName || u.username} (${via})` : u.fullName || u.username}
                    />
                  );
                })
              ) : (
                <span className="fx-muted">No one in the directory yet.</span>
              )}
            </div>
          </Field>
          <Field label="Groups">
            <div style={{ display: 'grid', gap: 6 }}>
              {groups.length ? groups.map((g) => <Toggle key={g.name} checked={a.access.groups.includes(g.name)} onChange={(on) => access({ groups: on ? [...a.access.groups, g.name] : a.access.groups.filter((x) => x !== g.name) })} label={g.name} />) : <span className="fx-muted">No groups in the directory yet.</span>}
            </div>
          </Field>
        </Grid>
      )}
      <Field label="Where">
        <div style={{ display: 'grid', gap: 8 }}>
          <Toggle checked={a.access.console} onChange={(on) => access({ console: on })} label="Chats in this console" />
          <Toggle checked={a.access.phones} onChange={(on) => access({ phones: on })} label="Chats on phones and tablets (Fabrix on your network)" />
          <Toggle
            checked={a.access.computers}
            onChange={(on) => access({ computers: on })}
            label="Chats on their computers (FBRX Endpoint, when chats run on this server)"
            info={view.computersKnown ? `${view.computersKnown} computer${view.computersKnown === 1 ? '' : 's'} in the directory known on FBRX Mesh.` : 'No computer in the directory is known on FBRX Mesh yet: each shows up after its next directory sync.'}
          />
        </div>
      </Field>
      <Toggle checked={a.on} onChange={(on) => set({ on })} label={own ? 'On (off: only the agents given to someone answer here)' : 'On'} />
      </div>
    </Modal>
  );
}

/** Hermes Agent on the AI providers tab: whether its account has it, how to install it, and the agents it runs. */
export function HermesStatusCard() {
  const [, go] = useRoute();
  const h = usePoll<HermesServerView>('/v1/hermes', 30000);
  const { run, busy } = useAction();
  const v = h.data;
  if (h.error && !v) return <Callout tone="critical">{h.error}</Callout>;
  if (!v) return <Empty title="Loading…" />;
  const st = v.status;
  const [tone, words]: [StatusTone, string] = !st ? ['neutral', 'not known (the AI role does not answer)'] : !st.found ? ['warning', 'not installed for its account'] : st.error ? ['critical', 'does not start'] : ['good', st.version ? `found, ${st.version}` : 'found'];
  return (
    <Card title="Hermes Agent on this server" subtitle="It runs in an account of its own, fbrx-hermes: it can look around this server, but not change it as root or read the AI role’s chats, keys and settings.">
      <div className="fx-row" style={{ gap: 10, marginBottom: 12 }}>
        <Status tone={tone}>{words}</Status>
        {st?.path && <span className="mono fx-muted">{st.path}</span>}
        <span style={{ flex: 1 }} />
        {/* The core looks now, not the answer of the last minute: Hermes may have been installed a moment ago. */}
        <Button size="sm" icon="refresh" loading={busy === 'look'} onClick={() => void run('look', () => api('GET', '/v1/hermes?fresh=1').then(() => h.reload()))}>
          Look again
        </Button>
      </div>
      {st?.error && st.found && <Callout tone="critical">{st.error}</Callout>}
      {st && !st.found && st.error && /core's account|service is not running/.test(st.error) && <Callout tone="warning">{st.error}</Callout>}
      {st && !st.found && (
        <Callout tone="info" title="Install it for its account">
          <ol style={{ margin: '4px 0 0', paddingLeft: 18 }}>
            <li>
              In <b>Terminal</b> (or over SSH), open a shell as Hermes Agent’s own account:
              <CopyText value={v.install} />
            </li>
            <li>Install Hermes Agent there with its own installer, then set it up (its model and keys) until <span className="mono">hermes</span> works in that shell.</li>
            <li>
              Come back here and choose <b>Look again</b>. On a pair, do the same on the other server.
            </li>
          </ol>
        </Callout>
      )}
      <div className="fx-row" style={{ gap: 10, marginTop: 12 }}>
        <span className="fx-secondary">{v.agents.length ? `Runs ${v.agents.map((a) => (a.on ? a.name : `${a.name} (off)`)).join(', ')}.` : 'No agent runs on Hermes yet.'}</span>
        <span style={{ flex: 1 }} />
        <Button size="sm" icon="users" onClick={() => go('ai', 'agents')}>
          Agents
        </Button>
      </div>
    </Card>
  );
}
