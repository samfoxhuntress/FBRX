import { useEffect, useState } from 'react';
import {
  ASSIST_PRIORITIES,
  ASSIST_TERMINAL,
  type ApprovalRequest,
  type AssistMode,
  type AssistOffer,
  type AssistPriority,
  type AssistSession,
  type AssistTools,
  type CatalogModel,
  type DirectoryStatus,
  type DownloadProgress,
  type HermesPolicy,
  type HermesServerView,
  type InstalledModel,
  isCidr,
  modelFit,
  type ModelFit,
  MESH_TRAFFIC_CLASSES,
  MESH_TRAFFIC_CLASS_WORDS,
  networkOf,
  type MeshDevice,
  type MeshNetworkStatus,
  type MeshPathTest,
  type MeshTrafficClass,
  type MeshPermissions,
  type MeshStatus,
  type ModelInfo,
  type ProviderConfig,
  type ProviderStatus,
  type RuntimeHardware,
  type RuntimeStatus,
  type Settings,
} from '@fbrx/shared';
import { Button, Callout, Card, ChoiceCards, CopyText, Empty, Field, Grid, Input, KeyValue, Page, Select, Status, Tabs, TextArea, Toggle, formatBytes, timeAgo, useAction, useConfirm, type StatusTone } from '@fbrx/ui';
import { api } from '../api';
import { coreCall, useCore, type CoreState } from '../core';
import { useApp, usePoll, useRoute } from '../state';
import { RequestLog, WorkQueue } from './mesh-queue';

interface CoreSettings {
  settings: { general: { deviceName: string }; ai: Pick<Settings['ai'], 'defaultProvider' | 'defaultModel' | 'agentName' | 'providers'>; mesh: Settings['mesh']; runtime?: { contextSize: number } };
  locked: string[];
}
type AssistSettings = Settings['mesh']['assist'];

const MODES: Array<{ value: AssistMode; label: string }> = [
  { value: 'off', label: 'Never' },
  { value: 'ask', label: 'Ask an operator here first' },
  { value: 'auto', label: 'Automatically (policy still applies)' },
];
const PRIORITY_WORDS: Record<AssistPriority, string> = { background: 'Background', normal: 'Normal', high: 'High', urgent: 'Urgent (controllers only)' };
const TOOL_WORDS: Record<AssistTools, string> = { none: 'Think and answer only', read: 'Look things up (changes nothing)', all: 'Anything its policy allows' };
const STATUS_TONE: Record<AssistSession['status'], StatusTone> = { 'waiting-approval': 'warning', queued: 'info', running: 'busy', done: 'good', denied: 'neutral', error: 'critical', cancelled: 'neutral' };
const STATUS_WORDS: Record<AssistSession['status'], string> = { 'waiting-approval': 'waiting for a yes', queued: 'queued', running: 'working', done: 'done', denied: 'declined', error: 'failed', cancelled: 'stopped' };
const TRIGGER_WORDS: Record<AssistSession['trigger'], string> = { agent: 'consulted by the agent', steps: 'ran out of steps', provider: 'AI provider stopped answering', person: 'sent by a person', controller: 'sent by a controller' };
const PERMS: Array<{ key: keyof MeshPermissions; label: string; help: string }> = [
  { key: 'status', label: 'See status', help: 'Health and status of this server' },
  { key: 'chat', label: 'Messages', help: 'Send and receive messages' },
  { key: 'ask', label: 'Ask the agent', help: 'Ask this server’s agent to do things (it still follows this server’s policy)' },
  { key: 'approve', label: 'Approve actions', help: 'Approve or deny actions waiting on this server' },
  { key: 'alerts', label: 'Alerts', help: 'Receive this server’s alerts' },
  { key: 'assist', label: 'Help with AI', help: 'Ask this server’s AI to help with its own work (the Mesh Assist settings decide whether someone here is asked)' },
  { key: 'network', label: 'Network protection', help: 'This server’s FBRX MiniDome may tell it about threats seen coming from this server, and see how this server is protected (rarely needed for a server)' },
  { key: 'command', label: 'Controller', help: 'Its work runs here without asking, may be urgent, and may stop lower-priority help. Still follows this server’s policy.' },
];

type Tab = 'assist' | 'queue' | 'log' | 'computers' | 'network' | 'provider' | 'models' | 'hermes';
const MESH_TABS: readonly Tab[] = ['assist', 'queue', 'log', 'computers', 'network'];
const AI_TABS: readonly Tab[] = ['models', 'provider', 'hermes'];

/**
 * Mesh and AI, two pages (one page, Mesh & AI, before 2.7.1). Mesh: the FBRX core on this server lends its AI to the
 * other computers on FBRX Mesh and borrows theirs (Mesh Assist), hands out work, and marks its own traffic. AI: the
 * models it runs, its AI provider and Hermes Agent. Everything is the server's own setting, changed only by its
 * administrators; operators answer requests for help and hand out work.
 */
export function MeshAiPage({ kind, tab }: { kind: 'mesh' | 'ai'; tab?: string }) {
  const [, go] = useRoute();
  const state = usePoll<CoreState>('/v1/core', 15000);
  const app = useApp();
  // A link from before the split (mesh/hermes, say) opens the tab where it is now.
  const other = kind === 'mesh' ? AI_TABS : MESH_TABS;
  useEffect(() => {
    if (tab && other.includes(tab as Tab)) go(kind === 'mesh' ? 'ai' : 'mesh', tab);
  }, [tab, kind]);
  const mine = kind === 'mesh' ? MESH_TABS : AI_TABS;
  const fallback: Tab = kind === 'mesh' ? 'assist' : 'models';
  // Hermes Agent is one of the AI providers (beside Claude, OpenAI and the rest) since 2.7.1: ai/hermes opens them.
  const asked = tab === 'hermes' ? 'provider' : tab;
  const active = (mine.includes(asked as Tab) && (asked !== 'log' || app.can('admin')) ? asked : fallback) as Tab;
  const s = state.data;
  return (
    <Page
      title={kind === 'mesh' ? 'Mesh' : 'AI'}
      description={
        kind === 'mesh'
          ? 'The computers this server works with on FBRX Mesh, and Mesh Assist: lending AI to each other when one runs out of steps or credits, and handing out work.'
          : 'The AI behind this server’s Fabrix: the models it runs here, an AI provider, and Hermes Agent.'
      }
    >
      {!s ? (
        <Empty title="Loading…" />
      ) : !s.installed ? (
        <Card title="The AI role is not installed">
          <p className="fx-secondary">
            FBRX Server's <b>ai</b> role runs the FBRX core next to FBRX Virtual: an AI agent, FBRX Mesh and Mesh Assist. Add it on the server with:
          </p>
          <CopyText value="sudo ./install.sh --roles virtual,ai" />
        </Card>
      ) : !s.running ? (
        <Callout tone="critical" title="The FBRX core is not running">
          {s.error ?? 'It does not answer.'} On the server: <span className="mono">sudo systemctl status fbrx-core</span>
        </Callout>
      ) : (
        <>
          <Tabs<Tab>
            active={active}
            onChange={(t) => go(kind, t)}
            tabs={
              kind === 'mesh'
                ? [
                    { id: 'assist', label: 'Mesh Assist' },
                    { id: 'queue', label: 'Work queue' },
                    ...(app.can('admin') ? [{ id: 'log' as const, label: 'Log' }] : []),
                    { id: 'computers', label: 'Computers on the mesh' },
                    { id: 'network', label: 'Prefer Mesh' },
                  ]
                : [
                    { id: 'models', label: 'Models on this server' },
                    { id: 'provider', label: 'AI providers' },
                  ]
            }
          />
          {active === 'assist' && <Assist />}
          {active === 'queue' && <WorkQueue />}
          {active === 'log' && <RequestLog />}
          {active === 'computers' && <Computers />}
          {active === 'network' && <PreferMesh />}
          {active === 'provider' && (
            <>
              <Provider />
              {app.can('operator') && <Hermes />}
            </>
          )}
          {active === 'models' && <Models />}
        </>
      )}
    </Page>
  );
}

// ------------------------------------------------------------------------------------------ Mesh Assist

function Assist() {
  const app = useApp();
  const settings = useCore<CoreSettings>('settings.get', 30000);
  const mesh = useCore<MeshStatus>('mesh.status', 15000);
  const sessions = useCore<AssistSession[]>('mesh.assist.sessions', 4000);
  const approvals = useCore<ApprovalRequest[]>('approvals.list', 4000);
  const [helpers, setHelpers] = useState<AssistOffer[] | null>(null);
  const { run, busy } = useAction();
  const a = settings.data?.settings.mesh.assist;
  const agent = settings.data?.settings.ai.agentName ?? 'The agent';
  const admin = app.can('admin');
  if (settings.error) return <Callout tone="critical">{settings.error}</Callout>;
  if (!a || !mesh.data) return <Empty title="Loading…" />;
  const set = (patch: Partial<AssistSettings>) =>
    void run('set', async () => settings.set(await coreCall<CoreSettings>('settings.update', { patch: { mesh: { assist: patch } } })), 'Saved');
  const computers = mesh.data.devices.filter((d) => d.kind === 'desktop');
  const waiting = (approvals.data ?? []).filter((x) => admin || x.tool === 'mesh.assist');
  return (
    <>
      {!mesh.data.enabled && (
        <Callout tone="warning" title="FBRX Mesh is off on this server">
          Mesh Assist works between paired computers. {admin ? 'Turn the mesh on under Computers on the mesh.' : 'An administrator turns it on.'}
        </Callout>
      )}
      {waiting.length > 0 && (
        <Card title="Waiting for a yes" subtitle="Requests for this server's help (and, for administrators, anything else its agent wants to do).">
          {waiting.map((w) => (
            <div key={w.id} className="vt-approval">
              <div className="vt-approval-what">
                <Status tone="warning">{w.tool === 'mesh.assist' ? 'Mesh Assist' : w.risk}</Status>
                <strong>{w.toolTitle}</strong>
              </div>
              <span className="fx-muted vt-approval-why">
                {w.reason} · {timeAgo(w.requestedAt)}
              </span>
              {app.can('operator') && (
                <span className="fx-row" style={{ gap: 6 }}>
                  <Button size="sm" variant="primary" loading={busy === `y${w.id}`} onClick={() => void run(`y${w.id}`, () => coreCall('approvals.resolve', { id: w.id, decision: 'approve' })).then(() => approvals.reload())}>
                    Yes
                  </Button>
                  <Button size="sm" loading={busy === `n${w.id}`} onClick={() => void run(`n${w.id}`, () => coreCall('approvals.resolve', { id: w.id, decision: 'deny' })).then(() => approvals.reload())}>
                    No
                  </Button>
                </span>
              )}
            </div>
          ))}
        </Card>
      )}

      <Card
        title="How this server works with the others"
        subtitle={`When ${agent} here runs out of steps or its AI provider stops answering (credits, limits, an outage), another computer finishes the task; and this server can take on work for the others.`}
        actions={
          mesh.data.running && (
            <Button size="sm" icon="refresh" loading={busy === 'helpers'} onClick={() => void run('helpers', () => coreCall<AssistOffer[]>('mesh.assist.helpers')).then((h) => h && setHelpers(h))}>
              Who can help?
            </Button>
          )
        }
      >
        {!admin && <Callout tone="info">Only administrators change these.</Callout>}
        <Grid cols={2}>
          <fieldset className="vt-fieldset" disabled={!admin}>
            <div className="fx-label">This server asking for help</div>
            <Field label="Bring another computer's AI in">
              <Select value={a.request} onChange={(e) => set({ request: e.target.value as AssistMode })} options={MODES} />
            </Field>
            <Toggle disabled={!admin} checked={a.onStepLimit} onChange={(v) => set({ onStepLimit: v })} label={`When ${agent} runs out of steps`} />
            <Toggle disabled={!admin} checked={a.onProviderError} onChange={(v) => set({ onProviderError: v })} label="When the AI provider stops answering" />
            <Toggle disabled={!admin} checked={a.agentMayConsult} onChange={(v) => set({ agentMayConsult: v })} label={`${agent} may consult other computers itself`} />
            <Field label="Priority of this server's requests">
              <Select value={a.priority} onChange={(e) => set({ priority: e.target.value as AssistPriority })} options={ASSIST_PRIORITIES.map((p) => ({ value: p, label: PRIORITY_WORDS[p] }))} />
            </Field>
          </fieldset>
          <fieldset className="vt-fieldset" disabled={!admin}>
            <div className="fx-label">This server helping others</div>
            <Field label={`Lend ${agent} to other computers`}>
              <Select value={a.offer} onChange={(e) => set({ offer: e.target.value as AssistMode })} options={MODES} />
            </Field>
            <Field label={`While helping, ${agent} here may`}>
              <Select value={a.tools} onChange={(e) => set({ tools: e.target.value as AssistTools })} options={(['none', 'read', 'all'] as AssistTools[]).map((t) => ({ value: t, label: TOOL_WORDS[t] }))} />
            </Field>
            <Grid cols={2}>
              <Field label="Help at the same time">
                <Input type="number" min={1} max={8} value={a.maxConcurrent} onChange={(e) => set({ maxConcurrent: Math.max(1, Math.min(8, Number(e.target.value) || 1)) })} />
              </Field>
              <Field label="Steps per request">
                <Input type="number" min={1} max={100} value={a.maxSteps} onChange={(e) => set({ maxSteps: Math.max(1, Math.min(100, Number(e.target.value) || 1)) })} />
              </Field>
            </Grid>
            <Toggle disabled={!admin} checked={a.allowPreempt} onChange={(v) => set({ allowPreempt: v })} label="Urgent work from a controller may stop lower-priority help" />
            <Toggle disabled={!admin} checked={a.hostFirst} onChange={(v) => set({ hostFirst: v })} label="This server’s own requests go first (its console, its people), before help for the mesh" />
          </fieldset>
        </Grid>
        <div className="vt-controller">
          <Toggle disabled={!admin} checked={a.controller} onChange={(v) => set({ controller: v })} label="This server is a controller" />
          <div className="fx-help">
            A controller hands out work as an administrator would: it runs without asking on computers that gave this server the <em>Controller</em> permission, may be urgent, and may stop lower-priority help there. Computers that did not give that permission treat it like anyone else. Each computer always applies its own policy, and help is never passed along twice.
          </div>
          <div className="fx-muted" style={{ fontSize: 12 }}>
            Roles this server announces: {a.roles.length ? a.roles.join(', ') : 'none'} (set when FBRX Server is installed: <span className="mono">install.sh --roles</span>)
          </div>
        </div>

        {helpers && (
          <div style={{ marginTop: 14 }}>
            <div className="fx-label">Right now</div>
            {helpers.length === 0 && <div className="fx-muted">No paired computer answered.</div>}
            {helpers.map((h) => (
              <div key={h.deviceId} className="fx-list-item">
                <Status tone={h.accepts === 'off' || !h.ai.ready ? 'neutral' : h.accepts === 'auto' ? 'good' : 'warning'}>{h.accepts === 'off' ? 'cannot help' : h.accepts === 'auto' ? 'helps right away' : 'asks first'}</Status>
                <strong>{h.name}</strong>
                <span className="fx-muted" style={{ flex: 1 }}>
                  {h.ai.ready ? `${h.ai.model ?? 'AI ready'}${h.ai.local ? ' (local)' : ''}` : (h.reason ?? 'no AI ready')} · busy {h.busy}/{h.capacity}
                  {h.queued ? `, ${h.queued} waiting` : ''}
                  {h.roles.length ? ` · ${h.roles.join(', ')}` : ''}
                  {h.load.cpu !== null ? ` · processor ${Math.round(h.load.cpu)}%` : ''}
                </span>
              </div>
            ))}
          </div>
        )}
      </Card>

      {app.can('operator') && mesh.data.running && computers.length > 0 && (
        <Card title="Hand out work" subtitle={a.controller ? 'As a controller: computers that made this server a controller start right away.' : 'Each computer asks or helps according to its own Mesh Assist settings.'}>
          <SendWork computers={computers} defaultPriority={a.priority} controller={a.controller} onSent={() => void sessions.reload()} />
        </Card>
      )}

      <Card title="Help asked and given">
        <SessionList sessions={sessions.data ?? []} canAct={app.can('operator')} onChanged={() => void sessions.reload()} />
      </Card>
    </>
  );
}

function SendWork({ computers, defaultPriority, controller, onSent }: { computers: MeshDevice[]; defaultPriority: AssistPriority; controller: boolean; onSent: () => void }) {
  const [goal, setGoal] = useState('');
  const [target, setTarget] = useState('any');
  const [priority, setPriority] = useState<AssistPriority>(defaultPriority);
  const [tools, setTools] = useState<AssistTools>('read');
  const { run, busy } = useAction();
  const priorities = ASSIST_PRIORITIES.filter((p) => controller || p !== 'urgent');
  return (
    <div className="fx-form">
      <TextArea rows={3} value={goal} onChange={(e) => setGoal(e.target.value)} placeholder="For example: check the disks on every server and tell me which have less than 15% free" />
      <Grid cols={3}>
        <Field label="To">
          <Select value={target} onChange={(e) => setTarget(e.target.value)} options={[{ value: 'any', label: 'The best one available' }, { value: 'all', label: 'Every computer' }, ...computers.map((c) => ({ value: c.id, label: c.name }))]} />
        </Field>
        <Field label="Priority">
          <Select value={priority} onChange={(e) => setPriority(e.target.value as AssistPriority)} options={priorities.map((p) => ({ value: p, label: PRIORITY_WORDS[p] }))} />
        </Field>
        <Field label="They may">
          <Select value={tools} onChange={(e) => setTools(e.target.value as AssistTools)} options={(['none', 'read', 'all'] as AssistTools[]).map((t) => ({ value: t, label: TOOL_WORDS[t] }))} />
        </Field>
      </Grid>
      <Button
        variant="primary"
        icon="send"
        loading={busy === 'send'}
        disabled={!goal.trim()}
        onClick={() =>
          void run('send', () => coreCall('mesh.assist.send', { peerIds: target === 'any' ? 'any' : target === 'all' ? computers.map((c) => c.id) : [target], goal, priority, tools }), 'Sent').then((r) => {
            if (!r) return;
            setGoal('');
            onSent();
          })
        }
      >
        Send
      </Button>
    </div>
  );
}

function SessionList({ sessions, canAct, onChanged }: { sessions: AssistSession[]; canAct: boolean; onChanged: () => void }) {
  const [open, setOpen] = useState<string | null>(null);
  const [follow, setFollow] = useState('');
  const { run, busy } = useAction();
  if (!sessions.length) return <div className="fx-muted">No help asked or given yet.</div>;
  return (
    <div>
      {sessions.slice(0, 50).map((s) => {
        const active = !ASSIST_TERMINAL.includes(s.status);
        return (
          <div key={s.id} className="vt-assist-row">
            <button className="vt-assist-head" onClick={() => setOpen(open === s.id ? null : s.id)}>
              <span className="mono fx-muted" title={s.direction === 'out' ? 'Asked from this server' : 'Given by this server'}>
                {s.direction === 'out' ? '→' : '←'}
              </span>
              <strong>{s.peerName}</strong>
              <span className="vt-assist-goal">{s.goal}</span>
              <span className="fx-badge">{s.priority}</span>
              <Status tone={STATUS_TONE[s.status]}>{STATUS_WORDS[s.status]}</Status>
              <span className="fx-muted" style={{ fontSize: 12 }}>{timeAgo(s.createdAt)}</span>
            </button>
            {open === s.id && (
              <div className="vt-assist-body">
                <div className="fx-muted" style={{ fontSize: 12 }}>
                  {s.direction === 'out' ? `Asked from this server, ${TRIGGER_WORDS[s.trigger]}` : `Given here to ${s.peerName}, ${TRIGGER_WORDS[s.trigger]}`}
                  {s.admin && s.trigger !== 'controller' ? ' · as a controller' : ''} · {s.steps} step{s.steps === 1 ? '' : 's'}
                  {s.tools.length ? ` · used ${[...new Set(s.tools)].join(', ')}` : ''}
                </div>
                <div className="fx-secondary" style={{ whiteSpace: 'pre-wrap' }}>{s.goal}</div>
                {s.answer && <div className="vt-assist-answer">{s.answer}</div>}
                {s.error && <Callout tone={s.status === 'error' ? 'critical' : 'info'}>{s.error}</Callout>}
                {canAct && (
                  <div className="fx-actions">
                    {active && (
                      <Button size="sm" variant="danger" loading={busy === `c${s.id}`} onClick={() => void run(`c${s.id}`, () => coreCall('mesh.assist.cancel', { sessionId: s.id })).then(onChanged)}>
                        Stop
                      </Button>
                    )}
                    {!active && s.direction === 'out' && s.status === 'done' && (
                      <>
                        <div style={{ flex: 1 }}>
                          <Input value={follow} onChange={(e) => setFollow(e.target.value)} placeholder={`Ask ${s.peerName} a follow-up`} />
                        </div>
                        <Button
                          size="sm"
                          icon="send"
                          loading={busy === `f${s.id}`}
                          disabled={!follow.trim()}
                          onClick={() =>
                            void run(`f${s.id}`, () => coreCall('mesh.assist.followUp', { sessionId: s.id, text: follow })).then((r) => {
                              if (!r) return;
                              setFollow('');
                              onChanged();
                            })
                          }
                        >
                          Ask
                        </Button>
                      </>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

// ------------------------------------------------------------------------------------- computers

function Computers() {
  const app = useApp();
  const admin = app.can('admin');
  const mesh = useCore<MeshStatus>('mesh.status', 5000);
  const { run, busy } = useAction();
  const { confirm, dialog } = useConfirm();
  const [code, setCode] = useState('');
  const [host, setHost] = useState('');
  const m = mesh.data;
  if (mesh.error) return <Callout tone="critical">{mesh.error}</Callout>;
  if (!m) return <Empty title="Loading…" />;
  const act = (key: string, method: string, params?: unknown, ok?: string) => void run(key, () => coreCall(method, params), ok).then(() => mesh.reload());
  const setPerm = (d: MeshDevice, key: keyof MeshPermissions, v: boolean) =>
    void run(`p${d.id}${key}`, () => coreCall('mesh.setPermissions', { id: d.id, permissions: { [key]: v } })).then(() => mesh.reload());
  return (
    <>
      {dialog}
      <Grid cols={2}>
        <Card
          title="This server on the mesh"
          actions={admin && <Toggle checked={m.enabled} onChange={(v) => act('enable', 'mesh.setEnabled', { enabled: v }, v ? 'FBRX Mesh is on' : 'FBRX Mesh is off')} label={m.enabled ? 'On' : 'Off'} />}
        >
          <KeyValue
            items={[
              ['Name', m.self.name],
              ['State', <Status key="s" tone={m.running ? 'good' : m.enabled ? 'critical' : 'neutral'}>{m.running ? 'Running' : m.enabled ? 'Not running' : 'Off'}</Status>],
              ['Addresses', m.self.addresses.length ? `${m.self.addresses.join(', ')} (port ${m.port})` : '—'],
              ['Fingerprint', <span key="f" className="mono" style={{ fontSize: 12, wordBreak: 'break-all' }}>{m.self.fingerprint}</span>],
            ]}
          />
          {m.error && <Callout tone="critical">{m.error}</Callout>}
        </Card>
        {admin && m.running && (
          <Card title="Pair a computer" subtitle="Both computers see each other's fingerprint; compare them once.">
            {m.pairing ? (
              <div className="fx-form">
                <div className="fx-secondary">On the other computer, open Mesh &amp; phone, choose <em>Join a computer</em> and enter this server's address and this code:</div>
                <div className="fx-row" style={{ gap: 16 }}>
                  <div className="vt-pair-code mono">{m.pairing.code}</div>
                  {m.pairing.qrDataUrl && <img src={m.pairing.qrDataUrl} alt="Pairing code for a phone" width={104} height={104} className="vt-pair-qr" />}
                </div>
                <div className="fx-muted">
                  {m.self.addresses[0] ?? 'this server'} · until {new Date(m.pairing.expiresAt).toLocaleTimeString()}
                </div>
                <Button onClick={() => act('cancel', 'mesh.cancelPairing')}>Stop pairing</Button>
              </div>
            ) : (
              <div className="fx-form">
                <Button variant="primary" icon="plus" loading={busy === 'pairing'} onClick={() => act('pairing', 'mesh.startPairing')}>
                  Show a pairing code
                </Button>
                <div className="fx-label" style={{ marginTop: 8 }}>Or join another computer's code</div>
                <Grid cols={2}>
                  <Field label="Its address">
                    <Input value={host} onChange={(e) => setHost(e.target.value)} placeholder="192.168.1.30" />
                  </Field>
                  <Field label="Its code">
                    <Input className="mono" value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} placeholder="XXXX-XXXX-XXXX-XXXX-XXXX" />
                  </Field>
                </Grid>
                <Button
                  disabled={!host.trim() || !code.trim()}
                  loading={busy === 'pair'}
                  onClick={() =>
                    void run('pair', () => coreCall<MeshDevice>('mesh.pair', { host: host.trim(), code: code.trim() })).then((d) => {
                      if (!d) return;
                      setHost('');
                      setCode('');
                      void mesh.reload();
                    })
                  }
                >
                  Pair
                </Button>
              </div>
            )}
          </Card>
        )}
      </Grid>

      <Card title="Paired computers" subtitle="What each computer may do here. Help with AI and Controller are Mesh Assist.">
        {m.devices.length === 0 && <div className="fx-muted">No computers paired yet.</div>}
        {m.devices.map((d) => (
          <div key={d.id} className="vt-mesh-device">
            <div className="fx-row" style={{ gap: 10 }}>
              <Status tone={d.online ? 'good' : 'neutral'}>{d.online ? 'online' : 'offline'}</Status>
              <strong>{d.name}</strong>
              <span className="fx-muted" style={{ flex: 1 }}>
                {d.kind === 'mobile' ? 'phone' : d.platform} · FBRX {d.version}
                {d.addr ? ` · ${d.addr}` : ''}
                {d.lastSeen ? ` · seen ${timeAgo(d.lastSeen)}` : ''}
              </span>
              {admin && (
                <Button
                  size="sm"
                  variant="danger"
                  loading={busy === `r${d.id}`}
                  onClick={async () => {
                    if (await confirm({ title: `Unpair ${d.name}?`, body: 'It can no longer reach this server until it pairs again.', confirmLabel: 'Unpair', danger: true })) act(`r${d.id}`, 'mesh.removeDevice', { id: d.id });
                  }}
                >
                  Unpair
                </Button>
              )}
            </div>
            <div className="vt-chips" style={{ marginTop: 8 }}>
              {PERMS.filter((p) => d.kind === 'desktop' || (p.key !== 'assist' && p.key !== 'command')).map((p) => (
                <button key={p.key} className={`vt-chip${d.permissions[p.key] ? ' on' : ''}`} title={p.help} disabled={!admin || busy === `p${d.id}${p.key}`} onClick={() => setPerm(d, p.key, !d.permissions[p.key])}>
                  {p.label}
                </button>
              ))}
            </div>
          </div>
        ))}
      </Card>
    </>
  );
}

// -------------------------------------------------------------------------------------- AI provider

function Provider() {
  const app = useApp();
  const admin = app.can('admin');
  const settings = useCore<CoreSettings>('settings.get', 30000);
  const status = useCore<ProviderStatus[]>('ai.providers', 20000);
  const keys = useCore<Array<{ name: string; updatedAt: string }>>(admin ? 'vault.list' : null, 60000);
  const { run, busy } = useAction();
  const [models, setModels] = useState<Record<string, ModelInfo[]>>({});
  const [keyFor, setKeyFor] = useState<Record<string, string>>({});
  const ai = settings.data?.settings.ai;
  if (settings.error) return <Callout tone="critical">{settings.error}</Callout>;
  if (!ai) return <Empty title="Loading…" />;
  const save = (patch: Partial<CoreSettings['settings']['ai']>, ok = 'Saved') => void run('save', async () => settings.set(await coreCall<CoreSettings>('settings.update', { patch: { ai: patch } })), ok).then(() => status.reload());
  const setProvider = (id: string, patch: Partial<ProviderConfig>) => save({ providers: ai.providers.map((p) => (p.id === id ? { ...p, ...patch } : p)) });
  const enabled = ai.providers.filter((p) => p.enabled);
  const def = ai.providers.find((p) => p.id === ai.defaultProvider);
  return (
    <>
      <Card title="What this server's AI runs on" subtitle="A cloud provider with a key, or a model on your network (Ollama, or any OpenAI-compatible server). When it stops answering, Mesh Assist can hand the work to another computer.">
        {!admin && <Callout tone="info">Only administrators change these.</Callout>}
        <Grid cols={2}>
          <Field label="Provider">
            <Select disabled={!admin} value={ai.defaultProvider} onChange={(e) => save({ defaultProvider: e.target.value, defaultModel: '' })} options={enabled.map((p) => ({ value: p.id, label: p.name }))} />
          </Field>
          <Field label="Model" help={def?.defaultModel ? `Blank uses ${def.defaultModel}` : undefined}>
            <div className="vt-input-row">
              {models[ai.defaultProvider]?.length ? (
                <Select disabled={!admin} value={ai.defaultModel} onChange={(e) => save({ defaultModel: e.target.value })} options={[{ value: '', label: 'Provider default' }, ...models[ai.defaultProvider]!.map((m) => ({ value: m.id, label: m.name }))]} />
              ) : (
                <Input disabled={!admin} defaultValue={ai.defaultModel} key={ai.defaultProvider} onBlur={(e) => e.target.value !== ai.defaultModel && save({ defaultModel: e.target.value.trim() })} placeholder={def?.defaultModel ?? 'Provider default'} />
              )}
              {admin && (
                <Button size="sm" icon="refresh" loading={busy === 'models'} onClick={() => void run('models', () => coreCall<ModelInfo[]>('ai.models', { providerId: ai.defaultProvider })).then((list) => list && setModels((m) => ({ ...m, [ai.defaultProvider]: list })))} title="List the provider's models" aria-label="List models" />
              )}
            </div>
          </Field>
        </Grid>
      </Card>

      <Card title="Providers">
        {ai.providers.map((p) => {
          const st = status.data?.find((x) => x.id === p.id);
          const hasKey = keys.data?.some((k) => k.name === p.apiKeySecret);
          return (
            <div key={p.id} className="vt-mesh-device">
              <div className="fx-row" style={{ gap: 10 }}>
                <Status tone={!p.enabled ? 'neutral' : st?.available ? 'good' : 'warning'}>{!p.enabled ? 'off' : st?.available ? 'ready' : 'not ready'}</Status>
                <strong>{p.name}</strong>
                <span className="fx-muted" style={{ flex: 1 }}>
                  {p.cloud ? 'cloud' : 'on this server or your network'}
                  {st?.message ? ` · ${st.message}` : ''}
                </span>
                {admin && <Toggle checked={p.enabled} onChange={(v) => setProvider(p.id, { enabled: v })} label={p.enabled ? 'On' : 'Off'} />}
              </div>
              {admin && p.enabled && (p.type === 'ollama' || p.type === 'openai-compatible') && (
                <Field label="Address">
                  <Input defaultValue={p.baseUrl ?? ''} onBlur={(e) => e.target.value.trim() !== (p.baseUrl ?? '') && setProvider(p.id, { baseUrl: e.target.value.trim() || undefined })} placeholder="http://192.168.1.40:11434" />
                </Field>
              )}
              {admin && p.enabled && p.apiKeySecret && (
                <div className="fx-row" style={{ gap: 6, marginTop: 6 }}>
                  <div style={{ flex: 1 }}>
                    <Input type="password" autoComplete="off" value={keyFor[p.id] ?? ''} onChange={(e) => setKeyFor((k) => ({ ...k, [p.id]: e.target.value }))} placeholder={hasKey ? 'Key saved (enter a new one to replace it)' : 'API key'} />
                  </div>
                  <Button
                    size="sm"
                    variant="primary"
                    icon="key"
                    disabled={!keyFor[p.id]?.trim()}
                    loading={busy === `k${p.id}`}
                    onClick={() =>
                      void run(`k${p.id}`, () => coreCall('vault.set', { name: p.apiKeySecret, value: keyFor[p.id]!.trim() }), 'Key saved').then((r) => {
                        if (!r) return;
                        setKeyFor((k) => ({ ...k, [p.id]: '' }));
                        void keys.reload();
                        void status.reload();
                      })
                    }
                  >
                    Save key
                  </Button>
                </div>
              )}
            </div>
          );
        })}
        <div className="fx-help">Keys are kept encrypted in this server's FBRX vault and never shown again, here or anywhere else.</div>
      </Card>
    </>
  );
}

// ------------------------------------------------------------------------------------------ Hermes Agent

const WHO: Array<{ value: HermesPolicy['who']; title: string; description: string }> = [
  { value: 'admins', title: 'Administrators', description: 'The console’s administrators. Everyone else gets Fabrix’s own agent.' },
  { value: 'chosen', title: 'People and groups you choose', description: 'The administrators, and the people and directory groups below.' },
  { value: 'everyone', title: 'Everyone who may chat here', description: 'Every operator and administrator of this server.' },
];

function Hermes() {
  const app = useApp();
  const admin = app.can('admin');
  const h = usePoll<HermesServerView>('/v1/hermes', 30000);
  const dir = usePoll<DirectoryStatus>(admin ? '/v1/directory' : null, 60000);
  const { run, busy } = useAction();
  const v = h.data;
  if (h.error && !v) return <Callout tone="critical">{h.error}</Callout>;
  if (!v) return <Empty title="Loading…" />;
  const save = (change: Partial<Pick<HermesServerView, 'on' | 'first' | 'profile' | 'model' | 'policy'>>, ok = 'Saved') => void run('save', () => api('PUT', '/v1/hermes', change), ok).then((r) => r && void h.reload());
  const policy = (patch: Partial<HermesPolicy>) => save({ policy: { ...v.policy, ...patch } });
  const st = v.status;
  const [tone, words]: [StatusTone, string] = !st ? ['neutral', 'not known (the AI role does not answer)'] : !st.found ? ['warning', 'not installed for its account'] : st.error ? ['critical', 'does not start'] : ['good', st.version ? `found, ${st.version}` : 'found'];
  const users = (dir.data?.users ?? []).filter((u) => u.enabled && (u.console === 'admin' || u.console === 'operator'));
  const groups = (dir.data?.groups ?? []).filter((g) => !g.builtIn);
  return (
    <>
      <Card title="Hermes Agent on this server" subtitle="Hermes answers in Fabrix’s chat here, in the same chat. It runs in an account of its own, fbrx-hermes: it can look around this server, but not change it as root or read the AI role’s chats, keys and settings.">
        <div className="fx-row" style={{ gap: 10, marginBottom: 12 }}>
          <Status tone={tone}>{words}</Status>
          {st?.path && <span className="mono fx-muted">{st.path}</span>}
          <span style={{ flex: 1 }} />
          {/* The core looks now, not the answer of the last minute: Hermes may have been installed a moment ago. */}
          <Button size="sm" icon="refresh" loading={busy === 'look'} onClick={() => void run('look', () => api('GET', '/v1/hermes?fresh=1').then(() => h.reload()))}>
            Look again
          </Button>
        </div>
        {/* Not installed: the steps say it all. Installed but not starting: why. */}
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
        {!admin && <Callout tone="info">Only administrators change these.</Callout>}
        <div style={{ marginTop: 12 }}>
          <Grid cols={2}>
            <Field label="Behind this server’s chats">
              <Select
                disabled={!admin}
                value={!v.on ? 'off' : v.first ? 'first' : 'second'}
                onChange={(e) => save(e.target.value === 'off' ? { on: false } : { on: true, first: e.target.value === 'first' })}
                options={[
                  { value: 'off', label: 'Fabrix’s own agent only' },
                  { value: 'first', label: 'Hermes first, then Fabrix’s own agent' },
                  { value: 'second', label: 'Fabrix’s own agent first, then Hermes' },
                ]}
              />
            </Field>
            <Field label="Your chats" help="Offline chats always stay with Fabrix’s own agent.">
              <div style={{ paddingTop: 6 }}>{v.mine.console ? 'Hermes answers your chats in this console.' : 'Fabrix’s own agent answers your chats here.'}</div>
            </Field>
            <Field label="Hermes profile" help="Empty: its default profile.">
              <Input disabled={!admin || !v.on} defaultValue={v.profile} key={`p${v.profile}`} onBlur={(e) => e.target.value.trim() !== v.profile && save({ profile: e.target.value.trim() })} placeholder="default" />
            </Field>
            <Field label="Hermes model" help="Empty: the model it is set up with.">
              <Input disabled={!admin || !v.on} defaultValue={v.model} key={`m${v.model}`} onBlur={(e) => e.target.value.trim() !== v.model && save({ model: e.target.value.trim() })} placeholder="its own" />
            </Field>
          </Grid>
        </div>
      </Card>

      {admin && (
        <Card title="Whose chats it answers" subtitle="Everyone else’s chats, and every offline chat, get Fabrix’s own agent.">
          <ChoiceCards<HermesPolicy['who']> label="Whose chats Hermes answers" value={v.policy.who} onChange={(who) => policy({ who })} options={WHO} />
          {v.policy.who === 'chosen' && (
            <div style={{ marginTop: 16 }}>
              <Grid cols={2}>
                <Field label="People">
                  <div style={{ display: 'grid', gap: 6 }}>
                    {users.length ? (
                      users.map((u) => {
                        // Administrators always, and people in a group ticked on the right through it.
                        const via = u.console === 'admin' ? 'administrator' : u.groups.find((g) => v.policy.groups.includes(g));
                        return (
                          <Toggle
                            key={u.username}
                            checked={!!via || v.policy.people.includes(u.username)}
                            disabled={!!via}
                            onChange={(on) => policy({ people: on ? [...v.policy.people, u.username] : v.policy.people.filter((x) => x !== u.username) })}
                            label={via ? `${u.fullName || u.username} (${via})` : u.fullName || u.username}
                          />
                        );
                      })
                    ) : (
                      <span className="fx-muted">No one else signs in to this console yet.</span>
                    )}
                  </div>
                </Field>
                <Field label="Groups">
                  <div style={{ display: 'grid', gap: 6 }}>
                    {groups.length ? (
                      groups.map((g) => <Toggle key={g.name} checked={v.policy.groups.includes(g.name)} onChange={(on) => policy({ groups: on ? [...v.policy.groups, g.name] : v.policy.groups.filter((x) => x !== g.name) })} label={g.name} />)
                    ) : (
                      <span className="fx-muted">No groups in the directory yet (Accounts, Groups).</span>
                    )}
                  </div>
                </Field>
              </Grid>
            </div>
          )}
          <div style={{ display: 'grid', gap: 8, marginTop: 12 }}>
            <Toggle checked={v.policy.console} onChange={(on) => policy({ console: on })} label="Chats in this console" />
            <Toggle checked={v.policy.phones} onChange={(on) => policy({ phones: on })} label="Chats on phones and tablets (Fabrix on your network)" info="People with answers-only access there always get Fabrix’s own agent." />
            <Toggle
              checked={v.policy.computers}
              onChange={(on) => policy({ computers: on })}
              label="Chats on their computers (FBRX Endpoint, when chats run on this server)"
              info="The person signed in on a computer in this server’s directory, when it runs its chats here. With Everyone, every computer that may chat here. Hermes answers them as this server, with what its own account may do."
            />
            {v.policy.computers && v.policy.who !== 'everyone' && (
              <div className="fx-help" style={{ marginLeft: 52 }}>
                {v.computersKnown
                  ? `${v.computersKnown} computer${v.computersKnown === 1 ? '' : 's'} in the directory ${v.computersKnown === 1 ? 'is' : 'are'} known on FBRX Mesh. A computer shows up here after its next directory sync with FBRX OS 2.7.0.`
                  : 'No computer in the directory is known on FBRX Mesh yet: each shows up after its next directory sync with FBRX OS 2.7.0, with FBRX Mesh on.'}
              </div>
            )}
          </div>
        </Card>
      )}
    </>
  );
}

// ------------------------------------------------------------------------------------ models on this server

const FIT: Record<ModelFit, { tone: StatusTone; words: string }> = {
  gpu: { tone: 'good', words: 'fits the graphics card' },
  memory: { tone: 'good', words: 'fits in memory (processors)' },
  tight: { tone: 'warning', words: 'only just fits' },
  'too-big': { tone: 'critical', words: 'too big for this server' },
};
const TIER_ORDER: Record<CatalogModel['tier'], number> = { server: 0, large: 1, medium: 2, small: 3 };
/** The context window: Auto, or a fixed length (the model's own limit still applies). */
const CONTEXT_CHOICES = [{ value: '0', label: 'Auto: as much as this server has room for' }, ...[16, 32, 64, 128, 256].map((k) => ({ value: String(k * 1024), label: `${k}K tokens` }))];
const tokens = (n: number) => (n >= 1024 && n % 1024 === 0 ? `${n / 1024}K` : n.toLocaleString());
const RUNTIME_WORDS: Record<RuntimeStatus['state'], string> = { 'not-installed': 'not installed', 'no-model': 'no model chosen', stopped: 'stopped (starts at the first question)', starting: 'starting', running: 'running', failed: 'failed', disabled: 'off' };

/**
 * A model on this server, run by the FBRX core's built-in runtime (llama.cpp): this server's own AI, which the other
 * computers on the mesh borrow through Mesh Assist when theirs is too small, out of steps or not answering.
 */
function Models() {
  const app = useApp();
  const admin = app.can('admin');
  const operator = app.can('operator');
  const status = useCore<RuntimeStatus>('runtime.status', 5000);
  const hw = useCore<RuntimeHardware>('runtime.hardware', 60000);
  const catalog = useCore<CatalogModel[]>('runtime.catalog', 300000);
  const installed = useCore<InstalledModel[]>('runtime.installed', 10000);
  const downloads = useCore<DownloadProgress[]>('runtime.downloads', 2000);
  const settings = useCore<CoreSettings>('settings.get', 30000);
  const { run, busy } = useAction();
  const { confirm, dialog } = useConfirm();
  const st = status.data;
  const h = hw.data;
  if (status.error) return <Callout tone="critical">{status.error}</Callout>;
  if (!st || !h || !catalog.data || !installed.data) return <Empty title="Loading…" />;
  const dl = new Map((downloads.data ?? []).map((d) => [d.modelId, d]));
  const busyDl = (d: DownloadProgress | undefined) => !!d && (d.state === 'downloading' || d.state === 'verifying');
  const runtimeDl = dl.get('llama-runtime');
  const have = new Map(installed.data.map((m) => [m.id, m]));
  const active = installed.data.find((m) => m.active);
  const ai = settings.data?.settings.ai;
  const localId = ai?.providers.find((p) => p.type === 'local-runtime')?.id;
  const usesLocal = !!ai && ai.defaultProvider === localId;
  const refresh = () => Promise.all([status.reload(), installed.reload(), downloads.reload(), settings.reload()]);
  const act = (key: string, method: string, params?: unknown, ok?: string) => void run(key, () => coreCall(method, params), ok).then(() => refresh());
  const vram = Math.max(0, ...h.gpus.map((g) => g.vramBytes));
  const models = [...catalog.data].sort((a, b) => TIER_ORDER[a.tier] - TIER_ORDER[b.tier] || b.sizeBytes - a.sizeBytes);
  const progress = (d: DownloadProgress) => (
    <div className="fx-form" style={{ gap: 4 }}>
      <div className="fx-progress" role="progressbar" aria-valuenow={d.totalBytes ? Math.round((d.receivedBytes / d.totalBytes) * 100) : 0}>
        <div style={{ width: `${d.totalBytes ? (d.receivedBytes / d.totalBytes) * 100 : 5}%` }} />
      </div>
      <div className="fx-row" style={{ justifyContent: 'space-between', fontSize: 12 }}>
        <span className="fx-muted">{d.state === 'verifying' ? 'Checking and unpacking…' : d.totalBytes ? `${formatBytes(d.receivedBytes)} of ${formatBytes(d.totalBytes)}` : 'Starting…'}</span>
        {admin && (
          <Button size="sm" variant="ghost" onClick={() => act(`c${d.modelId}`, 'runtime.cancelDownload', { modelId: d.modelId })}>
            Cancel
          </Button>
        )}
      </div>
    </div>
  );
  return (
    <>
      {dialog}
      <Grid cols={2}>
        <Card
          title="This server's own AI"
          subtitle="A model run right here by FBRX's built-in runtime (llama.cpp). The other computers on FBRX Mesh borrow it through Mesh Assist when their own AI is too small, runs out of steps or stops answering."
          actions={
            operator &&
            st.state !== 'not-installed' &&
            (st.state === 'running' || st.state === 'starting' ? (
              <Button size="sm" icon="stop" loading={busy === 'stop'} onClick={() => act('stop', 'runtime.stop', undefined, 'Stopped')}>
                Stop
              </Button>
            ) : (
              active && (
                <Button size="sm" variant="primary" icon="play" loading={busy === 'start'} onClick={() => act('start', 'runtime.start', undefined, 'Running')}>
                  Start
                </Button>
              )
            ))
          }
        >
          <div className="fx-form">
            <KeyValue
              items={[
                ['Runtime', <Status key="r" tone={st.state === 'running' ? 'good' : st.state === 'failed' ? 'critical' : st.state === 'not-installed' || st.state === 'no-model' ? 'warning' : 'neutral'}>{RUNTIME_WORDS[st.state]}</Status>],
                ['Model', active ? active.name : 'none yet'],
                ['This server\'s AI uses', usesLocal ? 'this model' : ai ? (ai.providers.find((p) => p.id === ai.defaultProvider)?.name ?? ai.defaultProvider) : '…'],
                ...(st.contextSize ? [['Context window', `${tokens(st.contextSize)} tokens${st.contextAuto ? ' (Auto)' : ''}`] as [string, string]] : []),
              ]}
            />
            {admin && settings.data?.settings.runtime && (
              <Field label="Context window" help="How much the model keeps in mind at once: a long chat, a big log, several documents. Auto gives as much as the memory (or the graphics card, when the model runs there) has room for, up to 128K tokens and never more than the model was made for. Longer takes more memory; the runtime restarts to change it.">
                <Select
                  value={String(settings.data.settings.runtime.contextSize)}
                  disabled={busy === 'ctx' || settings.data.locked.includes('runtime.contextSize')}
                  onChange={(e) => act('ctx', 'settings.update', { patch: { runtime: { contextSize: Number(e.target.value) } } }, 'Context window changed')}
                  options={CONTEXT_CHOICES}
                />
              </Field>
            )}
            {st.message && st.state !== 'not-installed' && <Callout tone={st.state === 'failed' ? 'critical' : 'info'}>{st.message}</Callout>}
            {runtimeDl && busyDl(runtimeDl) ? (
              progress(runtimeDl)
            ) : st.state === 'not-installed' ? (
              <div className="fx-form">
                <div className="fx-secondary">The runtime is not on this server yet. It comes from the llama.cpp project's own releases (a small download), in the build for {h.variant === 'vulkan' ? 'the graphics card found here (Vulkan)' : 'processors'}.</div>
                {admin && (
                  <Button variant="primary" icon="download" loading={busy === 'rt'} onClick={() => act('rt', 'runtime.installRuntime', undefined, 'Installing the runtime')}>
                    Install the runtime
                  </Button>
                )}
              </div>
            ) : (
              admin && (
                <div className="fx-row" style={{ gap: 6 }}>
                  <Button size="sm" variant="ghost" icon="refresh" loading={busy === 'rt'} onClick={() => act('rt', 'runtime.installRuntime', undefined, 'Updating the runtime')}>
                    Update the runtime
                  </Button>
                  {active && !usesLocal && (
                    <Button size="sm" variant="primary" loading={busy === 'use'} onClick={() => act('use', 'runtime.useModel', { modelId: active.id }, `${active.name} is this server's AI`)}>
                      Make {active.name} this server's AI
                    </Button>
                  )}
                </div>
              )
            )}
            {runtimeDl?.state === 'failed' && <Callout tone="critical">The runtime could not be installed: {runtimeDl.error}</Callout>}
          </div>
        </Card>
        <Card title="What this server has for a model" subtitle="A model needs its size in memory, plus room for what it is working on.">
          <KeyValue
            items={[
              ['Memory', `${formatBytes(h.memoryBytes)} (${formatBytes(h.freeMemoryBytes)} free now)`],
              ['Processors', `${h.cpus} threads`],
              ['Graphics', h.gpus.length ? h.gpus.map((g) => `${g.name}${g.vramBytes ? ` (${formatBytes(g.vramBytes)})` : ''}`).join(', ') : 'none found'],
              ['Runtime build', h.variant === 'vulkan' ? 'graphics card (Vulkan)' : h.variant === 'metal' ? 'Apple graphics (Metal)' : 'processors only'],
            ]}
          />
          <div className="fx-help">
            {vram > 0
              ? 'Models that fit the graphics card answer fastest; bigger ones still run, partly on the processors.'
              : 'No graphics card the runtime can use: pick a model that fits in memory. Qwen3 30B-A3B is made for this, answering quickly on processors alone.'}{' '}
            Virtual machines need memory too: leave them room.
          </div>
        </Card>
      </Grid>

      <Card title="Models" subtitle="Open models tested with FBRX's tools. Downloads come straight from their publishers, resume if interrupted, and are checked before use.">
        <div className="vt-model-grid">
          {models.map((m) => {
            const d = dl.get(m.id);
            const mine = have.get(m.id);
            const fit = FIT[modelFit(m.sizeBytes, h)];
            return (
              <div key={m.id} className={`vt-model${mine?.active ? ' active' : ''}`}>
                <div className="fx-row" style={{ justifyContent: 'space-between', gap: 8 }}>
                  <strong>{m.name}</strong>
                  {m.added ? <span className="vt-tag">from Hugging Face</span> : m.tier === 'server' && <span className="vt-tag">for servers</span>}
                </div>
                <div className="fx-muted" style={{ fontSize: 12 }}>
                  {[m.parameters, formatBytes(m.sizeBytes), m.contextLength ? `${tokens(m.contextLength)} context` : '', m.license].filter(Boolean).join(' · ')}
                </div>
                <div className="fx-secondary" style={{ fontSize: 12.5 }}>
                  {m.description}
                </div>
                <Status tone={fit.tone}>{fit.words}</Status>
                {busyDl(d) ? (
                  progress(d!)
                ) : mine ? (
                  <div className="fx-row" style={{ gap: 6 }}>
                    {mine.active && usesLocal ? (
                      <Status tone="good">this server's AI</Status>
                    ) : (
                      admin && (
                        <Button size="sm" variant="primary" loading={busy === `u${m.id}`} onClick={() => act(`u${m.id}`, 'runtime.useModel', { modelId: m.id }, `${m.name} is this server's AI`)}>
                          Use it
                        </Button>
                      )
                    )}
                    {admin && !mine.active && (
                      <Button
                        size="sm"
                        variant="ghost"
                        icon="trash"
                        aria-label={`Delete ${m.name}`}
                        onClick={async () => {
                          if (await confirm({ title: `Delete ${m.name}?`, body: `Frees ${formatBytes(mine.sizeBytes)} on this server.`, danger: true, confirmLabel: 'Delete' })) act(`d${m.id}`, 'runtime.deleteModel', { modelId: m.id }, 'Deleted');
                        }}
                      />
                    )}
                  </div>
                ) : (
                  admin && (
                    <div className="fx-form" style={{ gap: 4 }}>
                      {d?.state === 'failed' && <div className="fx-error-text">{d.error}</div>}
                      <Button
                        size="sm"
                        icon="download"
                        loading={busy === `g${m.id}`}
                        onClick={async () => {
                          if (fit.tone === 'critical' && !(await confirm({ title: `${m.name} is too big for this server`, body: 'It needs more memory than this server has, so it would not start. Download it anyway (for a memory upgrade on the way)?', confirmLabel: 'Download anyway' }))) return;
                          act(`g${m.id}`, 'runtime.download', { modelId: m.id }, `Downloading ${m.name}`);
                        }}
                      >
                        Download ({formatBytes(m.sizeBytes)})
                      </Button>
                      {m.added && (
                        <Button size="sm" variant="ghost" icon="trash" loading={busy === `d${m.id}`} onClick={() => act(`d${m.id}`, 'runtime.deleteModel', { modelId: m.id }, 'Taken off the list')}>
                          Take off the list
                        </Button>
                      )}
                    </div>
                  )
                )}
              </div>
            );
          })}
        </div>
      </Card>

      <Card title="A model of your own" subtitle="Any GGUF model (llama.cpp's format) works: from Hugging Face, or a file of your own.">
        <div className="fx-form">
          {admin && <AddFromHuggingFace onAdded={() => void catalog.reload()} />}
          <div className="fx-secondary">A file of your own: copy it to the server (to /srv, say), then on the server:</div>
          <CopyText value="sudo fbrx-server ai import /srv/my-model.gguf" />
          {installed.data.filter((m) => m.source === 'imported').map((m) => (
            <div key={m.id} className="fx-row" style={{ gap: 8 }}>
              <strong style={{ flex: 1 }}>{m.name}</strong>
              <span className="fx-muted">{formatBytes(m.sizeBytes)}</span>
              {m.active && usesLocal ? (
                <Status tone="good">this server's AI</Status>
              ) : (
                admin && (
                  <Button size="sm" variant="primary" onClick={() => act(`u${m.id}`, 'runtime.useModel', { modelId: m.id }, `${m.name} is this server's AI`)}>
                    Use it
                  </Button>
                )
              )}
            </div>
          ))}
          <div className="fx-help">From the command line too: sudo fbrx-server ai (status, models, recommend, add, download, use, context, import, start, stop).</div>
        </div>
      </Card>
    </>
  );
}

/** Adds a model from Hugging Face to the list above, once its files are found there (it then downloads like the others). */
function AddFromHuggingFace({ onAdded }: { onAdded: () => void }) {
  const [source, setSource] = useState('');
  const [name, setName] = useState('');
  const { run, busy } = useAction();
  const add = () =>
    void run('add', () => coreCall<CatalogModel>('runtime.addModel', { source: source.trim(), ...(name.trim() ? { name: name.trim() } : {}) }), 'Added to the models above: download it there').then((m) => {
      if (!m) return;
      setSource('');
      setName('');
      onAdded();
    });
  return (
    <div className="fx-form">
      <Field label="From Hugging Face" help="The model's repository (owner/name, or its address), with its quantization after a colon when it is not Q4_K_M. A model in several files downloads as one, and every file is checked against the checksum Hugging Face publishes.">
        <div className="fx-row" style={{ gap: 6 }}>
          <Input style={{ flex: 2 }} value={source} placeholder="bartowski/Qwen_Qwen3-14B-GGUF:Q6_K" onChange={(e) => setSource(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && source.trim() && add()} />
          <Input style={{ flex: 1 }} value={name} placeholder="Name (optional)" maxLength={80} onChange={(e) => setName(e.target.value)} />
          <Button variant="primary" icon="plus" loading={busy === 'add'} disabled={source.trim().length < 3} onClick={add}>
            Add
          </Button>
        </div>
      </Field>
    </div>
  );
}

// -------------------------------------------------------------------------------------------- Prefer Mesh

function PreferMesh() {
  const app = useApp();
  const admin = app.can('admin');
  const settings = useCore<CoreSettings>('settings.get', 30000);
  const status = usePoll<MeshNetworkStatus>('/v1/core/network', 30000);
  const { run, busy } = useAction();
  const [subnet, setSubnet] = useState('');
  const [paths, setPaths] = useState<MeshPathTest[] | null>(null);
  const n = settings.data?.settings.mesh.network;
  const st = status.data;
  if (settings.error) return <Callout tone="critical">{settings.error}</Callout>;
  if (!n) return <Empty title="Loading…" />;
  const set = (patch: Partial<Settings['mesh']['network']>) =>
    void run('set', async () => settings.set(await coreCall<CoreSettings>('settings.update', { patch: { mesh: { network: patch } } })), 'Saved').then(() => status.reload());
  const add = (c: string) => {
    const v = c.trim();
    if (!isCidr(v) || n.subnets.includes(v)) return;
    set({ subnets: [...n.subnets, v] });
    setSubnet('');
  };
  const suggestions = (st?.local ?? []).map((a) => networkOf(a.cidr)).filter((c, i, all) => all.indexOf(c) === i && !n.subnets.includes(c));
  return (
    <>
      <Card
        title="Prefer Mesh"
        subtitle="Give the traffic between this server and the other computers (Mesh Assist included) its own lane: a network for it (an AI or server VLAN), connections that stay open, and a priority mark switches and FBRX Gate honor."
        actions={<Toggle disabled={!admin} checked={n.preferMesh} onChange={(v) => set({ preferMesh: v })} label={n.preferMesh ? 'On' : 'Off'} />}
      >
        {!admin && <Callout tone="info">Only administrators change these.</Callout>}
        {app.has('gate') && (
          <p className="fx-secondary">
            This marks the traffic of this server itself. Putting marked traffic first across your networks is the gate’s half: <a href="#/gate-traffic">Gate → Traffic &amp; Prefer Mesh</a>.
          </p>
        )}
        <Grid cols={2}>
          <fieldset className="vt-fieldset" disabled={!admin}>
            <Field label="Mesh networks, in order" help="This server reaches the others through these first; its usual network stays the fallback.">
              <div className="vt-chips">
                {n.subnets.map((c) => (
                  <button key={c} className="vt-chip on mono" title="Remove" onClick={() => set({ subnets: n.subnets.filter((x) => x !== c) })}>
                    {c} ×
                  </button>
                ))}
                {!n.subnets.length && <span className="fx-muted">None yet</span>}
              </div>
            </Field>
            <div className="vt-input-row">
              <Input className="mono" value={subnet} onChange={(e) => setSubnet(e.target.value)} placeholder="10.20.0.0/24" onKeyDown={(e) => e.key === 'Enter' && add(subnet)} />
              <Button size="sm" disabled={!isCidr(subnet.trim())} onClick={() => add(subnet)}>
                Add
              </Button>
            </div>
            {suggestions.length > 0 && (
              <div className="vt-chips">
                <span className="fx-muted" style={{ fontSize: 12 }}>This server is on:</span>
                {suggestions.map((c) => (
                  <button key={c} className="vt-chip mono" onClick={() => add(c)}>
                    + {c}
                  </button>
                ))}
              </div>
            )}
          </fieldset>
          <fieldset className="vt-fieldset" disabled={!admin}>
            <Field label="Priority mark (DSCP)" help="AF41 sits below voice calls, so mesh traffic goes first without drowning out phones.">
              <Select value={n.trafficClass} onChange={(e) => set({ trafficClass: e.target.value as MeshTrafficClass })} options={MESH_TRAFFIC_CLASSES.map((c) => ({ value: c, label: MESH_TRAFFIC_CLASS_WORDS[c] }))} />
            </Field>
            <Toggle disabled={!admin} checked={n.jumbo} onChange={(v) => set({ jumbo: v })} label="The mesh networks use jumbo frames (MTU 9000): check them" />
            <div className="fx-help">Mesh connections are TCP and stay open between requests, with no delay before small packets go out.</div>
          </fieldset>
        </Grid>
      </Card>

      {st && (
        <Card title="This server">
          {st.warnings.map((w) => (
            <Callout key={w} tone="warning">
              {w}
            </Callout>
          ))}
          {st.local.map((a) => (
            <div key={`${a.iface}${a.address}`} className="fx-list-item">
              <Status tone={a.preferred ? 'good' : 'neutral'}>{a.preferred ? 'mesh network' : 'other network'}</Status>
              <strong className="mono">{a.address}</strong>
              <span className="fx-muted" style={{ flex: 1 }}>
                {a.iface} · {a.cidr}
                {a.mtu ? ` · MTU ${a.mtu}` : ''}
              </span>
            </div>
          ))}
          <div className="fx-list-item">
            <Status tone={st.qos.applied ? 'good' : st.qos.applied === false ? 'warning' : 'neutral'}>{st.qos.applied ? 'marked' : st.qos.applied === false ? 'not marked' : 'unknown'}</Status>
            <span style={{ flex: 1 }}>
              Mesh traffic (TCP port {st.port}) marked {st.trafficClass.toUpperCase()} (DSCP {st.dscp}). <span className="fx-muted">{st.qos.detail}</span>
            </span>
            {admin && (
              <>
                <Button size="sm" variant="primary" loading={busy === 'mark'} onClick={() => void run('mark', () => api('POST', '/v1/core/network/mark', {}), 'Mesh traffic is marked').then(() => status.reload())}>
                  {st.qos.applied ? 'Mark again' : 'Mark mesh traffic'}
                </Button>
                {st.qos.applied && (
                  <Button size="sm" loading={busy === 'unmark'} onClick={() => void run('unmark', () => api('POST', '/v1/core/network/mark', { remove: true }), 'Marking removed').then(() => status.reload())}>
                    Stop marking
                  </Button>
                )}
              </>
            )}
          </div>
        </Card>
      )}

      <Card
        title="The way to each computer"
        actions={
          app.can('operator') && (
            <Button size="sm" icon="activity" loading={busy === 'test'} onClick={() => void run('test', () => coreCall<MeshPathTest[]>('mesh.network.test', {})).then((r) => r && setPaths(r))}>
              Test
            </Button>
          )
        }
      >
        {!paths && <div className="fx-muted">Which address each paired computer is reached on, the round trip of a mesh request, and (jumbo frames on) whether 9000-byte packets get through.</div>}
        {paths && paths.length === 0 && <div className="fx-muted">No paired computers to test.</div>}
        {paths?.map((p) => (
          <div key={p.peerId} className="fx-list-item">
            <Status tone={p.error ? 'critical' : p.preferred ? 'good' : 'warning'}>{p.error ? 'unreachable' : p.preferred ? 'mesh network' : 'usual network'}</Status>
            <strong>{p.peerName}</strong>
            <span className="fx-muted" style={{ flex: 1 }}>
              {p.address ?? '—'}
              {p.rttMs !== null ? ` · ${p.rttMs} ms round trip` : ''}
              {p.jumbo.tested ? ` · ${p.jumbo.detail}` : ''}
              {p.error ? ` · ${p.error}` : ''}
            </span>
          </div>
        ))}
      </Card>
    </>
  );
}
