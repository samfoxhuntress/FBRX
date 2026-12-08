import { useEffect, useState, type ReactNode } from 'react';
import { CLI_AGENTS, CLI_AGENT_NAMES, chatAgentKey, cliAgentDisclaimer, formatTokens, isCliAgent, type AgentConnection, type AssistOffer, type ChatAgentCheck, type CliAgent, type CliAgentStatus, type DownloadProgress, type HermesAgentStatus, type OutsideAgent, type ProviderConfig, type ProviderStatus, type Settings } from '@fbrx/shared';
import { Button, Callout, Card, Empty, Field, Input, KeyValue, Meter, Modal, Page, Select, Status, Toggle, formatBytes, formatDay, useAction, useConfirm, type StatusTone } from '@fbrx/ui';
import { call, onEvent, pickFile } from '../client';
import { isLocked, useCore } from '../hooks';
import { navigate, routeArg } from '../app';
import { ModelPicker, useModels } from '../widgets';
import { PromoCode, useAccount, useCloudAi } from '../account';

/**
 * AI models (FBRX Endpoint): who answers the chats, in order; the AI providers there are to use, Hermes Agent, the
 * command-line apps (Claude Code, Codex, Gemini CLI) and the FBRX Servers among them; and the models on this computer.
 * Rows of small cards since 2.8.0 (Sam), as on FBRX Server's Agents tab, in place of the tables and the separate cards
 * for fallbacks, Ollama, other computers and FBRX Cloud AI.
 */

type Ai = Settings['ai'];

const save = (ai: Partial<Ai>) => call('settings.update', { patch: { ai } as never });

/** Ready, off, blocked or what is wrong, in a word or two; what the provider said goes on a line of its own. */
function providerState(p: ProviderStatus | undefined): [StatusTone, string] {
  if (!p) return ['warning', 'not set up'];
  if (!p.enabled) return ['neutral', 'off'];
  if (p.blockedByPolicy) return ['serious', 'blocked by your policy'];
  if (p.available) return ['good', 'ready'];
  const m = p.message ?? '';
  return ['warning', /api key/i.test(m) ? 'needs its key' : /not reachable|fetch failed|ECONNREFUSED/i.test(m) ? 'not reachable' : /not found|not installed/i.test(m) ? 'not installed' : 'not ready'];
}

/** What a provider said about why it cannot answer, when that is more than its state says. */
const providerNote = (p: ProviderStatus | undefined) => (p && p.enabled && !p.available && p.message ? p.message : undefined);

function hermesState(h: HermesAgentStatus | null | undefined): [StatusTone, string] {
  if (!h) return ['neutral', 'looking…'];
  if (!h.allowed) return ['neutral', 'comes with Ultra'];
  if (!h.found) return ['warning', 'not on this computer'];
  return h.error ? ['critical', 'does not start'] : ['good', h.version ?? 'found'];
}

/** A command-line app on this computer, in a word or two: not there, not signed in, or its version. */
function appState(s: CliAgentStatus | undefined): [StatusTone, string] {
  if (!s) return ['neutral', 'looking…'];
  if (!s.allowed) return ['neutral', 'comes with Ultra'];
  if (!s.found) return ['neutral', 'not installed'];
  if (s.signedIn === false) return ['warning', 'not signed in'];
  return s.error && s.signedIn === null ? ['warning', 'needs a look'] : ['good', s.version ?? 'ready'];
}

/** An agent behind the chat, by name: FBRX's own, Hermes Agent, or a command-line app. */
const agentLabel = (kind: AgentConnection['kind'], own: string) => (kind === 'fbrx' ? `${own}’s own agent` : kind === 'hermes' ? 'Hermes Agent' : CLI_AGENT_NAMES[kind]);

/** How an agent from outside did on its first go, in a few words; null before it had one. */
const checkWords = (c: ChatAgentCheck | undefined) => (!c ? null : c.ok ? `Checked ${formatDay(c.at)}: answered in ${c.seconds} s${c.knows ? ', and knows it works in FBRX' : ''}` : c.message);

/** Where a provider is and what it is, in a few words. */
function providerWhere(p: ProviderStatus): string {
  switch (p.type) {
    case 'local-runtime':
      return 'On this computer · the built-in runtime (llama.cpp)';
    case 'ollama':
      return 'On this computer or your network · Ollama';
    case 'anthropic':
      return 'Cloud · Claude, with your API key';
    case 'openai':
      return 'Cloud · OpenAI, with your API key';
    case 'mesh':
      return 'Another FBRX computer, over FBRX Mesh: your chat, tools and memory stay here';
    case 'fbrx-cloud':
      return 'Cloud · FBRX’s models, with your FBRX account';
    default:
      return `${p.cloud ? 'Cloud' : 'On your network'} · OpenAI-compatible`;
  }
}

export function RuntimePage() {
  const settings = useCore('settings.get', undefined, ['settings.changed']);
  const providers = useCore('ai.providers', undefined, ['settings.changed', 'runtime.changed', 'policy.changed', 'vault.changed']);
  const [edit, setEdit] = useState<ProviderConfig | null>(null);
  // From AI coordination: "Add as a model" for an app's cloud API (#/runtime/add:<name>|<baseUrl>|<model>).
  useEffect(() => {
    const arg = routeArg();
    if (!arg?.startsWith('add:') || !settings.data) return;
    const [name, baseUrl, model] = decodeURIComponent(arg.slice(4)).split('|');
    const id = `custom-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
    const existing = settings.data.settings.ai.providers.find((x) => x.id === id);
    setEdit(existing ?? { id, type: 'openai-compatible', name, enabled: true, baseUrl, defaultModel: model, cloud: true, apiKeySecret: `${id}-api-key` });
    navigate('runtime');
  }, [settings.data]);
  const s = settings.data?.settings;
  const locked = settings.data?.locked ?? [];
  return (
    <Page title="AI models" description="Who answers your chats, and the AI they use: Hermes Agent, an FBRX Server, the models on this computer, Ollama, or cloud models such as Claude. Your governance policy decides which are allowed.">
      {s && <WhoAnswers ai={s.ai} locked={locked} providers={providers.data ?? []} />}
      {s && <Providers ai={s.ai} locked={locked} providers={providers.data ?? []} onEdit={setEdit} />}
      {s && <ModelsHere ai={s.ai} locked={locked} />}
      {edit && s && <ProviderEditor provider={edit} all={s.ai.providers} onClose={() => setEdit(null)} />}
    </Page>
  );
}

// ------------------------------------------------------------------------------------- who answers

/**
 * Who answers the chats, in order (Primary, then the next when it cannot): Fabrix's own agent on its model, with the
 * models that carry on when that one fails, and Hermes Agent. Where new chats run comes first once a server is paired.
 */
function WhoAnswers({ ai, locked, providers }: { ai: Ai; locked: string[]; providers: ProviderStatus[] }) {
  const hermes = useCore('ai.hermes.status', undefined, [], 60_000).data;
  const servers = useCore('ai.servers', undefined, ['mesh.changed'], 30_000).data ?? [];
  const { run, busy } = useAction();
  const apps = useCore('ai.cliAgents.status', undefined, ['settings.changed'], 60_000).data ?? [];
  const checks = useCore('learning.chatAgents', undefined, ['learning.changed']).data ?? {};
  const [editing, setEditing] = useState<AgentConnection['kind'] | null>(null);
  const agents = ai.agents;
  const practise = (c: OutsideAgent) => run(`test:${c.kind}`, () => call('learning.practise', { key: chatAgentKey(c) }));
  const L = isLocked(locked, 'ai.agents');
  const setAgents = (next: AgentConnection[], done?: string) =>
    run(
      'agents',
      async () => {
        await save({ agents: next });
        return true;
      },
      done,
    );
  const move = (i: number, by: -1 | 1) => {
    const next = [...agents];
    [next[i], next[i + by]] = [next[i + by]!, next[i]!];
    void setAgents(next);
  };
  const has = (k: AgentConnection['kind']) => agents.some((a) => a.kind === k);
  const name = (id: string) => providers.find((p) => p.id === id)?.name ?? id;
  const own = providers.find((p) => p.id === ai.defaultProvider);
  const ownModel = ai.defaultModel || own?.defaultModel || '';
  const hermesConn = agents.find((a): a is Extract<AgentConnection, { kind: 'hermes' }> => a.kind === 'hermes');
  const appConn = agents.find((a): a is Extract<OutsideAgent, { kind: CliAgent }> => isCliAgent(a.kind) && a.kind === editing);
  const addable = CLI_AGENTS.map((k) => apps.find((x) => x.app === k)).filter((x): x is CliAgentStatus => !!x && x.found && x.allowed && !has(x.app));
  return (
    <Card title="Who answers your chats" subtitle={`You chat with ${ai.agentName} whichever answers. The first answers; when it cannot (not there, or it fails), the next carries on with the same message.`}>
      <div className="fx-form">
        {(servers.length > 0 || ai.server) && <ChatsRunOn ai={ai} servers={servers} locked={isLocked(locked, 'ai.server')} />}
        <div className="fx-rowcards">
          {agents.map((a, i) => {
            const app = isCliAgent(a.kind) ? apps.find((x) => x.app === a.kind) : undefined;
            const [tone, words] = a.kind === 'hermes' ? hermesState(hermes) : a.kind === 'fbrx' ? providerState(own) : appState(app);
            const sub =
              a.kind === 'hermes'
                ? `On this computer, under its own settings${a.profile ? ` · profile ${a.profile}` : ''}${a.model ? ` · ${a.model}` : ''}`
                : a.kind === 'fbrx'
                  ? `On ${name(ai.defaultProvider)}${ownModel ? ` · ${ownModel}` : ''}${ai.fallbacks.length ? ` · if it fails: ${ai.fallbacks.map((f) => `${name(f.providerId)}${f.model ? ` (${f.model})` : ''}`).join(', then ')}` : ''}`
                  : `On this computer, signed in with ${app?.account ?? 'your own account'} · ${a.model || 'its own model'} · not an FBRX product`;
            const check = a.kind === 'fbrx' ? undefined : checks[chatAgentKey(a)];
            const note = a.kind === 'fbrx' ? providerNote(own) : app?.signedIn === false ? (app.error ?? undefined) : (checkWords(check) ?? undefined);
            return (
              <div key={a.kind} className="fx-rowcard">
                <div className="fx-rowcard-order" title={['Primary', 'Secondary', 'Tertiary'][i]}>
                  {i + 1}
                </div>
                <div className="fx-rowcard-body">
                  <div className="fx-row" style={{ gap: 8 }}>
                    <b>{agentLabel(a.kind, ai.agentName)}</b>
                    <Status tone={tone}>{words}</Status>
                    {check && !check.ok && <Status tone="warning">needs a look</Status>}
                  </div>
                  <div className="fx-rowcard-sub">{sub}</div>
                  {note && <div className="fx-rowcard-note">{note}</div>}
                </div>
                <div className="fx-rowcard-actions">
                  {agents.length > 1 && (
                    <>
                      <Button size="sm" variant="ghost" icon="chevronUp" aria-label={`Move ${agentLabel(a.kind, ai.agentName)} up`} title="Up" disabled={L || i === 0 || !!busy} onClick={() => move(i, -1)} />
                      <Button size="sm" variant="ghost" icon="chevronDown" aria-label={`Move ${agentLabel(a.kind, ai.agentName)} down`} title="Down" disabled={L || i === agents.length - 1 || !!busy} onClick={() => move(i, 1)} />
                    </>
                  )}
                  {a.kind !== 'fbrx' && (
                    <Button size="sm" variant="ghost" icon="refresh" loading={busy === `test:${a.kind}`} title="Have it take its first go again: found, signed in, and answering" onClick={() => void practise(a)}>
                      Test
                    </Button>
                  )}
                  <Button size="sm" onClick={() => setEditing(a.kind)}>
                    Change
                  </Button>
                  {agents.length > 1 ? (
                    <Button size="sm" variant="ghost" icon="trash" aria-label={`Remove ${agentLabel(a.kind, ai.agentName)}`} title="Remove" disabled={L || !!busy} onClick={() => void setAgents(agents.filter((_, j) => j !== i))} />
                  ) : (
                    <span className="fx-rowcard-gap" aria-hidden />
                  )}
                </div>
              </div>
            );
          })}
        </div>
        {!L && agents.length < 3 && (!has('fbrx') || (!has('hermes') && hermes?.allowed) || addable.length > 0) && (
          <div className="fx-actions">
            {!has('hermes') && hermes?.allowed && (
              <Button size="sm" icon="plus" loading={busy === 'agents'} onClick={() => void setAgents([...agents, { kind: 'hermes' }], 'Hermes Agent added')}>
                Add Hermes Agent
              </Button>
            )}
            {addable.map((x) => (
              <Button key={x.app} size="sm" icon="plus" loading={busy === 'agents'} onClick={() => void setAgents([...agents, { kind: x.app }], `${x.name} added`)}>
                Add {x.name}
              </Button>
            ))}
            {!has('fbrx') && (
              <Button size="sm" icon="plus" loading={busy === 'agents'} onClick={() => void setAgents([...agents, { kind: 'fbrx' }])}>
                Add {ai.agentName}’s own agent
              </Button>
            )}
          </div>
        )}
        {hermes && !hermes.allowed && !has('hermes') && <p className="fx-muted" style={{ margin: 0, fontSize: 12.5 }}>Hermes Agent behind the chat comes with Ultra.</p>}
        {agents.some((a) => a.kind !== 'fbrx') && ai.newChatsOffline && (
          <Callout
            tone="info"
            title="New chats start offline"
            actions={
              !isLocked(locked, 'ai.newChatsOffline') && (
                <Button size="sm" onClick={() => void save({ newChatsOffline: false })}>
                  Start new chats online
                </Button>
              )
            }
          >
            An offline chat stays with {ai.agentName}’s own agent: {agentLabel(agents.find((a) => a.kind !== 'fbrx')!.kind, ai.agentName)} may use the internet, and an offline chat never does.
          </Callout>
        )}
      </div>
      {editing === 'hermes' && hermesConn && <HermesEditor conn={hermesConn} status={hermes ?? null} agentName={ai.agentName} locked={L} onSave={(c) => setAgents(agents.map((a) => (a.kind === 'hermes' ? c : a)), 'Saved')} onClose={() => setEditing(null)} />}
      {editing === 'fbrx' && <FabrixEditor ai={ai} locked={locked} providers={providers} onClose={() => setEditing(null)} />}
      {appConn && <AppEditor conn={appConn} status={apps.find((x) => x.app === appConn.kind)} check={checks[chatAgentKey(appConn)]} locked={L} onTest={() => void practise(appConn)} onSave={(c) => setAgents(agents.map((a) => (a.kind === c.kind ? c : a)), 'Saved')} onClose={() => setEditing(null)} />}
    </Card>
  );
}

/** Where new chats run: this computer, or an FBRX Server paired over FBRX Mesh (its agents, tools and memory). */
function ChatsRunOn({ ai, servers, locked }: { ai: Ai; servers: Array<{ id: string; name: string; online: boolean }>; locked: boolean }) {
  const known = !ai.server || servers.some((x) => x.id === ai.server);
  return (
    <>
      <Field label="New chats run" help="Each new chat can be set on its own too, under its message box. Files stay on this computer, so a chat with files runs here.">
        <Select
          value={known ? (ai.server ?? '') : ''}
          disabled={locked}
          onChange={(e) => void save({ server: e.target.value || null })}
          options={[{ value: '', label: 'On this computer: the agents below answer' }, ...servers.map((x) => ({ value: x.id, label: `On ${x.name}${x.online ? '' : ' (offline now)'}: its agents answer` }))]}
        />
      </Field>
      {!known && <Callout tone="warning" title="That FBRX Server is not paired any more">New chats run on this computer until you pick another.</Callout>}
      {ai.server && known && <ServerAnswers server={ai.server} agentName={ai.agentName} />}
    </>
  );
}

/** Who answers on an FBRX Server from before 2.8.0: Hermes Agent there, and the server's own agent. */
const serverWords = (answers: Array<'hermes' | 'fbrx'>, own: string) => {
  const [first, next] = answers.map((a) => (a === 'hermes' ? 'Hermes Agent' : own));
  return next ? `There, ${first} answers them, and ${next} when it cannot.` : `There, ${first} answers them.`;
};

/** Who answers on that FBRX Server, as the server says for the person here. */
function ServerAnswers({ server, agentName }: { server: string; agentName: string }) {
  const servers = useCore('ai.servers', undefined, ['mesh.changed'], 30_000).data ?? [];
  const who = useCore('ai.servers.agents', { id: server }, ['mesh.changed'], 60_000);
  const name = servers.find((x) => x.id === server)?.name;
  if (!name) return null;
  const a = who.data;
  return (
    <Callout tone="info" title={`New chats run on ${name}`}>
      {who.error ? `${name} does not answer right now (${who.error}).` : !a ? `Asking ${name} who answers there…` : a.agent ? `There, ${a.agent.name} answers them.` : a.answers ? serverWords(a.answers, `${name}'s own agent`) : `${name} decides who answers them.`}
      {a?.unavailable && ` It cannot take a chat now: ${a.unavailable}`} The agents below answer the chats that stay on this computer. Either way you chat with {agentName} here.
    </Callout>
  );
}

function HermesEditor({ conn, status, agentName, locked, onSave, onClose }: { conn: Extract<AgentConnection, { kind: 'hermes' }>; status: HermesAgentStatus | null; agentName: string; locked: boolean; onSave: (c: AgentConnection) => Promise<boolean | undefined>; onClose: () => void }) {
  const [profile, setProfile] = useState(conn.profile ?? '');
  const [model, setModel] = useState(conn.model ?? '');
  const [tone, words] = hermesState(status);
  return (
    <Modal
      title="Hermes Agent"
      description="It answers your chats on this computer, under its own settings."
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" disabled={locked} onClick={() => void onSave({ kind: 'hermes', ...(profile.trim() ? { profile: profile.trim() } : {}), ...(model.trim() ? { model: model.trim() } : {}) }).then((ok) => ok && onClose())}>
            Save
          </Button>
        </>
      }
    >
      <div className="fx-form">
        <div className="fx-row" style={{ gap: 8 }}>
          <Status tone={tone}>{words}</Status>
          {status?.path && <span className="mono fx-muted" style={{ fontSize: 12 }}>{status.path}</span>}
        </div>
        {status && status.allowed && !status.found && <Callout tone="warning">{status.error} Install it, or the next one in the list answers in its place.</Callout>}
        {status?.found && status.error && <Callout tone="critical">{status.error}</Callout>}
        <Field label="Hermes profile" help="Empty: its default profile (hermes profile list shows the others).">
          <Input value={profile} disabled={locked} placeholder="default" maxLength={64} onChange={(e) => setProfile(e.target.value)} />
        </Field>
        <Field label="Hermes model" help="Empty: the model Hermes Agent is set up with.">
          <Input value={model} disabled={locked} placeholder="Its own" maxLength={200} onChange={(e) => setModel(e.target.value)} />
        </Field>
        <p className="fx-muted" style={{ margin: 0, fontSize: 12.5 }}>
          Hermes Agent works under its own settings: its model, its tools and when it asks before running a command (in ~/.hermes). What it does with FBRX OS's tools goes through {agentName}'s checks and approvals, as always. It answers your chats here;
          automations, other computers and anything narrowed to answers only stay with {agentName}'s own agent.
        </p>
      </div>
    </Modal>
  );
}

/** A command-line app behind the chat: its state, the model it is given, and that it is not FBRX's (Sam). */
function AppEditor({ conn, status, check, locked, onTest, onSave, onClose }: { conn: Extract<OutsideAgent, { kind: CliAgent }>; status: CliAgentStatus | undefined; check: ChatAgentCheck | undefined; locked: boolean; onTest: () => void; onSave: (c: AgentConnection) => Promise<boolean | undefined>; onClose: () => void }) {
  const [model, setModel] = useState(conn.model ?? '');
  const [tone, words] = appState(status);
  const name = CLI_AGENT_NAMES[conn.kind];
  const okModel = /^[A-Za-z0-9._:/-]{0,200}$/.test(model.trim());
  return (
    <Modal
      title={name}
      description="It answers your chats on this computer, signed in with your own account."
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" style={{ marginRight: 'auto' }} icon="refresh" onClick={onTest}>
            Test again
          </Button>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" disabled={locked || !okModel} onClick={() => void onSave({ kind: conn.kind, ...(model.trim() ? { model: model.trim() } : {}) }).then((ok) => ok && onClose())}>
            Save
          </Button>
        </>
      }
    >
      <div className="fx-form">
        <div className="fx-row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <Status tone={tone}>{words}</Status>
          {status?.account && <span className="fx-muted">Signed in with {status.account}</span>}
          {status?.path && <span className="mono fx-muted" style={{ fontSize: 12 }}>{status.path}</span>}
        </div>
        {status?.error && <Callout tone="warning">{status.error}</Callout>}
        {check && <div className="fx-help">{checkWords(check)}</div>}
        <Field label="Model" help={okModel ? 'Empty: the model it is set up with.' : 'A model name is letters, digits and . _ : / -'}>
          <Input value={model} disabled={locked} placeholder="Its own" maxLength={200} onChange={(e) => setModel(e.target.value)} />
        </Field>
        <Callout tone="info">{cliAgentDisclaimer(conn.kind)}</Callout>
      </div>
    </Modal>
  );
}

/**
 * Fabrix's own agent: the model it uses, and the next ones that carry on with the same conversation when that one
 * fails (out of credits, overloaded, down). Each choice practises taking over once it is saved.
 */
function FabrixEditor({ ai, locked, providers, onClose }: { ai: Ai; locked: string[]; providers: ProviderStatus[]; onClose: () => void }) {
  const { run, busy } = useAction();
  const backups = useCore('learning.backups', undefined, ['learning.changed', 'settings.changed']);
  const learning = useCore('learning.status', undefined, ['learning.changed']).data;
  const empty = { providerId: '', model: '' };
  const [main, setMain] = useState({ providerId: ai.defaultProvider, model: ai.defaultModel });
  const [rows, setRows] = useState(() => [ai.fallbacks[0] ?? empty, ai.fallbacks[1] ?? empty]);
  const lockedMain = isLocked(locked, 'ai.defaultProvider');
  const lockedBackups = isLocked(locked, 'ai.fallbacks');
  const usable = providers.filter((p) => p.enabled || p.id === main.providerId);
  const options = usable.map((p) => ({ value: p.id, label: `${p.name}${p.cloud ? ' (cloud)' : ''}` }));
  const set = (i: number, v: Partial<(typeof rows)[number]>) => setRows(rows.map((r, j) => (j === i ? { ...r, ...v } : r)));
  const saveIt = () =>
    run(
      'save',
      async () => {
        await save({ ...(lockedMain ? {} : { defaultProvider: main.providerId, defaultModel: main.model }), ...(lockedBackups ? {} : { fallbacks: rows.filter((r) => r.providerId) }) });
        onClose();
      },
      'Saved',
    );
  return (
    <Modal
      wide
      title={`${ai.agentName}’s own agent`}
      description="The model it thinks with, and the ones that carry on with the same conversation when that one stops working."
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" loading={busy === 'save'} disabled={(lockedMain && lockedBackups) || !main.providerId} onClick={() => void saveIt()}>
            Save
          </Button>
        </>
      }
    >
      <div className="fx-form">
        <div className="fx-row">
          <Field label="AI provider">
            <Select value={main.providerId} disabled={lockedMain} options={options} onChange={(e) => setMain({ providerId: e.target.value, model: '' })} />
          </Field>
          <Field label="Model">
            <ModelPicker providerId={main.providerId} value={main.model} onChange={(m) => setMain({ ...main, model: m })} defaultLabel="Its own model" ariaLabel="Model" />
          </Field>
        </div>
        <p className="fx-muted" style={{ margin: 0, fontSize: 12.5 }}>
          If the model fails (out of credits, overloaded, down, or the connection drops in the middle of an answer), the next one here carries on with the same conversation: your request, every reply and every result so far. An
          offline chat skips cloud models.
        </p>
        {['If it fails', 'Then'].map((label, i) => {
          // How the saved choice did when it practised taking over (once it is saved, it practises by itself).
          const saved = ai.fallbacks[i] && ai.fallbacks[i]!.providerId === rows[i]!.providerId && ai.fallbacks[i]!.model === rows[i]!.model ? backups.data?.[i] : undefined;
          const check = saved?.check ?? null;
          const practising = learning?.state === 'learning' && learning.reason === 'backup' && learning.agent?.key === saved?.key;
          return (
            <div key={label}>
              <div className="fx-row">
                <Field label={label}>
                  <Select value={rows[i]!.providerId} disabled={lockedBackups || (i > 0 && !rows[0]!.providerId)} options={[{ value: '', label: 'Nothing else' }, ...options]} onChange={(e) => set(i, { providerId: e.target.value, model: '' })} />
                </Field>
                {rows[i]!.providerId ? (
                  <Field label="Model">
                    <ModelPicker providerId={rows[i]!.providerId} value={rows[i]!.model} onChange={(m) => set(i, { model: m })} defaultLabel="Its own model" ariaLabel={`${label}: model`} />
                  </Field>
                ) : null}
              </div>
              {saved && (
                <div className="fx-row" style={{ gap: 8, alignItems: 'center', marginTop: 6, fontSize: 13 }}>
                  {!saved.key ? (
                    <Status tone="warning">Cannot be used now (switched off, blocked or not set up)</Status>
                  ) : practising ? (
                    <Status tone="busy">Practising a handover…</Status>
                  ) : check?.ok ? (
                    <>
                      <Status tone="good">Ready to take over</Status>
                      <span className="fx-muted">
                        Practised {formatDay(check.at)}: took over a task in {check.seconds} s and kept what was done
                      </span>
                    </>
                  ) : check ? (
                    <>
                      <Status tone="warning">Needs a look</Status>
                      <span className="fx-muted">{check.message}</span>
                    </>
                  ) : (
                    <span className="fx-muted">Not practised yet</span>
                  )}
                  <span className="fx-spacer" />
                  {saved.key && !practising && (
                    <Button size="sm" icon="refresh" onClick={() => void run(`practise-${i}`, () => call('learning.practise', { key: saved.key! }))}>
                      {check ? 'Test again' : 'Practise now'}
                    </Button>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------------------------------- providers

/**
 * Every AI there is to use, each a row: Hermes Agent and the FBRX Servers (they answer the chat themselves), the
 * models on this computer and the network, cloud models with a key, FBRX Cloud AI, and other FBRX computers' AI.
 */
function Providers({ ai, locked, providers, onEdit }: { ai: Ai; locked: string[]; providers: ProviderStatus[]; onEdit: (p: ProviderConfig) => void }) {
  const hermes = useCore('ai.hermes.status', undefined, [], 60_000).data;
  const servers = useCore('ai.servers', undefined, ['mesh.changed'], 30_000).data ?? [];
  const helpers = useCore('mesh.assist.helpers', undefined, ['mesh.changed']).data ?? [];
  const account = useAccount();
  const license = useCore('license.status', undefined, ['license.changed']).data;
  const { usage, reload } = useCloudAi(!!account?.signedIn);
  const { run, busy } = useAction();
  const [details, setDetails] = useState<'ollama' | 'cloud' | null>(null);
  const lockedList = isLocked(locked, 'ai.providers');
  const lockedDefault = isLocked(locked, 'ai.defaultProvider');
  const lockedAgents = isLocked(locked, 'ai.agents');
  const use = (id: string, label: string, list?: ProviderConfig[]) => run(`use:${id}`, () => save({ ...(list ? { providers: list } : {}), defaultProvider: id, defaultModel: '' }), `${ai.agentName}’s own agent uses ${label} now`);
  const turn = (id: string, on: boolean) => run(`on:${id}`, () => save({ providers: ai.providers.map((x) => (x.id === id ? { ...x, enabled: on } : x)) }));
  const roles = (id: string) => [ai.defaultProvider === id ? `${ai.agentName}’s model` : null, ...ai.fallbacks.map((f, i) => (f.providerId === id ? (i === 0 ? 'if it fails' : 'then') : null))].filter((x): x is string => !!x);
  const hermesAt = ai.agents.findIndex((a) => a.kind === 'hermes');
  const apps = useCore('ai.cliAgents.status', undefined, ['settings.changed'], 60_000).data ?? [];
  const answers = (at: number) => (at < 0 ? [] : [at === 0 ? 'answers first' : at === 1 ? 'answers second' : 'answers third']);
  const lenders = helpers.filter((h) => h.ai.ready && h.ai.local && h.accepts !== 'off' && !ai.providers.some((p) => p.type === 'mesh' && p.peer === h.deviceId));
  const cloudOffered = !!usage && license?.ceilingReason !== 'learner';
  const cloudMissing = cloudOffered && !ai.providers.some((p) => p.type === 'fbrx-cloud');
  const lend = (h: AssistOffer) => {
    const id = `mesh-${h.deviceId.toLowerCase().replace(/[^a-z0-9]/g, '').slice(-12)}`;
    return use(id, `${h.name}'s AI`, [...ai.providers, { id, type: 'mesh', name: `${h.name}'s AI`, enabled: true, cloud: false, peer: h.deviceId }]);
  };
  const [ht, hw] = hermesState(hermes);
  return (
    <Card
      title="AI providers"
      subtitle="Everything your chats can use. Keys stay encrypted in your vault, and your governance policy decides which may be used."
      actions={
        <Button size="sm" icon="plus" disabled={lockedList} onClick={() => onEdit({ id: `custom-${Date.now().toString(36)}`, type: 'openai-compatible', name: 'Custom (OpenAI-compatible)', enabled: true, baseUrl: 'http://127.0.0.1:1234/v1', cloud: false })}>
          Add a provider
        </Button>
      }
    >
      <div className="fx-rowcards">
        <Row
          name="Hermes Agent"
          where="On this computer · an agent of its own, with its own model and tools"
          state={[ht, hw]}
          badges={answers(hermesAt)}
          dim={!hermes?.allowed || !hermes.found}
        >
          {hermesAt < 0 && hermes?.allowed && hermes.found && (
            <Button size="sm" disabled={lockedAgents || ai.agents.length >= 3} loading={busy === 'hermes'} onClick={() => void run('hermes', () => save({ agents: [...ai.agents, { kind: 'hermes' }] }), 'Hermes Agent answers your chats too')}>
              Add to who answers
            </Button>
          )}
          {hermes?.allowed && !hermes.found && (
            <Button size="sm" variant="ghost" onClick={() => navigate('aicoord')}>
              AI coordination
            </Button>
          )}
        </Row>
        {CLI_AGENTS.map((k) => {
          const s = apps.find((x) => x.app === k);
          const at = ai.agents.findIndex((a) => a.kind === k);
          return (
            <Row key={k} name={CLI_AGENT_NAMES[k]} where={`On this computer · a command-line AI app${s?.signedIn && s.account ? `, signed in with ${s.account}` : ''}`} state={appState(s)} note={[s?.signedIn === false && s.error ? `${s.error}.` : null, cliAgentDisclaimer(k)].filter(Boolean).join(' ')} badges={answers(at)} dim={!s?.found || !s.allowed}>
              {at < 0 && s?.found && s.allowed && (
                <Button size="sm" disabled={lockedAgents || ai.agents.length >= 3} loading={busy === k} onClick={() => void run(k, () => save({ agents: [...ai.agents, { kind: k }] }), `${CLI_AGENT_NAMES[k]} answers your chats too`)}>
                  Add to who answers
                </Button>
              )}
            </Row>
          );
        })}
        {servers.map((x) => (
          <Row key={x.id} name={x.name} where="FBRX Server · your chats run there, with its agents, tools and memory" state={x.online ? ['good', 'online'] : ['neutral', 'offline now']} badges={ai.server === x.id ? ['new chats run here'] : []}>
            {ai.server === x.id ? (
              <Button size="sm" disabled={isLocked(locked, 'ai.server')} onClick={() => void run(`srv:${x.id}`, () => save({ server: null }), 'New chats run on this computer')}>
                Run new chats here instead
              </Button>
            ) : (
              <Button size="sm" disabled={isLocked(locked, 'ai.server')} loading={busy === `srv:${x.id}`} onClick={() => void run(`srv:${x.id}`, () => save({ server: x.id }), `New chats run on ${x.name}`)}>
                Run new chats there
              </Button>
            )}
          </Row>
        ))}
        {providers.map((p) => {
          const cfg = ai.providers.find((x) => x.id === p.id);
          const extra = p.type === 'fbrx-cloud' && usage?.allowance ? ` · ${formatTokens(usage.used)} of ${formatTokens(usage.allowance)} tokens this month` : '';
          return (
            <Row key={p.id} name={p.name} where={`${providerWhere(p)}${p.defaultModel ? ` · ${p.defaultModel}` : ''}${extra}`} state={providerState(p)} note={providerNote(p)} badges={roles(p.id)} dim={!p.enabled}>
              {p.enabled && ai.defaultProvider !== p.id && (
                <Button size="sm" disabled={lockedDefault} loading={busy === `use:${p.id}`} onClick={() => void use(p.id, p.name)}>
                  Use
                </Button>
              )}
              {p.type === 'ollama' && p.enabled && (
                <Button size="sm" variant="ghost" onClick={() => setDetails('ollama')}>
                  Models
                </Button>
              )}
              {p.type === 'fbrx-cloud' && cloudOffered && (
                <Button size="sm" variant="ghost" onClick={() => setDetails('cloud')}>
                  Tokens
                </Button>
              )}
              {cfg && (
                <Button size="sm" variant="ghost" disabled={lockedList} onClick={() => onEdit(cfg)}>
                  Configure
                </Button>
              )}
              <Toggle checked={p.enabled} disabled={lockedList || !cfg || busy === `on:${p.id}`} onChange={(on) => void turn(p.id, on)} title={p.enabled ? `Turn ${p.name} off` : `Turn ${p.name} on`} />
            </Row>
          );
        })}
        {cloudMissing && (
          <Row name="FBRX Cloud AI" where="Cloud · FBRX’s models, with your FBRX account" state={usage!.message ? ['warning', usage!.message] : ['good', 'ready']}>
            <Button size="sm" disabled={lockedDefault || lockedList || !!usage!.message} loading={busy === 'use:fbrx-cloud'} onClick={() => void use('fbrx-cloud', 'FBRX Cloud AI', [...ai.providers, { id: 'fbrx-cloud', type: 'fbrx-cloud', name: 'FBRX Cloud AI', enabled: true, cloud: true }])}>
              Use
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setDetails('cloud')}>
              Tokens
            </Button>
          </Row>
        )}
        {lenders.map((h) => (
          <Row key={h.deviceId} name={`${h.name}'s AI`} where={`${h.roles.includes('ai') ? 'FBRX Server, its AI role' : 'Another FBRX computer'}, over FBRX Mesh · ${h.ai.model ?? h.ai.provider ?? 'its model'}${h.accepts === 'ask' ? ' · asks its person the first time' : ''}`} state={['good', 'lends its AI']}>
            <Button size="sm" disabled={lockedDefault || lockedList} loading={busy === `use:mesh-${h.deviceId.toLowerCase().replace(/[^a-z0-9]/g, '').slice(-12)}`} onClick={() => void lend(h)}>
              Use
            </Button>
          </Row>
        ))}
      </div>
      {details === 'ollama' && <OllamaModels ai={ai} locked={lockedDefault} onClose={() => setDetails(null)} />}
      {details === 'cloud' && usage && (
        <Modal title="FBRX Cloud AI" description="FBRX’s bigger models in the cloud, with your FBRX account. FBRX counts the tokens and keeps nothing of what is said; as with any cloud AI, only your general memory goes along." onClose={() => setDetails(null)}>
          <div className="fx-form">
            <KeyValue
              items={[
                ['This month', usage.allowance ? `${formatTokens(usage.used)} of ${formatTokens(usage.allowance)} tokens` : 'No monthly tokens with your edition'],
                ['Extra tokens', usage.credit ? `${formatTokens(usage.credit)} (used once the month’s run out)` : 'None'],
                ['Renews', formatDay(usage.renewsAt)],
              ]}
            />
            {usage.allowance > 0 && <Meter value={usage.used} max={usage.allowance} label="FBRX Cloud AI tokens used this month" />}
            {usage.message && <Status tone="warning">{usage.message}</Status>}
            <Field label="Have a promo code?">
              <PromoCode onUsed={reload} />
            </Field>
          </div>
        </Modal>
      )}
    </Card>
  );
}

/** One row of the providers: its name, state and roles, where it is, and what can be done with it. */
function Row({ name, where, state, note, badges = [], dim, children }: { name: string; where: string; state: [StatusTone, string]; note?: string; badges?: string[]; dim?: boolean; children?: ReactNode }) {
  return (
    <div className={`fx-rowcard${dim ? ' dim' : ''}`}>
      <div className="fx-rowcard-body">
        <div className="fx-row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <b>{name}</b>
          <Status tone={state[0]}>{state[1]}</Status>
          {badges.map((b) => (
            <span key={b} className="fx-badge accent">
              {b}
            </span>
          ))}
        </div>
        <div className="fx-rowcard-sub">{where}</div>
        {note && <div className="fx-rowcard-note">{note}</div>}
      </div>
      <div className="fx-rowcard-actions">{children}</div>
    </div>
  );
}

/** Models Ollama has already downloaded on this computer, each one a click away from being the one used. */
function OllamaModels({ ai, locked, onClose }: { ai: Ai; locked: boolean; onClose: () => void }) {
  const { models, error, reload } = useModels('ollama');
  const { run, busy } = useAction();
  const notRunning = !!models?.some((m) => m.unavailable) || !!error;
  const chosen = ai.defaultProvider === 'ollama' ? ai.defaultModel || ai.providers.find((p) => p.id === 'ollama')?.defaultModel || models?.find((m) => !m.unavailable)?.id : null;
  return (
    <Modal wide title="Ollama models" description="The models already downloaded with Ollama on this computer." onClose={onClose}>
      <div className="fx-form">
        <div className="fx-actions">
          {notRunning && (
            <Button size="sm" variant="primary" icon="play" loading={busy === 'start'} onClick={() => void run('start', () => call('aicoord.launch', { appId: 'ollama' }), 'Starting Ollama…').then(() => setTimeout(reload, 2500))}>
              Start Ollama
            </Button>
          )}
          <Button size="sm" variant="ghost" icon="refresh" onClick={reload}>
            Look again
          </Button>
        </div>
        {error ? (
          <Empty title="Ollama is not running">Start it with the button above, or install it from ollama.com. ({error})</Empty>
        ) : !models ? (
          <Empty title="Looking for Ollama models…" />
        ) : !models.length ? (
          <Empty title="No Ollama models yet">Download one in a terminal, for example: ollama pull qwen2.5:7b</Empty>
        ) : (
          <div className="fx-rowcards">
            {models.map((m) => (
              <div key={m.id} className={`fx-rowcard${chosen === m.id ? ' active' : ''}`}>
                <div className="fx-rowcard-body">
                  <b className="mono">{m.id}</b>
                  <div className="fx-rowcard-sub">{[m.details ?? (m.unavailable ? 'Found in the Ollama model folder' : ''), m.sizeBytes ? formatBytes(m.sizeBytes) : ''].filter(Boolean).join(' · ')}</div>
                </div>
                <div className="fx-rowcard-actions">
                  {chosen === m.id ? (
                    <span className="fx-badge accent">In use</span>
                  ) : (
                    <Button size="sm" disabled={locked} loading={busy === `use:${m.id}`} title={m.unavailable ? 'Start Ollama to chat with this model' : undefined} onClick={() => void run(`use:${m.id}`, () => save({ defaultProvider: 'ollama', defaultModel: m.id }), `${m.id} is now the model`)}>
                      Use
                    </Button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------------------------- models on this computer

/**
 * The built-in runtime (llama.cpp) and the models it runs here: its state, the models downloaded, and the catalog of
 * open-weight models tested with FBRX tool calling (out of the way once a model is here).
 */
function ModelsHere({ ai, locked }: { ai: Ai; locked: string[] }) {
  const rt = useCore('runtime.status', undefined, ['runtime.changed', 'settings.changed']);
  const installed = useCore('runtime.installed', undefined, ['runtime.download', 'runtime.changed', 'settings.changed']);
  const catalog = useCore('runtime.catalog');
  const [downloads, setDownloads] = useState<Record<string, DownloadProgress>>({});
  const [more, setMore] = useState(false);
  const { confirm, dialog } = useConfirm();
  const { run, busy } = useAction();
  useEffect(() => onEvent('runtime.download', (p) => setDownloads((d) => ({ ...d, [p.modelId]: p }))), []);
  const r = rt.data;
  const list = installed.data ?? [];
  const installedIds = new Set(list.map((m) => m.id));
  const local = ai.providers.find((p) => p.type === 'local-runtime');
  const runtimeDl = downloads['llama-runtime'];
  const tone: StatusTone = r?.state === 'running' ? 'good' : r?.state === 'failed' ? 'critical' : r?.state === 'starting' ? 'busy' : 'neutral';
  // The catalog: out of the way once a model is here; otherwise the everyday models, and the rest when asked.
  const everyday = (catalog.data ?? []).filter((m) => m.tier === 'small' || m.tier === 'medium').slice(0, 4);
  const shown = more ? (catalog.data ?? []) : list.length ? [] : everyday;
  const showCatalog = shown.length > 0;
  const hidden = (catalog.data ?? []).filter((m) => !installedIds.has(m.id) && !shown.includes(m)).length;
  return (
    <Card
      title="Models on this computer"
      subtitle="The built-in runtime runs them here, privately: it listens only on this computer, with a new key each time it starts."
      actions={
        <>
          <Button size="sm" icon="upload" onClick={async () => { const p = await pickFile({ kind: 'file', title: 'Import a GGUF model', filters: [{ name: 'GGUF model', extensions: ['gguf'] }] }); if (p) await run('imp', () => call('runtime.importModel', { path: p }), 'Model imported'); }}>
            Import .gguf
          </Button>
          {r?.state === 'running' ? (
            <Button size="sm" icon="stop" loading={busy === 'stop'} onClick={() => void run('stop', () => call('runtime.stop'))}>
              Stop
            </Button>
          ) : (
            <Button size="sm" variant="primary" icon="play" loading={busy === 'start' || r?.state === 'starting'} disabled={!r || r.state === 'not-installed' || r.state === 'no-model' || r.state === 'disabled'} onClick={() => void run('start', () => call('runtime.start'), 'Local model ready')}>
              Start
            </Button>
          )}
        </>
      }
    >
      {dialog}
      <div className="fx-form">
        {r && (
          <div className="fx-row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <Status tone={tone}>{r.state === 'not-installed' ? 'runtime not installed' : r.state === 'no-model' ? 'no model chosen' : r.state}</Status>
            {local && !local.enabled && <span className="fx-muted">The built-in runtime is off in AI providers: nothing here answers until it is on.</span>}
            {r.endpoint && <span className="mono fx-muted" style={{ fontSize: 12 }}>{r.endpoint}</span>}
          </div>
        )}
        {r?.message && r.state !== 'not-installed' && <Callout tone={r.state === 'failed' ? 'critical' : 'info'}>{r.message}</Callout>}
        {r?.state === 'failed' && <RuntimeFix problem={r.problem ?? null} modelId={r.modelId} busy={busy} run={run} />}
        {r?.state === 'not-installed' && (
          <div className="fx-actions">
            {runtimeDl && ['downloading', 'verifying'].includes(runtimeDl.state) ? (
              <Status tone="busy">{runtimeDl.state === 'verifying' ? 'Installing…' : `Downloading the runtime ${runtimeDl.totalBytes ? Math.round((runtimeDl.receivedBytes / runtimeDl.totalBytes) * 100) : 0}%`}</Status>
            ) : (
              <Button size="sm" variant="primary" icon="download" onClick={() => void run('rt', () => call('runtime.installRuntime'))}>
                Install the runtime (llama.cpp)
              </Button>
            )}
            {runtimeDl?.state === 'failed' && <span className="fx-error-text">{runtimeDl.error}</span>}
            <Button
              size="sm"
              variant="ghost"
              onClick={async () => {
                const p = await pickFile({ kind: 'file', title: 'Locate llama-server' });
                if (p) await run('bin', () => call('settings.update', { patch: { runtime: { binaryPath: p } } }), 'Runtime path saved');
              }}
            >
              Locate llama-server…
            </Button>
          </div>
        )}
        {list.length > 0 && (
          <div className="fx-rowcards">
            {list.map((m) => {
              const inUse = m.active && local?.id === ai.defaultProvider;
              return (
                <div key={m.id} className={`fx-rowcard${inUse ? ' active' : ''}`}>
                  <div className="fx-rowcard-body">
                    <div className="fx-row" style={{ gap: 8 }}>
                      <b>{m.name}</b>
                      {inUse ? <span className="fx-badge accent">In use</span> : m.active ? <span className="fx-badge">the runtime’s model</span> : null}
                    </div>
                    <div className="fx-rowcard-sub">
                      {m.source} · {formatBytes(m.sizeBytes)}
                    </div>
                  </div>
                  <div className="fx-rowcard-actions">
                    {!inUse && (
                      <Button
                        size="sm"
                        disabled={isLocked(locked, 'runtime.modelId') || isLocked(locked, 'ai.defaultProvider')}
                        loading={busy === `sel:${m.id}`}
                        onClick={() =>
                          void run(
                            `sel:${m.id}`,
                            async () => {
                              await call('runtime.selectModel', { modelId: m.id });
                              await call('settings.update', { patch: { ai: { defaultProvider: local?.id ?? 'local', defaultModel: '', providers: ai.providers.map((x) => (x.id === local?.id ? { ...x, enabled: true } : x)) } } });
                            },
                            r?.state === 'not-installed' ? `${m.name} chosen: install the runtime to run it` : `${ai.agentName}’s own agent uses ${m.name} now`,
                          )
                        }
                      >
                        Use
                      </Button>
                    )}
                    {!m.active ? (
                      <Button size="sm" variant="ghost" icon="trash" aria-label={`Delete ${m.name}`} title="Delete" onClick={async () => { if (await confirm({ title: `Delete ${m.name}?`, body: `Frees ${formatBytes(m.sizeBytes)}.`, danger: true, confirmLabel: 'Delete' })) await run('del', () => call('runtime.deleteModel', { modelId: m.id })); }} />
                    ) : (
                      <span className="fx-rowcard-gap" aria-hidden />
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
        {showCatalog && (
          <>
            <p className="fx-muted" style={{ margin: 0, fontSize: 12.5 }}>
              Open-weight models tested with FBRX tool calling. Downloads carry on if they are interrupted, and are checked before they are used.
            </p>
            <div className="choice-grid">
              {shown.map((m) => {
                const dl = downloads[m.id];
                const active = dl && (dl.state === 'downloading' || dl.state === 'verifying');
                return (
                  <div key={m.id} className="choice" style={{ cursor: 'default' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                      <strong>{m.name}</strong>
                      <span className="fx-badge">{m.tier}</span>
                    </div>
                    <span className="fx-secondary" style={{ fontSize: 12.5 }}>
                      {m.description}
                    </span>
                    <span className="fx-muted" style={{ fontSize: 12 }}>
                      {m.parameters} · {m.quantization} · {formatBytes(m.sizeBytes)} · {m.license}
                    </span>
                    {active ? (
                      <div className="fx-form" style={{ gap: 6 }}>
                        <div className="fx-progress" role="progressbar" aria-valuenow={Math.round((dl.receivedBytes / dl.totalBytes) * 100)}>
                          <div style={{ width: `${(dl.receivedBytes / dl.totalBytes) * 100}%` }} />
                        </div>
                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12 }}>
                          <span className="fx-muted">{dl.state === 'verifying' ? 'Verifying…' : `${formatBytes(dl.receivedBytes)} of ${formatBytes(dl.totalBytes)}`}</span>
                          <Button size="sm" variant="ghost" onClick={() => void call('runtime.cancelDownload', { modelId: m.id })}>
                            Cancel
                          </Button>
                        </div>
                      </div>
                    ) : installedIds.has(m.id) ? (
                      <Status tone="good">Downloaded</Status>
                    ) : (
                      <div>
                        {dl?.state === 'failed' && <div className="fx-error-text" style={{ marginBottom: 6 }}>{dl.error}</div>}
                        <Button size="sm" icon="download" onClick={() => void run(`dl:${m.id}`, () => call('runtime.download', { modelId: m.id }))}>
                          Download
                        </Button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </>
        )}
        {(more || hidden > 0) && (
          <div>
            <Button size="sm" variant="ghost" icon={more ? 'chevronUp' : 'chevronDown'} onClick={() => setMore(!more)}>
              {more ? 'Fewer models' : list.length ? `Models to download (${hidden})` : `Show all models (${hidden} more, the bigger ones for workstations and servers)`}
            </Button>
          </div>
        )}
      </div>
    </Card>
  );
}

function ProviderEditor({ provider, all, onClose }: { provider: ProviderConfig; all: ProviderConfig[]; onClose: () => void }) {
  const secrets = useCore('vault.list', undefined, ['vault.changed']);
  const [p, setP] = useState<ProviderConfig>(provider);
  const [key, setKey] = useState('');
  const { run, busy } = useAction();
  const isNew = !all.some((x) => x.id === provider.id);
  const saveIt = () =>
    run(
      's',
      async () => {
        if (key && p.apiKeySecret) await call('vault.set', { name: p.apiKeySecret, value: key, kind: 'api-key', description: `${p.name} API key` });
        const providers = isNew ? [...all, p] : all.map((x) => (x.id === p.id ? p : x));
        await call('settings.update', { patch: { ai: { providers } } });
        onClose();
      },
      'Provider saved',
    );
  const needsKey = p.type === 'anthropic' || p.type === 'openai' || (p.type === 'openai-compatible' && p.cloud);
  return (
    <Modal
      title={isNew ? 'Add a provider' : `Configure ${provider.name}`}
      onClose={onClose}
      footer={
        <>
          {!isNew && !['local', 'ollama', 'anthropic', 'openai'].includes(p.id) && (
            <Button variant="danger" style={{ marginRight: 'auto' }} onClick={() => void run('d', () => call('settings.update', { patch: { ai: { providers: all.filter((x) => x.id !== p.id) } } }).then(onClose))}>
              Remove
            </Button>
          )}
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={busy === 's'} onClick={() => void saveIt()}>
            Save
          </Button>
        </>
      }
    >
      <div className="fx-form">
        <Toggle checked={p.enabled} onChange={(v) => setP({ ...p, enabled: v })} label="On" />
        <Field label="Display name">
          <Input value={p.name} onChange={(e) => setP({ ...p, name: e.target.value })} />
        </Field>
        {p.type !== 'local-runtime' && p.type !== 'mesh' && p.type !== 'fbrx-cloud' && (
          <Field label="Base URL">
            <Input value={p.baseUrl ?? ''} onChange={(e) => setP({ ...p, baseUrl: e.target.value || undefined })} />
          </Field>
        )}
        {p.type !== 'local-runtime' && (
          <Field label="Default model" help={p.type === 'anthropic' ? 'Recommended: claude-opus-5-5' : p.type === 'ollama' ? 'The models Ollama has downloaded on this computer. Automatic picks the best one for tools.' : p.type === 'mesh' ? 'The models that computer runs. Automatic uses the one it uses itself.' : p.type === 'fbrx-cloud' ? 'The models FBRX Cloud AI offers. Some count each token more than once.' : undefined}>
            {isNew || p.baseUrl !== provider.baseUrl ? (
              <Input value={p.defaultModel ?? ''} placeholder="Model name" onChange={(e) => setP({ ...p, defaultModel: e.target.value || undefined })} />
            ) : (
              <ModelPicker providerId={p.id} value={p.defaultModel ?? ''} onChange={(v) => setP({ ...p, defaultModel: v || undefined })} defaultLabel={p.type === 'ollama' ? 'Automatic (best installed model)' : p.type === 'mesh' ? 'Automatic (the one it uses)' : p.type === 'fbrx-cloud' ? 'Automatic (FBRX’s everyday model)' : 'None'} />
            )}
          </Field>
        )}
        {p.type === 'openai-compatible' && <Toggle checked={p.cloud} onChange={(v) => setP({ ...p, cloud: v })} label="This endpoint is a cloud service (subject to the cloud AI policy)" />}
        <Field label="Tools it is shown" help="Every tool it may use works either way; a small model answers sooner with fewer to read.">
          <Select
            value={p.tools ?? 'auto'}
            onChange={(e) => setP({ ...p, tools: e.target.value === 'auto' ? undefined : (e.target.value as 'all' | 'focused') })}
            options={[
              { value: 'auto', label: 'Automatic: all of them for a big AI elsewhere, the ones the chat is about on this computer' },
              { value: 'all', label: 'All of them, fully described' },
              { value: 'focused', label: 'The ones the chat is about, briefly described' },
            ]}
          />
        </Field>
        {(needsKey || p.apiKeySecret) && (
          <>
            <Field label="API key secret" help="Name of the vault credential holding the key">
              <Select value={p.apiKeySecret ?? ''} onChange={(e) => setP({ ...p, apiKeySecret: e.target.value || undefined })} options={[{ value: '', label: 'None' }, ...Array.from(new Set([...(secrets.data ?? []).map((s) => s.name), ...(p.apiKeySecret ? [p.apiKeySecret] : [])])).map((n) => ({ value: n, label: n }))]} />
            </Field>
            {p.apiKeySecret && !(secrets.data ?? []).find((s) => s.name === p.apiKeySecret)?.managed && (
              <Field label={`Set ${p.apiKeySecret} (optional)`} help="Stored encrypted in your vault, never in settings">
                <Input type="password" value={key} onChange={(e) => setKey(e.target.value)} placeholder="Paste the API key" autoComplete="off" />
              </Field>
            )}
          </>
        )}
        {p.cloud && (
          <Callout tone="info">
            Requests to cloud providers leave this machine. Your organization can disable cloud AI in the governance policy.{' '}
            <a href="#/governance" onClick={() => navigate('governance')}>
              Policy
            </a>
          </Callout>
        )}
      </div>
    </Modal>
  );
}

/** What to do about a model that would not load: the fix that matches the reason, and what the runtime said. */
function RuntimeFix({ problem, modelId, busy, run }: { problem: string | null; modelId: string | null; busy: string | null; run: ReturnType<typeof useAction>['run'] }) {
  const [lines, setLines] = useState<string[] | null>(null);
  return (
    <>
      <div className="fx-actions">
        {problem === 'damaged' && modelId && (
          <Button size="sm" variant="primary" icon="download" loading={busy === 'redl'} onClick={() => void run('redl', () => call('runtime.redownload', { modelId }), 'Downloading it again')}>
            Download again
          </Button>
        )}
        {problem === 'unsupported' && (
          <Button size="sm" variant="primary" icon="download" loading={busy === 'rt'} onClick={() => void run('rt', () => call('runtime.installRuntime'), 'Updating the runtime')}>
            Update the runtime
          </Button>
        )}
        {(problem === 'memory' || problem === 'gpu-memory') && <span className="fx-muted" style={{ fontSize: 12.5 }}>A smaller model (Qwen3 8B, say) fits more computers, and Everyday in Settings → Agent → Thinking needs less memory than Thorough.</span>}
        <span className="fx-spacer" />
        <Button size="sm" variant="ghost" onClick={async () => setLines(lines ? null : await call('runtime.logs'))}>
          {lines ? 'Hide' : 'Show'} what the runtime said
        </Button>
      </div>
      {lines && <pre className="fx-code" style={{ maxHeight: 220, overflow: 'auto', fontSize: 11.5 }}>{lines.join('\n') || 'Nothing yet.'}</pre>}
    </>
  );
}
