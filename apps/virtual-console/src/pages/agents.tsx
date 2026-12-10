import { useState } from 'react';
import { AGENT_TOOL_LEVELS, DEFAULT_AGENT_NODE, type AiNodesView, FABRIX_AGENT_ID, NODE_AI_APPS, NODE_AI_APP_NAMES, NODE_PRESETS, NODE_PRESET_RULES, NODE_PRESET_WORDS, agentProblem, nodeFit, nodePresetLines, type AgentNode, type AgentToolLevel, type AgentAccess, type DirectoryStatus, type HermesServerView, type NodeAiApp, type NodePreset, type ServerAgent, type ServerAgentsView, type ServerResources } from '@fbrx/shared';
import { Button, Callout, Card, ChoiceCards, CopyText, Empty, Field, Grid, Input, Modal, Select, Status, TextArea, Toggle, useAction, useConfirm, type StatusTone } from '@fbrx/ui';
import { api } from '../api';
import { useApp, usePoll, useRoute } from '../state';
import { NODE_STATE } from './ai-nodes';

/**
 * The Agents tab (AI → Agents, 2.8.0): this server's named agents. Each runs Fabrix's own agent on one of the
 * server's AI providers, Hermes Agent, or a command-line AI app (Claude Code, Codex, Gemini CLI) in an AI Node of its
 * own, and is given to people and groups of the directory for the console, phones and tablets, and their computers. A
 * person's first agent in the list answers their chats unless they choose another.
 */

const WHO: Array<{ value: AgentAccess['who']; title: string; description: string }> = [
  { value: 'admins', title: 'Administrators', description: 'The console’s administrators only.' },
  { value: 'chosen', title: 'People and groups you choose', description: 'The administrators, and the people and directory groups below.' },
  { value: 'everyone', title: 'Everyone who may chat here', description: 'Every person who may chat with this server.' },
];
const TOOLS: Record<AgentToolLevel, { title: string; description: string }> = {
  none: { title: 'Answers only', description: 'No tools: it answers from what it knows and what it is told.' },
  read: { title: 'Looks things up', description: 'Tools that only read or look; nothing on the server changes.' },
  all: { title: 'What this server’s policy allows', description: 'Every tool, asking first where the policy says so.' },
};
const isApp = (kind: string): kind is NodeAiApp => (NODE_AI_APPS as readonly string[]).includes(kind);
/** The AI providers each app signs in with (appProviderFits), for when none on this server does yet. */
const FITS: Record<NodeAiApp, string> = {
  'claude-code': 'an Anthropic provider',
  codex: 'an OpenAI provider, or a service that speaks its API',
  gemini: 'Google’s Gemini API (an OpenAI-compatible provider at generativelanguage.googleapis.com)',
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
  node: null,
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
  const r = a.runs;
  const model = r.model ? `, ${r.model}` : '';
  const node = a.node ? ` in an AI Node (${a.node.cores} ${a.node.cores === 1 ? 'core' : 'cores'}, ${a.node.memoryGb} GB, ${NODE_PRESET_WORDS[a.node.preset].title})` : '';
  if (r.kind === 'hermes') return `Hermes Agent${r.profile ? `, profile ${r.profile}` : ''}${model}${node}`;
  if (r.kind !== 'fabrix') {
    const key = r.providerId ? `, with ${v.providers.find((x) => x.id === r.providerId)?.name ?? r.providerId}` : '';
    return `${NODE_AI_APP_NAMES[r.kind]}${model}${key}${node}`;
  }
  const p = r.providerId ? (v.providers.find((x) => x.id === r.providerId)?.name ?? r.providerId) : 'this server’s AI';
  return `Fabrix on ${p}${model}${node}`;
}

/** What it may do: the preset's, in a node. */
const toolsOf = (a: ServerAgent): AgentToolLevel => (a.node ? NODE_PRESET_RULES[a.node.preset].tools : a.tools);

export function AgentsTab() {
  const app = useApp();
  const [, go] = useRoute();
  const admin = app.can('admin');
  const r = usePoll<ServerAgentsView>('/v1/agents', 30000);
  const nodes = usePoll<AiNodesView>(r.data?.agents.some((a) => a.node) ? '/v1/ai-nodes' : null, 10000);
  const { run, busy } = useAction();
  const { confirm, dialog } = useConfirm();
  const [editing, setEditing] = useState<{ agent: ServerAgent; isNew: boolean } | null>(null);
  const v = r.data;
  if (r.error && !v) return <Callout tone="critical">{r.error}</Callout>;
  if (!v) return <Empty title="Loading…" />;
  const ids = v.agents.map((a) => a.id);
  // In a node, Hermes comes with the node; on the server, from its own account here.
  const hermesAgent = v.agents.find((a) => a.runs.kind === 'hermes' && !a.node);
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
        <div className="fx-rowcards">
          {v.agents.map((a, i) => (
            <div key={a.id} className="fx-rowcard">
              <div className="fx-rowcard-order">{i + 1}</div>
              <div className="fx-rowcard-body">
                <div className="fx-row" style={{ gap: 8 }}>
                  <b>{a.name}</b>
                  {a.id === FABRIX_AGENT_ID && <span className="fx-badge">this server’s own</span>}
                  {!a.on && <Status tone="neutral">off</Status>}
                  {v.mine.console.includes(a.id) && <Status tone="good">yours here</Status>}
                  {a.node && (() => {
                    const n = nodes.data?.nodes.find((x) => x.agentId === a.id);
                    return n && <Status tone={NODE_STATE[n.state].tone}>AI Node {NODE_STATE[n.state].words}</Status>;
                  })()}
                  {a.node && (app.can('operator') || v.mine.console.includes(a.id)) && (
                    <a onClick={() => go('vms', 'nodes', a.id)}>
                      Its AI Node
                    </a>
                  )}
                </div>
                {a.purpose && <div className="fx-secondary">{a.purpose}</div>}
                <div className="fx-rowcard-sub">
                  {runsWords(a, v)} · {TOOLS[toolsOf(a)].title.toLowerCase()} · {whoWords(a)}
                </div>
              </div>
              {admin && (
                <div className="fx-rowcard-actions">
                  <Button size="sm" variant="ghost" icon="chevronUp" aria-label={`Move ${a.name} up`} title="Up" disabled={i === 0 || !!busy} onClick={() => move(a.id, -1)} />
                  <Button size="sm" variant="ghost" icon="chevronDown" aria-label={`Move ${a.name} down`} title="Down" disabled={i === v.agents.length - 1 || !!busy} onClick={() => move(a.id, 1)} />
                  <Button size="sm" onClick={() => setEditing({ agent: a, isNew: false })}>Change</Button>
                  {a.id !== FABRIX_AGENT_ID ? <Button size="sm" variant="ghost" icon="trash" aria-label={`Remove ${a.name}`} title="Remove" disabled={!!busy} onClick={() => void remove(a)} /> : <span className="fx-rowcard-gap" aria-hidden />}
                </div>
              )}
            </div>
          ))}
        </div>
        {hermesAgent && v.hermes && !v.hermes.found && (
          <Callout tone="warning" title="Hermes Agent is not installed for its account">
            Agents run by Hermes are answered by this server’s own agent until it is.{' '}
            {admin ? (
              <>
                <a onClick={() => setEditing({ agent: hermesAgent, isNew: false })}>Change {hermesAgent.name}</a> to see how to install it.
              </>
            ) : (
              'An administrator installs it from that agent’s settings.'
            )}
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
  const res = usePoll<ServerResources>('/v1/resources', 30000).data;
  const { run, busy } = useAction();
  const own = a.id === FABRIX_AGENT_ID;
  const set = (patch: Partial<ServerAgent>) => setA((x) => ({ ...x, ...patch }));
  const access = (patch: Partial<AgentAccess>) => setA((x) => ({ ...x, access: { ...x.access, ...patch } }));
  const users = (dir.data?.users ?? []).filter((u) => u.enabled);
  const groups = (dir.data?.groups ?? []).filter((g) => !g.builtIn);
  const r = a.runs;
  const runsValue = r.kind === 'fabrix' ? `fabrix:${r.providerId ?? ''}` : r.kind;
  const node = (patch: Partial<AgentNode>) => setA((x) => ({ ...x, node: { ...(x.node ?? DEFAULT_AGENT_NODE), ...patch } }));
  // What the server has: a node bigger than it could ever give is refused, one that would not start now is said so.
  const fit = a.node && res ? nodeFit(a.node, res) : null;
  const problem = agentProblem(a) ?? fit?.never ?? null;
  // The apps run only in a node: choosing one gives the agent its node.
  const runsOn = (v: string) => {
    const runs: ServerAgent['runs'] = v === 'hermes' ? { kind: 'hermes', profile: '', model: '' } : isApp(v) ? { kind: v, model: '', providerId: null } : { kind: 'fabrix', providerId: v.slice('fabrix:'.length) || null, model: '' };
    setA((x) => ({ ...x, runs, node: isApp(v) ? (x.node ?? DEFAULT_AGENT_NODE) : x.node }));
  };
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
          <Button variant="primary" loading={busy === 'save'} disabled={!a.name.trim() || !!problem} onClick={() => void save()}>Save</Button>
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
        <Field label="Runs" help={isApp(r.kind) ? `${NODE_AI_APP_NAMES[r.kind]} runs only in an AI Node of its own: a small virtual machine this server starts, away from the server and the office network.` : undefined}>
          <Select
            value={runsValue}
            onChange={(e) => runsOn(e.target.value)}
            options={[
              { value: 'fabrix:', label: 'Fabrix, on this server’s AI (AI → Models)' },
              ...view.providers.map((p) => ({ value: `fabrix:${p.id}`, label: `Fabrix, on ${p.name}` })),
              { value: 'hermes', label: 'Hermes Agent' },
              ...NODE_AI_APPS.map((k) => ({ value: k, label: `${NODE_AI_APP_NAMES[k]}, in an AI Node` })),
            ]}
          />
        </Field>
        <Field label="Model" help={r.kind === 'fabrix' ? 'Empty: the provider’s own choice.' : 'Empty: the model it is set up with.'}>
          <Input value={r.model} maxLength={200} onChange={(e) => set({ runs: { ...r, model: e.target.value } })} placeholder={r.kind === 'fabrix' ? (view.providers.find((p) => p.id === r.providerId)?.models[0] ?? 'the default') : 'its own'} />
        </Field>
        {r.kind === 'hermes' && (
          <Field label="Hermes profile" help="Empty: its default profile.">
            <Input value={r.profile} maxLength={64} onChange={(e) => set({ runs: { kind: 'hermes', profile: e.target.value.trim(), model: r.model } })} placeholder="default" />
          </Field>
        )}
        {r.kind !== 'fabrix' && r.kind !== 'hermes' && <AppKey app={r.kind} chosen={r.providerId ?? null} view={view} onChange={(providerId) => set({ runs: { ...r, providerId } })} />}
      </Grid>
      {r.kind === 'hermes' && !a.node && <HermesSetup />}
      {!own && !isApp(r.kind) && (
        <Field label="Where it runs">
          <ChoiceCards<'host' | 'node'>
            label="Where it runs"
            value={a.node ? 'node' : 'host'}
            onChange={(w) => set({ node: w === 'node' ? (a.node ?? DEFAULT_AGENT_NODE) : null })}
            options={[
              { value: 'host', title: 'On this server', description: 'Beside this server’s own agent.' },
              { value: 'node', title: 'In an AI Node of its own', description: 'A small virtual machine this server starts: its tools never touch the server or another agent.' },
            ]}
          />
        </Field>
      )}
      {a.node && (
        <>
          <Grid cols={3}>
            <Field label="Cores">
              <Input type="number" min={1} max={32} value={a.node.cores} onChange={(e) => node({ cores: Math.max(1, Math.min(32, Math.round(Number(e.target.value) || 1))) })} />
            </Field>
            <Field label="Memory (GB)" help="All of it, or the node does not start.">
              <Input type="number" min={1} max={256} value={a.node.memoryGb} onChange={(e) => node({ memoryGb: Math.max(1, Math.min(256, Math.round(Number(e.target.value) || 1))) })} />
            </Field>
            <Field label="Disk (GB)">
              <Input type="number" min={10} max={2000} value={a.node.diskGb} onChange={(e) => node({ diskGb: Math.max(10, Math.min(2000, Math.round(Number(e.target.value) || 10))) })} />
            </Field>
          </Grid>
          {res && (
            <div className="fx-help" style={{ marginTop: -6 }}>
              This server has {res.host.threads} threads and {Math.round(res.host.memoryMb / 1024)} GB of memory, and keeps {Math.round(res.reserveMb / 1024)} GB for itself. Free now: {res.free.cores} threads and{' '}
              {Math.round((res.free.memoryMb / 1024) * 10) / 10} GB of memory{res.host.diskFreeGb !== null ? `, ${Math.floor(res.host.diskFreeGb)} GB of disk` : ''}.
            </div>
          )}
          {fit?.now && <Callout tone="warning">{fit.now}.</Callout>}
          <Field label="Governance" help="Whatever the preset, a node never reaches the office network or the server, and everything it does is in the audit log.">
            <ChoiceCards<NodePreset> label="Governance" value={a.node.preset} onChange={(preset) => node({ preset })} options={NODE_PRESETS.map((p) => ({ value: p, ...NODE_PRESET_WORDS[p] }))} />
          </Field>
          <ul className="fx-help agents-preset-lines">
            {nodePresetLines(a.node.preset).map((l) => (
              <li key={l}>{l}</li>
            ))}
          </ul>
        </>
      )}
      {r.kind === 'fabrix' && (
        <Field label="Instructions" help="Added to Fabrix’s own in every chat with this agent.">
          <TextArea rows={3} maxLength={4000} value={a.instructions} onChange={(e) => set({ instructions: e.target.value })} placeholder="Answer for the finance team. Keep it short." />
        </Field>
      )}
      {r.kind === 'fabrix' && !a.node && (
        <Field label="What its tools may do">
          <ChoiceCards<AgentToolLevel> label="What its tools may do" value={a.tools} onChange={(tools) => set({ tools })} options={AGENT_TOOL_LEVELS.map((t) => ({ value: t, ...TOOLS[t] }))} />
        </Field>
      )}
      {r.kind !== 'fabrix' && (
        <Callout tone="info">
          {r.kind === 'hermes' ? 'Hermes Agent' : NODE_AI_APP_NAMES[r.kind]} works under its own settings: its model, its tools and when it asks first{a.node ? ', within the node’s preset' : ''}. What it does with FBRX’s tools still goes through this server’s approvals.
          {isApp(r.kind) && ` This server gets ${NODE_AI_APP_NAMES[r.kind]} from its maker’s npm package, under its maker’s terms, and keeps it up to date; its AI Node installs it from here.`}
        </Callout>
      )}
      {problem && <Callout tone="warning">{problem}</Callout>}
      <Field label="Whom it answers">
        <ChoiceCards<AgentAccess['who']> label="Whom it answers" value={a.access.who} onChange={(who) => access({ who })} options={WHO} />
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

/** Hermes Agent in the agent editor: whether its own account has it, and how to install it there. */
/**
 * Which of the server's AI providers an app in a node signs in with. Its key stays on this server, which adds it as
 * the app's requests pass through: the node never holds it.
 */
function AppKey({ app, chosen, view, onChange }: { app: NodeAiApp; chosen: string | null; view: ServerAgentsView; onChange: (id: string | null) => void }) {
  const fits = view.providers.filter((p) => p.apps.includes(app));
  const gone = chosen && !fits.some((p) => p.id === chosen);
  return (
    <Field
      label="Signs in with"
      help={
        fits.length
          ? 'The provider’s key stays on this server: the node’s app reaches the provider through it.'
          : `No AI provider on this server fits ${NODE_AI_APP_NAMES[app]} yet. Under AI → AI providers, add ${FITS[app]}.`
      }
    >
      <Select
        value={chosen ?? ''}
        onChange={(e) => onChange(e.target.value || null)}
        options={[
          { value: '', label: fits[0] ? `The first that fits (${fits[0].name})` : 'None fits yet' },
          ...fits.map((p) => ({ value: p.id, label: p.name })),
          ...(gone ? [{ value: chosen, label: `${chosen} (off, or not for ${NODE_AI_APP_NAMES[app]})` }] : []),
        ]}
      />
    </Field>
  );
}

function HermesSetup() {
  const h = usePoll<HermesServerView>('/v1/hermes', 30000);
  const { run, busy } = useAction();
  const v = h.data;
  if (h.error && !v) return <Callout tone="critical">{h.error}</Callout>;
  if (!v) return null;
  const st = v.status;
  const [tone, words]: [StatusTone, string] = !st ? ['neutral', 'not known (the AI role does not answer)'] : !st.found ? ['warning', 'not installed for its account'] : st.error ? ['critical', 'does not start'] : ['good', st.version ? `found, ${st.version}` : 'found'];
  return (
    <Field label="Hermes Agent on this server" help="It runs in an account of its own, fbrx-hermes: it can look around this server, but not change it as root or read the AI role’s chats, keys and settings.">
      <div className="fx-row" style={{ gap: 10 }}>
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
    </Field>
  );
}
