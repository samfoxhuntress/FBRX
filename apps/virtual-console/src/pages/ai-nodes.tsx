import { AI_NODE_NETWORK, NODE_AI_APP_NAMES, NODE_PRESET_RULES, NODE_PRESET_WORDS, describeSchedule, isCliAgent, type AiNodeDetail, type AiNodeState, type AiNodeView, type AiNodesView, type NodeAppView, type ServerResources } from '@fbrx/shared';
import { Button, Callout, Card, Empty, formatDate, KeyValue, Meter, Page, Status, timeAgo, useAction, useConfirm, type StatusTone } from '@fbrx/ui';
import { api } from '../api';
import { useApp, usePoll, useRoute } from '../state';
import { TerminalScreen } from './terminal';

/**
 * Virtual machines → FBRX AI Nodes (2.8.0): the machines this server makes for the agents that run in a node of their
 * own. Each is made from the FBRX Server Node image at its first start, on a network of the nodes' own, and keeps to
 * its agent's preset. Agents are given a node, and its size and preset, under AI → Agents.
 */

export const NODE_STATE: Record<AiNodeState, { tone: StatusTone; words: string }> = {
  'not-made': { tone: 'neutral', words: 'not made yet' },
  'getting-image': { tone: 'busy', words: 'getting the image' },
  stopped: { tone: 'neutral', words: 'stopped' },
  starting: { tone: 'busy', words: 'starting' },
  running: { tone: 'good', words: 'running' },
  stopping: { tone: 'busy', words: 'stopping' },
  failed: { tone: 'critical', words: 'failed' },
};

/** How it starts and stops, from its preset. */
function startWords(n: AiNodeView): string {
  const rules = NODE_PRESET_RULES[n.preset];
  const m = rules.idleStopMinutes;
  const idle = m >= 60 && m % 60 === 0 ? `${m / 60} ${m === 60 ? 'hour' : 'hours'}` : `${m} minutes`;
  const starts = n.adminStarts ? 'Starts only from here, by an administrator' : rules.start === 'alert' ? 'Starts when a chat needs it, with an alert each time' : 'Starts when a chat needs it';
  return `${starts}; stops after ${idle} without one.`;
}

/** What it reaches outside itself, from its preset; and for an app, whose key it signs in with. */
function reachWords(n: AiNodeView): { words: string; missing: boolean } {
  const internet = NODE_PRESET_RULES[n.preset].internet;
  const reach = internet === 'any' ? 'Reaches its AI provider and any site, through this server' : internet === 'provider' ? 'Reaches its AI provider only, through this server' : 'No internet: its AI provider only, through this server';
  if (!isCliAgent(n.runs)) return { words: `${reach}.`, missing: false };
  if (!n.provider) return { words: `No AI provider on this server fits ${NODE_AI_APP_NAMES[n.runs]}: add one under AI → AI providers.`, missing: true };
  return { words: `${reach}, signed in with ${n.provider.name} (the key stays on this server).`, missing: false };
}

/** The app it runs, as this server keeps it for its nodes. */
function appWords(a: NodeAppView): { words: string; problem: boolean } {
  const name = NODE_AI_APP_NAMES[a.app];
  if (a.state === 'ready') return { words: `${name} ${a.version}, from its maker's npm package, under its maker's terms${a.updating ? '; a newer version is on its way' : ''}.`, problem: false };
  if (a.state === 'getting') return { words: `This server is getting ${name} from its maker.`, problem: false };
  if (a.state === 'failed') return { words: a.message ?? `${name} could not be fetched from its maker.`, problem: true };
  return { words: `${name} is fetched from its maker before the node first needs it.`, problem: false };
}

function whenWords(n: AiNodeView): string | null {
  if (n.state === 'running') return [n.startedAt && `Started ${timeAgo(n.startedAt)}`, n.lastUsedAt && `last used ${timeAgo(n.lastUsedAt)}`].filter(Boolean).join(', ') || null;
  return n.lastUsedAt ? `Last used ${timeAgo(n.lastUsedAt)}` : null;
}

/**
 * One AI Node's page (Virtual machines → FBRX AI Nodes → the node): its status, as this server sees it and as the node
 * itself says, for the agent's people; its terminal for administrators, relayed by this server (nobody signs in to a
 * node itself).
 */
export function AiNodePage({ agentId, onBack }: { agentId: string; onBack: () => void }) {
  const app = useApp();
  const r = usePoll<AiNodeDetail>(`/v1/ai-nodes/${encodeURIComponent(agentId)}`, 5000);
  const { run, busy } = useAction();
  const d = r.data;
  const back = (
    <Button size="sm" variant="ghost" onClick={onBack}>
      All AI Nodes
    </Button>
  );
  if (!d) return <Page title="AI Node" actions={back}>{r.error ? <Callout tone="critical">{r.error}</Callout> : <Empty title="Loading…" />}</Page>;
  const n = d.node;
  const s = NODE_STATE[n.state];
  const live = d.live;
  const appName = isCliAgent(n.runs) ? NODE_AI_APP_NAMES[n.runs] : null;
  const installed = live?.app?.version ?? null;
  const when = whenWords(n);
  return (
    <Page title={`${n.agentName}'s AI Node`} description={`${n.vmName} · ${NODE_PRESET_WORDS[n.preset].title}`} actions={back}>
      <Card
        title={
          <span className="fx-row" style={{ gap: 8 }}>
            Status <Status tone={s.tone}>{s.words}</Status>
          </span>
        }
      >
        {n.message && <Callout tone="critical">{n.message}</Callout>}
        {live?.doing && <Callout tone="info">The node is {live.doing}.</Callout>}
        <KeyValue
          items={[
            ['Size', `${n.size.cores} ${n.size.cores === 1 ? 'core' : 'cores'} · ${n.size.memoryGb} GB of memory · ${n.size.diskGb} GB for the agent's data`],
            ['Address', n.ip ? <span className="mono">{n.ip}</span> : '—'],
            ['FBRX Server Node', live?.version ?? (n.state === 'running' ? 'not answering yet' : '—')],
            ...(appName ? ([[appName, installed ? `${installed} installed${d.app?.version && d.app.version !== live?.app?.version ? `; ${d.app.version} on this server, for its next round` : ''}` : d.app ? appWords(d.app).words : '—']] as Array<[string, string]>) : []),
            ['Reaches', reachWords(n).words],
            ['Starts and stops', startWords(n)],
            ...(when ? ([['Used', when]] as Array<[string, string]>) : []),
          ]}
        />
      </Card>
      <UpdatesCard
        n={n}
        admin={app.can('admin')}
        busy={busy}
        act={(what, body, done) => void run(what, () => api('POST', `/v1/ai-nodes/${encodeURIComponent(agentId)}/${what}`, body), done).then(() => void r.reload())}
      />
      <BackupsCard
        n={n}
        b={d.backups}
        admin={app.can('admin')}
        operator={app.can('operator')}
        busy={busy}
        backUp={() => void run('backup', () => api('POST', `/v1/time/nodes/${encodeURIComponent(agentId)}/backup`), `${n.agentName}'s AI Node is being backed up`).then(() => void r.reload())}
      />
      {app.can('admin') &&
        (d.terminal ? (
          <TerminalScreen
            hostname={n.vmName}
            recorded="Sessions are recorded on the node, on its agent's data disk."
            open={() => api<{ ticket: string; path: string }>('POST', `/v1/ai-nodes/${encodeURIComponent(agentId)}/terminal`)}
            note="This is the node's root shell, reached through this server: commands run with full rights over the node, never over the server or another node. Each session is in the audit log of both."
          />
        ) : (
          <Card title="Terminal">
            <Empty title="The node is not running">Start it to open its terminal.</Empty>
          </Card>
        ))}
    </Page>
  );
}

/** A node's backups in FBRX Time: its data, every day; changed, and put back, in FBRX Time. */
function BackupsCard({ n, b, admin, operator, busy, backUp }: { n: AiNodeView; b: AiNodeDetail['backups']; admin: boolean; operator: boolean; busy: string | null; backUp: () => void }) {
  const [, go] = useRoute();
  if (!b)
    return (
      <Card title="Backups" actions={admin && <Button size="sm" icon="layers" onClick={() => go('roles')}>Add it in Roles</Button>}>
        <Empty title="Backups need FBRX Time on this server">With it, the node's data is backed up every night and can be put back under the same node.</Empty>
      </Card>
    );
  return (
    <Card
      title="Backups"
      actions={
        <>
          {operator && (
            <Button size="sm" icon="download" loading={busy === 'backup'} disabled={!!busy || n.state === 'not-made'} onClick={backUp}>
              Back up now
            </Button>
          )}
          <Button size="sm" variant="ghost" icon="history" onClick={() => go('time', 'images')}>
            In FBRX Time
          </Button>
        </>
      }
    >
      {b.lastOk === false && <Callout tone="critical">The last backup did not finish ({b.lastRunAt ? timeAgo(b.lastRunAt) : ''}): what went wrong is in FBRX Time.</Callout>}
      <KeyValue
        items={[
          ['When', b.enabled ? `${describeSchedule('daily', b.time, 0).replace(/^e/, 'E')}, the newest ${b.keep} kept` : `Paused (the newest ${b.keep} kept)`],
          ['Kept now', b.images ? `${b.images} ${b.images === 1 ? 'backup' : 'backups'}, the newest ${timeAgo(b.newestAt!)}` : n.state === 'not-made' ? 'None yet: its data is made at its first start' : 'None yet'],
          ...(b.enabled && b.nextRunAt ? ([['Next', formatDate(b.nextRunAt)]] as Array<[string, string]>) : []),
        ]}
      />
      <div className="fx-help" style={{ marginTop: 8 }}>
        Its data disk, with its agent's settings beside it; a node that runs keeps running. Its time, how many are kept, and restores are in FBRX Time.
      </div>
    </Card>
  );
}

/** A node's updates: the image it was made from, what a newer one waits for, and the last update. */
function UpdatesCard({ n, admin, busy, act }: { n: AiNodeView; admin: boolean; busy: string | null; act: (what: 'install' | 'hold', body: unknown, done: string) => void }) {
  const u = n.update;
  const behind = !!u.version && !!u.latest && u.version !== u.latest;
  const idle = NODE_PRESET_RULES[n.preset].idleStopMinutes;
  const waiting =
    u.waiting === 'install'
      ? `FBRX Server Node ${u.latest} waits for an administrator's Install (${NODE_PRESET_WORDS[n.preset].title}).`
      : u.waiting === 'stop'
        ? `FBRX Server Node ${u.latest} is put in place when the node next stops; it stops by itself after ${idle >= 60 ? `${idle / 60} ${idle === 60 ? 'hour' : 'hours'}` : `${idle} minutes`} without a chat.`
        : u.held && behind
          ? `Held at ${u.version}: FBRX Server Node ${u.latest} waits until it is let go.`
          : null;
  const l = u.last;
  const last = !l
    ? null
    : l.result === 'updated'
      ? { tone: 'info' as const, words: `Updated from FBRX Server Node ${l.from ?? '—'} to ${l.to} ${timeAgo(l.at)}, with the agent's data kept.` }
      : l.result === 'back'
        ? { tone: 'warning' as const, words: `Went back to ${l.from ?? 'the version before'} ${timeAgo(l.at)}: ${l.message ?? `${l.to} did not answer`}. It takes a newer version again when one comes out.` }
        : { tone: 'info' as const, words: `Went back from ${l.from ?? '—'} to ${l.to} ${timeAgo(l.at)}, asked from its terminal. It takes a newer version again when one comes out.` };
  return (
    <Card
      title="Updates"
      actions={
        admin && (
          <>
            <Button size="sm" variant={u.waiting === 'install' ? 'primary' : undefined} icon="download" loading={busy === 'install'} disabled={!!busy || !u.latest || (!behind && u.version !== null)} onClick={() => act('install', {}, `${n.agentName}'s AI Node is being made again from FBRX Server Node ${u.latest}`)}>
              Install {u.latest ?? ''}
            </Button>
            <Button size="sm" variant="ghost" loading={busy === 'hold'} disabled={!!busy} onClick={() => act('hold', { hold: !u.held }, u.held ? `${n.agentName}'s AI Node updates again` : `${n.agentName}'s AI Node is held at its version`)}>
              {u.held ? 'Let it update' : 'Hold at this version'}
            </Button>
          </>
        )
      }
    >
      {last && <Callout tone={last.tone}>{last.words}</Callout>}
      <KeyValue
        items={[
          ['Made from', u.version ? `FBRX Server Node ${u.version}` : n.state === 'not-made' ? 'Made at its next start, from the newest' : 'An image set by hand'],
          ['Newest here', u.latest ? `FBRX Server Node ${u.latest}` : 'None yet: it is fetched when a node first starts'],
          ...(waiting ? ([['Waiting', waiting]] as Array<[string, string]>) : []),
        ]}
      />
      <div className="fx-help" style={{ marginTop: 8 }}>
        Every 6 hours this server looks for the newest FBRX Server Node, and a node is made again from it when no chat is running, with the agent's data kept; a version that does not answer is undone by itself. To go back by hand, run <span className="mono">sudo fbrx-server update rollback</span> in the node's terminal.
      </div>
    </Card>
  );
}

export function AiNodesTab({ onAgents, onOpen }: { onAgents: () => void; onOpen: (agentId: string) => void }) {
  const app = useApp();
  const admin = app.can('admin');
  const r = usePoll<AiNodesView>('/v1/ai-nodes', 4000);
  const res = usePoll<ServerResources>('/v1/resources', 15000);
  const { run, busy } = useAction();
  const { confirm, dialog } = useConfirm();
  const v = r.data;
  if (r.error && !v) return <Callout tone="critical">{r.error}</Callout>;
  if (!v) return <Empty title="Loading…" />;
  const act = (n: AiNodeView, what: 'start' | 'stop' | 'rebuild', done: string) =>
    void run(`${what}-${n.agentId}`, () => api('POST', `/v1/ai-nodes/${n.agentId}/${what}`), done).then(() => void r.reload());
  const rebuild = async (n: AiNodeView) => {
    const ok = await confirm({
      title: `Rebuild ${n.agentName}'s AI Node?`,
      body: 'Its machine is made again from the FBRX Server Node image at the next start. The agent’s data stays: it has a disk of its own.',
      confirmLabel: 'Rebuild',
      danger: true,
    });
    if (ok) act(n, 'rebuild', `${n.agentName}'s AI Node will be made again at its next start`);
  };
  const img = v.image;
  const free = res.data?.free;
  return (
    <>
      {dialog}
      <Card
        title="AI Nodes"
        subtitle="A machine of its own for each agent that runs in one, made from the FBRX Server Node image at its first start. Nodes share a network of their own and keep to their agent's preset."
        actions={admin && <Button size="sm" icon="plus" onClick={onAgents}>Add an AI Node</Button>}
      >
        {img.state === 'downloading' && (
          <Callout tone="info" title={`Getting the FBRX Server Node image${img.version ? ` ${img.version}` : ''}`}>
            <Meter value={Math.round((img.progress ?? 0) * 100)} label="Downloaded" />
            <div className="fx-help">{Math.round((img.progress ?? 0) * 100)}%. The nodes start once it is here and checked.</div>
          </Callout>
        )}
        {img.state === 'failed' && (
          <Callout tone="critical" title="The FBRX Server Node image could not be got">
            {img.message ?? 'Try starting a node again.'}
          </Callout>
        )}
        {!v.nodes.length ? (
          <Empty title="No AI Nodes yet">
            {admin ? (
              <>
                Give an agent its own machine under <a onClick={onAgents}>AI → Agents</a>: change the agent, then choose Its own AI Node under Where it runs.
              </>
            ) : (
              'An administrator gives an agent its own machine under AI → Agents.'
            )}
          </Empty>
        ) : (
          <div className="fx-rowcards">
            {v.nodes.map((n) => {
              const s = NODE_STATE[n.state];
              const up = n.state === 'running';
              const moving = s.tone === 'busy';
              const when = whenWords(n);
              const reach = reachWords(n);
              const appInfo = isCliAgent(n.runs) ? v.apps.find((a) => a.app === n.runs) : undefined;
              const appLine = appInfo ? appWords(appInfo) : null;
              return (
                <div key={n.agentId} className={`fx-rowcard${n.state === 'not-made' || n.state === 'stopped' ? ' dim' : ''}`}>
                  <div className="fx-rowcard-body">
                    <div className="fx-row" style={{ gap: 8 }}>
                      <a onClick={() => onOpen(n.agentId)}>
                        <b>{n.agentName}</b>
                      </a>
                      <Status tone={s.tone}>{s.words}</Status>
                      <span className="fx-badge">{NODE_PRESET_WORDS[n.preset].title}</span>
                    </div>
                    <div className="fx-rowcard-sub">
                      {n.size.cores} {n.size.cores === 1 ? 'core' : 'cores'} · {n.size.memoryGb} GB of memory · {n.size.diskGb} GB disk
                      {n.ip && (
                        <>
                          {' · '}
                          <span className="mono">{n.ip}</span>
                        </>
                      )}
                      {when && ` · ${when}`}
                    </div>
                    {n.message ? <div className="fx-rowcard-note" style={{ color: 'var(--critical)' }}>{n.message}</div> : <div className="fx-rowcard-note">{startWords(n)}</div>}
                    <div className="fx-rowcard-note" style={reach.missing ? { color: 'var(--warning-text)' } : undefined}>{reach.words}</div>
                    {appLine && <div className="fx-rowcard-note" style={appLine.problem ? { color: 'var(--warning-text)' } : undefined}>{appLine.words}</div>}
                  </div>
                  <div className="fx-rowcard-actions">
                    <Button size="sm" variant="ghost" onClick={() => onOpen(n.agentId)}>
                      Open
                    </Button>
                  </div>
                  {admin && (
                    <div className="fx-rowcard-actions">
                      {up || n.state === 'stopping' ? (
                        <Button size="sm" icon="power" loading={busy === `stop-${n.agentId}`} disabled={moving || !!busy} onClick={() => act(n, 'stop', `${n.agentName}'s AI Node is stopping`)}>
                          Stop
                        </Button>
                      ) : (
                        <Button size="sm" variant="primary" icon="play" loading={busy === `start-${n.agentId}`} disabled={moving || !!busy} onClick={() => act(n, 'start', `${n.agentName}'s AI Node is starting`)}>
                          Start
                        </Button>
                      )}
                      <Button size="sm" variant="ghost" icon="refresh" aria-label={`Rebuild ${n.agentName}'s AI Node`} title="Rebuild" disabled={moving || !!busy || n.state === 'not-made'} onClick={() => void rebuild(n)} />
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
        <div className="fx-help" style={{ marginTop: 12 }}>
          Network {AI_NODE_NETWORK.name} ({AI_NODE_NETWORK.subnet}){v.network.ready ? '' : ', made at the first start'}: the nodes reach this server’s gateway for their AI provider and, when their preset allows any site, its web proxy; never the office network, this server’s other services, or one another.
          {img.state === 'ready' && (img.version ? ` Image: FBRX Server Node ${img.version}.` : ' Image: the one set for this server.')}
          {img.state === 'missing' && ' The FBRX Server Node image downloads the first time a node starts.'}
          {free && ` Free on this server now: ${free.cores} ${free.cores === 1 ? 'core' : 'cores'}, ${Math.round((free.memoryMb / 1024) * 10) / 10} GB of memory.`}
        </div>
      </Card>
    </>
  );
}
