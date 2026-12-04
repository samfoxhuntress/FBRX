import { useEffect, useState } from 'react';
import { formatTokens, type AssistOffer, type DownloadProgress, type ProviderConfig, type ProviderStatus } from '@fbrx/shared';
import { Button, Callout, Card, Empty, Field, Grid, Input, KeyValue, Meter, Modal, Page, Select, Status, Table, Toggle, formatBytes, formatDay, useAction, useConfirm } from '@fbrx/ui';
import { call, onEvent, pickFile } from '../client';
import { isLocked, useCore } from '../hooks';
import { navigate, routeArg } from '../app';
import { ModelPicker, useModels } from '../widgets';
import { PromoCode, useAccount, useCloudAi } from '../account';
import { useAtLeast } from '../edition';
import { AgentsForTheChat, WhereChatsRun } from './settings-agents';

export function RuntimePage() {
  const rt = useCore('runtime.status', undefined, ['runtime.changed', 'settings.changed']);
  const installed = useCore('runtime.installed', undefined, ['runtime.download', 'runtime.changed', 'settings.changed']);
  const catalog = useCore('runtime.catalog');
  const providers = useCore('ai.providers', undefined, ['settings.changed', 'runtime.changed', 'policy.changed', 'vault.changed']);
  const settings = useCore('settings.get', undefined, ['settings.changed']);
  const [downloads, setDownloads] = useState<Record<string, DownloadProgress>>({});
  const [editProvider, setEditProvider] = useState<ProviderConfig | null>(null);
  const { confirm, dialog } = useConfirm();
  const { run, busy } = useAction();
  useEffect(() => onEvent('runtime.download', (p) => setDownloads((d) => ({ ...d, [p.modelId]: p }))), []);
  const r = rt.data;
  const locked = settings.data?.locked ?? [];
  const ai = settings.data?.settings.ai;
  const installedIds = new Set((installed.data ?? []).map((m) => m.id));
  // From AI coordination: "Add as a model" for an app's cloud API (#/runtime/add:<name>|<baseUrl>|<model>).
  useEffect(() => {
    const arg = routeArg();
    if (!arg?.startsWith('add:') || !settings.data) return;
    const [name, baseUrl, model] = decodeURIComponent(arg.slice(4)).split('|');
    const id = `custom-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
    const existing = settings.data.settings.ai.providers.find((x) => x.id === id);
    setEditProvider(existing ?? { id, type: 'openai-compatible', name, enabled: true, baseUrl, defaultModel: model, cloud: true, apiKeySecret: `${id}-api-key` });
    navigate('runtime');
  }, [settings.data]);
  const useModel = (providerId: string, model: string, label: string) =>
    run(
      'use',
      async () => {
        const s = settings.data!.settings.ai;
        await call('settings.update', { patch: { ai: { defaultProvider: providerId, defaultModel: model, providers: s.providers.map((x) => (x.id === providerId ? { ...x, defaultModel: model || undefined } : x)) } } });
      },
      `${label} is now the default model`,
    );
  return (
    <Page title="AI models" description="Who answers your chats, and the models they use: Hermes Agent, a server, the built-in llama.cpp runtime, Ollama, or cloud models such as Claude. Your governance policy decides which providers are allowed.">
      {/* Who answers (here since 2.7.1, beside the models; it was in Settings → Agent): where chats run, and the agents. */}
      {ai && <ChatAnswerers />}
      <Grid cols={2}>
        <Card
          title="Built-in local runtime"
          subtitle="Private by design: listens only on 127.0.0.1 with a per-launch key"
          actions={
            r?.state === 'running' ? (
              <Button size="sm" icon="stop" loading={busy === 'stop'} onClick={() => void run('stop', () => call('runtime.stop'))}>
                Stop
              </Button>
            ) : (
              <Button size="sm" variant="primary" icon="play" loading={busy === 'start' || r?.state === 'starting'} disabled={r?.state === 'not-installed' || r?.state === 'no-model' || r?.state === 'disabled'} onClick={() => void run('start', () => call('runtime.start'), 'Local model ready')}>
                Start
              </Button>
            )
          }
        >
          {r && (
            <div className="fx-form">
              <KeyValue
                items={[
                  ['State', <Status tone={r.state === 'running' ? 'good' : r.state === 'failed' ? 'critical' : r.state === 'starting' ? 'busy' : 'neutral'}>{r.state}</Status>],
                  ['Model', r.modelId ?? 'none selected'],
                  ['Runtime binary', r.binaryPath ? <span className="mono" style={{ fontSize: 12 }}>{r.binaryPath}</span> : 'not found'],
                  ['Endpoint', r.endpoint ?? '—'],
                ]}
              />
              {r.message && <Callout tone={r.state === 'failed' ? 'critical' : 'info'}>{r.message}</Callout>}
              {r.state === 'failed' && <RuntimeFix problem={r.problem ?? null} modelId={r.modelId} busy={busy} run={run} />}
              {r.state === 'not-installed' && (
                <div className="fx-actions">
                  {downloads['llama-runtime'] && ['downloading', 'verifying'].includes(downloads['llama-runtime'].state) ? (
                    <Status tone="busy">
                      {downloads['llama-runtime'].state === 'verifying' ? 'Installing…' : `Downloading runtime ${downloads['llama-runtime'].totalBytes ? Math.round((downloads['llama-runtime'].receivedBytes / downloads['llama-runtime'].totalBytes) * 100) : 0}%`}
                    </Status>
                  ) : (
                    <Button size="sm" variant="primary" icon="download" onClick={() => void run('rt', () => call('runtime.installRuntime'))}>
                      Install runtime (llama.cpp)
                    </Button>
                  )}
                  {downloads['llama-runtime']?.state === 'failed' && <span className="fx-error-text">{downloads['llama-runtime'].error}</span>}
                  <Button
                    size="sm"
                    onClick={async () => {
                      const p = await pickFile({ kind: 'file', title: 'Locate llama-server' });
                      if (p) await run('bin', () => call('settings.update', { patch: { runtime: { binaryPath: p } } }), 'Runtime path saved');
                    }}
                  >
                    Locate llama-server…
                  </Button>
                  <span className="fx-muted" style={{ fontSize: 12 }}>Release builds bundle it automatically.</span>
                </div>
              )}
            </div>
          )}
        </Card>
        <Card title="Installed models" actions={<Button size="sm" icon="upload" onClick={async () => { const p = await pickFile({ kind: 'file', title: 'Import a GGUF model', filters: [{ name: 'GGUF model', extensions: ['gguf'] }] }); if (p) await run('imp', () => call('runtime.importModel', { path: p }), 'Model imported'); }}>Import .gguf</Button>} flush>
          <Table
            rows={installed.data ?? []}
            rowKey={(m) => m.id}
            empty={<Empty title="No models yet">Download one from the catalog below.</Empty>}
            columns={[
              { key: 'n', header: 'Model', render: (m) => (<div><div className="fx-cell-title">{m.name}</div><div className="fx-cell-sub">{m.source}</div></div>) },
              { key: 's', header: 'Size', className: 'num', render: (m) => formatBytes(m.sizeBytes) },
              {
                key: 'a',
                header: '',
                render: (m) =>
                  m.active && ai?.defaultProvider === 'local' ? (
                    <span className="fx-badge accent">In use</span>
                  ) : (
                    <Button
                      size="sm"
                      disabled={isLocked(locked, 'runtime.modelId') || isLocked(locked, 'ai.defaultProvider')}
                      onClick={() =>
                        void run(
                          'sel',
                          async () => {
                            await call('runtime.selectModel', { modelId: m.id });
                            await call('settings.update', { patch: { ai: { defaultProvider: 'local', defaultModel: '' } } });
                          },
                          r?.state === 'not-installed' ? `${m.name} selected — install the runtime above to run it` : `${m.name} is now the default model`,
                        )
                      }
                    >
                      Use
                    </Button>
                  ),
              },
              {
                key: 'd',
                header: '',
                render: (m) =>
                  !m.active && (
                    <Button size="sm" variant="ghost" icon="trash" aria-label={`Delete ${m.name}`} onClick={async () => { if (await confirm({ title: `Delete ${m.name}?`, body: `Frees ${formatBytes(m.sizeBytes)}.`, danger: true, confirmLabel: 'Delete' })) await run('del', () => call('runtime.deleteModel', { modelId: m.id })); }} />
                  ),
              },
            ]}
          />
        </Card>
      </Grid>
      {ai && <CloudAi providers={ai.providers} defaultProvider={ai.defaultProvider} locked={isLocked(locked, 'ai.providers') || isLocked(locked, 'ai.defaultProvider')} />}
      {ai && <MeshAi providers={ai.providers} defaultProvider={ai.defaultProvider} locked={isLocked(locked, 'ai.providers') || isLocked(locked, 'ai.defaultProvider')} />}
      {ai?.providers.some((p) => p.id === 'ollama' && p.enabled) && <OllamaModels defaultProvider={ai.defaultProvider} defaultModel={ai.defaultModel || (ai.providers.find((p) => p.id === 'ollama')?.defaultModel ?? '')} onUse={(m) => void useModel('ollama', m, m)} locked={isLocked(locked, 'ai.defaultProvider')} busy={busy === 'use'} />}
      <Card title="Model catalog" subtitle="Open-weight models tested with FBRX tool calling. Downloads resume if interrupted and are checksummed.">
        <div className="choice-grid">
          {(catalog.data ?? []).map((m) => {
            const dl = downloads[m.id];
            const active = dl && (dl.state === 'downloading' || dl.state === 'verifying');
            return (
              <div key={m.id} className="choice" style={{ cursor: 'default' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                  <strong>{m.name}</strong>
                  <span className="fx-badge">{m.tier}</span>
                </div>
                <span className="fx-secondary" style={{ fontSize: 12.5 }}>{m.description}</span>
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
                      <Button size="sm" variant="ghost" onClick={() => void call('runtime.cancelDownload', { modelId: m.id })}>Cancel</Button>
                    </div>
                  </div>
                ) : installedIds.has(m.id) ? (
                  <Status tone="good">Installed</Status>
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
      </Card>
      <Card title="Providers" subtitle="Where the agent's intelligence comes from" flush>
        <Table
          rows={providers.data ?? []}
          rowKey={(p) => p.id}
          columns={[
            { key: 'n', header: 'Provider', render: (p) => (<div><div className="fx-cell-title">{p.name}{ai?.defaultProvider === p.id && <span className="fx-badge accent" style={{ marginLeft: 6 }}>default</span>}</div><div className="fx-cell-sub">{p.type === 'mesh' ? 'Another FBRX computer, over FBRX Mesh' : p.type === 'fbrx-cloud' ? 'FBRX’s models in the cloud, with your FBRX account' : `${p.cloud ? 'Cloud' : 'On this machine / network'} · ${p.type}`}</div></div>) },
            { key: 's', header: 'Status', render: (p: ProviderStatus) => (!p.enabled ? <Status tone="neutral">Off</Status> : p.blockedByPolicy ? <Status tone="serious">{p.message}</Status> : p.available ? <Status tone="good">Ready</Status> : <Status tone="warning">{p.message ?? 'Unavailable'}</Status>) },
            { key: 'm', header: 'Model', render: (p) => <span className="mono fx-secondary">{p.defaultModel ?? '—'}</span> },
            {
              key: 'x',
              header: '',
              render: (p) => (
                <div className="fx-actions">
                  {ai?.defaultProvider !== p.id && p.enabled && (
                    <Button size="sm" disabled={isLocked(locked, 'ai.defaultProvider')} onClick={() => void run('def', () => call('settings.update', { patch: { ai: { defaultProvider: p.id, defaultModel: '' } } }), `${p.name} is now the default`)}>
                      Make default
                    </Button>
                  )}
                  <Button size="sm" disabled={isLocked(locked, 'ai.providers')} onClick={() => setEditProvider(settings.data!.settings.ai.providers.find((x) => x.id === p.id)!)}>
                    Configure
                  </Button>
                </div>
              ),
            },
          ]}
        />
      </Card>
      {ai && providers.data && <Fallbacks providers={providers.data} fallbacks={ai.fallbacks} locked={isLocked(locked, 'ai.fallbacks')} />}
      <div>
        <Button
          icon="plus"
          disabled={isLocked(locked, 'ai.providers')}
          onClick={() => setEditProvider({ id: `custom-${Date.now().toString(36)}`, type: 'openai-compatible', name: 'Custom (OpenAI-compatible)', enabled: true, baseUrl: 'http://127.0.0.1:1234/v1', cloud: false })}
        >
          Add OpenAI-compatible endpoint (LM Studio, vLLM, LocalAI…)
        </Button>
      </div>
      {editProvider && settings.data && <ProviderEditor provider={editProvider} all={settings.data.settings.ai.providers} onClose={() => setEditProvider(null)} />}
      {dialog}
    </Page>
  );
}

/**
 * The second and third choice of model: when the one answering fails, the next carries on with the same conversation.
 */
function Fallbacks({ providers, fallbacks, locked }: { providers: ProviderStatus[]; fallbacks: Array<{ providerId: string; model: string }>; locked: boolean }) {
  const { run, busy } = useAction();
  const backups = useCore('learning.backups', undefined, ['learning.changed', 'settings.changed']);
  const learning = useCore('learning.status', undefined, ['learning.changed']).data;
  const empty = { providerId: '', model: '' };
  const [rows, setRows] = useState(() => [fallbacks[0] ?? empty, fallbacks[1] ?? empty]);
  // Saved somewhere else (another window, FBRX Command): the card follows.
  const savedKey = JSON.stringify(fallbacks);
  useEffect(() => setRows([fallbacks[0] ?? empty, fallbacks[1] ?? empty]), [savedKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const options = [{ value: '', label: 'None' }, ...providers.filter((p) => p.enabled).map((p) => ({ value: p.id, label: `${p.name}${p.cloud ? ' (cloud)' : ''}` }))];
  const set = (i: number, v: Partial<(typeof rows)[number]>) => setRows(rows.map((r, j) => (j === i ? { ...r, ...v } : r)));
  const changed = JSON.stringify(rows.filter((r) => r.providerId)) !== JSON.stringify(fallbacks);
  return (
    <Card
      title="If the model fails"
      subtitle="When the model answering stops working (out of credits, overloaded, down, or the connection drops in the middle of an answer), the next one here carries on with the same conversation: your request, every reply and every result so far. An offline chat skips cloud models. Each choice practises taking over once it is saved."
    >
      <div className="fx-form">
        {['Second choice', 'Third choice'].map((label, i) => {
          // How the saved choice did when it practised taking over (once it is saved, it practises by itself).
          const saved = fallbacks[i] && fallbacks[i]!.providerId === rows[i]!.providerId && fallbacks[i]!.model === rows[i]!.model ? backups.data?.[i] : undefined;
          const check = saved?.check ?? null;
          const practising = learning?.state === 'learning' && learning.reason === 'backup' && learning.agent?.key === saved?.key;
          return (
            <div key={label}>
              <div className="fx-row">
                <Field label={label}>
                  <Select value={rows[i]!.providerId} disabled={locked} options={options} onChange={(e) => set(i, { providerId: e.target.value, model: '' })} />
                </Field>
                {rows[i]!.providerId ? (
                  <Field label="Model">
                    <ModelPicker providerId={rows[i]!.providerId} value={rows[i]!.model} onChange={(m) => set(i, { model: m })} defaultLabel="Its own model" ariaLabel={`${label} model`} />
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
        <div className="fx-actions">
          <Button variant="primary" disabled={locked || !changed} loading={busy === 'fallbacks'} onClick={() => void run('fallbacks', () => call('settings.update', { patch: { ai: { fallbacks: rows.filter((r) => r.providerId) } } }), 'Saved')}>
            Save
          </Button>
        </div>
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
  const save = () =>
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
      title={isNew ? 'Add provider' : `Configure ${provider.name}`}
      onClose={onClose}
      footer={
        <>
          {!isNew && !['local', 'ollama', 'anthropic', 'openai'].includes(p.id) && (
            <Button variant="danger" style={{ marginRight: 'auto' }} onClick={() => void run('d', () => call('settings.update', { patch: { ai: { providers: all.filter((x) => x.id !== p.id) } } }).then(onClose))}>
              Remove
            </Button>
          )}
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={busy === 's'} onClick={() => void save()}>
            Save
          </Button>
        </>
      }
    >
      <div className="fx-form">
        <Toggle checked={p.enabled} onChange={(v) => setP({ ...p, enabled: v })} label="Enabled" />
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
        {p.cloud && <Callout tone="info">Requests to cloud providers leave this machine. Your organization can disable cloud AI in the governance policy. <a href="#/governance" onClick={() => navigate('governance')}>Policy</a></Callout>}
      </div>
    </Modal>
  );
}

/**
 * FBRX Cloud AI, with the FBRX account signed in here: the month's tokens, using it for chats, and promo codes. Shown
 * when the account's FBRX Command offers it, and not on a learner's computer.
 */
function CloudAi({ providers, defaultProvider, locked }: { providers: ProviderConfig[]; defaultProvider: string; locked: boolean }) {
  const account = useAccount();
  const license = useCore('license.status', undefined, ['license.changed']).data;
  const { usage, reload } = useCloudAi(!!account?.signedIn);
  const { run, busy } = useAction();
  if (!usage || license?.ceilingReason === 'learner') return null;
  const provider = providers.find((p) => p.type === 'fbrx-cloud');
  const use = () =>
    run(
      'cloud',
      async () => {
        const id = provider?.id ?? 'fbrx-cloud';
        const next = provider ? providers.map((p) => (p.id === id ? { ...p, enabled: true } : p)) : [...providers, { id, type: 'fbrx-cloud' as const, name: 'FBRX Cloud AI', enabled: true, cloud: true }];
        await call('settings.update', { patch: { ai: { providers: next, defaultProvider: id, defaultModel: '' } } });
      },
      'FBRX Cloud AI answers your chats now',
    );
  return (
    <Card
      title="FBRX Cloud AI"
      subtitle="FBRX’s bigger models in the cloud, with your FBRX account. FBRX counts the tokens and keeps nothing of what is said; as with any cloud AI, only your general memory goes along."
      actions={
        provider?.id === defaultProvider && provider.enabled ? (
          <span className="fx-badge accent">In use</span>
        ) : (
          <Button size="sm" variant="primary" disabled={locked || !!usage.message} loading={busy === 'cloud'} onClick={() => void use()}>
            Use for chats
          </Button>
        )
      }
    >
      <KeyValue
        items={[
          ['This month', usage.allowance ? `${formatTokens(usage.used)} of ${formatTokens(usage.allowance)} tokens` : 'No monthly tokens with your edition'],
          ['Extra tokens', usage.credit ? `${formatTokens(usage.credit)} (used once the month’s run out)` : 'None'],
          ['Renews', formatDay(usage.renewsAt)],
        ]}
      />
      {usage.allowance > 0 && (
        <div style={{ marginTop: 10 }}>
          <Meter value={usage.used} max={usage.allowance} label="FBRX Cloud AI tokens used this month" />
        </div>
      )}
      {usage.message && <Status tone="warning">{usage.message}</Status>}
      <div style={{ marginTop: 14 }}>
        <Field label="Have a promo code?">
          <PromoCode onUsed={reload} />
        </Field>
      </div>
    </Card>
  );
}

/**
 * Paired computers that lend the AI they run themselves (an FBRX Server's bigger model): the agent here thinks with it
 * and keeps its tools, memory and approvals on this computer. Through FBRX VPN it works away from home too.
 */
function MeshAi({ providers, defaultProvider, locked }: { providers: ProviderConfig[]; defaultProvider: string; locked: boolean }) {
  const helpers = useCore('mesh.assist.helpers', undefined, ['mesh.changed']);
  const { run, busy } = useAction();
  const lenders = (helpers.data ?? []).filter((h) => h.ai.ready && h.ai.local && h.accepts !== 'off');
  if (!lenders.length) return null;
  const providerFor = (h: AssistOffer) => providers.find((p) => p.type === 'mesh' && p.peer === h.deviceId);
  const use = (h: AssistOffer) =>
    run(
      h.deviceId,
      async () => {
        const existing = providerFor(h);
        const id = existing?.id ?? `mesh-${h.deviceId.toLowerCase().replace(/[^a-z0-9]/g, '').slice(-12)}`;
        const next = existing ? providers : [...providers, { id, type: 'mesh' as const, name: `${h.name}'s AI`, enabled: true, cloud: false, peer: h.deviceId }];
        await call('settings.update', { patch: { ai: { providers: next, defaultProvider: id, defaultModel: '' } } });
      },
      `${h.name}'s AI answers your chats now`,
    );
  return (
    <Card title="Your other computers’ AI" subtitle="Think with a bigger AI on your FBRX Server: your chats, tools and memory stay here, and only the thinking happens there. Away from home, connect FBRX VPN first." flush>
      <Table
        rows={lenders}
        rowKey={(h) => h.deviceId}
        columns={[
          { key: 'n', header: 'Computer', render: (h) => (<div><div className="fx-cell-title">{h.name}</div><div className="fx-cell-sub">{h.roles.includes('ai') ? 'FBRX Server · AI role' : 'Paired computer'}{h.accepts === 'ask' ? ' · asks its person the first time' : ''}</div></div>) },
          { key: 'm', header: 'Its AI', render: (h) => <span className="mono fx-secondary">{h.ai.model ?? h.ai.provider ?? '—'}</span> },
          {
            key: 'a',
            header: '',
            render: (h) =>
              providerFor(h)?.id === defaultProvider ? (
                <span className="fx-badge accent">In use</span>
              ) : (
                <Button size="sm" disabled={locked} loading={busy === h.deviceId} onClick={() => void use(h)}>
                  Use for chats
                </Button>
              ),
          },
        ]}
      />
    </Card>
  );
}

/** Models Ollama has already downloaded on this computer, each one a click away from being the default. */
function OllamaModels({ defaultProvider, defaultModel, onUse, locked, busy }: { defaultProvider: string; defaultModel: string; onUse: (model: string) => void; locked: boolean; busy: boolean }) {
  const { models, error, reload } = useModels('ollama');
  const { run, busy: starting } = useAction();
  const notRunning = !!models?.some((m) => m.unavailable) || !!error;
  const effective = defaultModel || models?.find((m) => !m.unavailable)?.id;
  return (
    <Card
      title="Ollama models"
      subtitle="Models already downloaded with Ollama on this computer"
      actions={
        <>
          {notRunning && (
            <Button size="sm" variant="primary" icon="play" loading={starting === 'start'} onClick={() => void run('start', () => call('aicoord.launch', { appId: 'ollama' }), 'Starting Ollama…').then(() => setTimeout(reload, 2500))}>
              Start Ollama
            </Button>
          )}
          <Button size="sm" variant="ghost" icon="refresh" aria-label="Look for Ollama models again" onClick={reload} />
        </>
      }
      flush
    >
      <Table
        rows={models ?? []}
        rowKey={(m) => m.id}
        empty={
          error ? (
            <Empty title="Ollama is not running">Start it with the button above, or install it from ollama.com. ({error})</Empty>
          ) : models ? (
            <Empty title="No Ollama models yet">Download one in a terminal, for example: ollama pull qwen2.5:7b</Empty>
          ) : (
            <Empty title="Looking for Ollama models…" />
          )
        }
        columns={[
          { key: 'n', header: 'Model', render: (m) => (<div><div className="fx-cell-title mono">{m.id}</div><div className="fx-cell-sub">{m.details ?? (m.unavailable ? 'Found in the Ollama model folder' : '')}</div></div>) },
          { key: 's', header: 'Size', className: 'num', render: (m) => (m.sizeBytes ? formatBytes(m.sizeBytes) : '—') },
          {
            key: 'a',
            header: '',
            render: (m) =>
              defaultProvider === 'ollama' && effective === m.id ? (
                <span className="fx-badge accent">In use</span>
              ) : (
                <Button size="sm" disabled={locked} loading={busy} title={m.unavailable ? 'Start Ollama to chat with this model' : undefined} onClick={() => onUse(m.id)}>
                  Use
                </Button>
              ),
          },
        ]}
      />
    </Card>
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

/** Where new chats run (this computer or an FBRX Server) and the agents behind them (Fabrix's own, Hermes Agent). */
function ChatAnswerers() {
  const settings = useCore('settings.get', undefined, ['settings.changed']);
  const ultra = useAtLeast('ultra');
  const s = settings.data?.settings;
  if (!s) return null;
  const locked = settings.data?.locked ?? [];
  const L = (path: string) => isLocked(locked, path);
  const patch = (p: unknown) => call('settings.update', { patch: p as never });
  return (
    <>
      <WhereChatsRun agentName={s.ai.agentName} server={s.ai.server ?? null} locked={L('ai.server')} onChange={(server) => void patch({ ai: { server } })} />
      <AgentsForTheChat
        server={s.ai.server ?? null}
        agentName={s.ai.agentName}
        agents={s.ai.agents}
        locked={L('ai.agents')}
        ultra={ultra}
        newChatsOffline={s.ai.newChatsOffline}
        onStartOnline={L('ai.newChatsOffline') ? null : () => void patch({ ai: { newChatsOffline: false } })}
        onChange={async (agents) => void (await patch({ ai: { agents } }))}
      />
    </>
  );
}
