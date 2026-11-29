import { useState } from 'react';
import { AGENT_SLOTS, type AgentConnection } from '@fbrx/shared';
import { Button, Callout, Card, Field, Input, Select, Status } from '@fbrx/ui';
import { useCore } from '../hooks';

type Choice = 'fbrx' | 'hermes' | 'none';

const label = (agentName: string, k: Choice) => (k === 'fbrx' ? `${agentName}'s own agent (the models in AI models)` : k === 'hermes' ? 'Hermes Agent (on this computer)' : 'None');

/**
 * Settings → Agent → Agents for the chat: who answers in the chat, primary, secondary and tertiary. The chat looks the
 * same whichever answers; when one cannot (not there, or it fails), the next carries on with the same message.
 */
export function AgentsForTheChat({ agentName, agents, locked, ultra, newChatsOffline, onStartOnline, onChange }: { agentName: string; agents: AgentConnection[]; locked: boolean; ultra: boolean; newChatsOffline: boolean; onStartOnline: (() => void) | null; onChange: (next: AgentConnection[]) => Promise<void> }) {
  const status = useCore('ai.hermes.status', undefined, [], 60_000);
  const [profile, setProfile] = useState<string | null>(null);
  const [model, setModel] = useState<string | null>(null);
  const hermes = agents.find((a): a is Extract<AgentConnection, { kind: 'hermes' }> => a.kind === 'hermes');
  const slots: Choice[] = [0, 1, 2].map((i) => agents[i]?.kind ?? 'none');
  const set = (i: number, k: Choice) => {
    const next: Choice[] = [...slots];
    next[i] = k;
    // Each agent once; the order closes up, and someone always answers.
    const kinds = next.filter((x, j): x is Exclude<Choice, 'none'> => x !== 'none' && next.indexOf(x) === j);
    const list: AgentConnection[] = (kinds.length ? kinds : ['fbrx']).map((x) => (x === 'hermes' ? { kind: 'hermes', ...(hermes?.profile ? { profile: hermes.profile } : {}), ...(hermes?.model ? { model: hermes.model } : {}) } : { kind: 'fbrx' }));
    void onChange(list);
  };
  const saveHermes = (p: { profile?: string; model?: string }) =>
    void onChange(agents.map((a) => (a.kind === 'hermes' ? { kind: 'hermes', ...(p.profile !== undefined ? (p.profile ? { profile: p.profile } : {}) : a.profile ? { profile: a.profile } : {}), ...(p.model !== undefined ? (p.model ? { model: p.model } : {}) : a.model ? { model: a.model } : {}) } : a)));
  const s = status.data;
  return (
    <Card title="Agents for the chat" subtitle={`Who answers when you chat with ${agentName}. The chat looks the same whichever does; when the first cannot answer, the next carries on with the same message.`}>
      <div className="fx-form">
        {AGENT_SLOTS.map((slot, i) => (
          <Field key={slot} label={slot}>
            <Select
              value={slots[i]}
              disabled={locked || (i > 0 && slots[i - 1] === 'none')}
              onChange={(e) => set(i, e.target.value as Choice)}
              options={(['fbrx', 'hermes', 'none'] as const).filter((k) => (i === 0 ? k !== 'none' : true)).filter((k) => k !== 'hermes' || ultra || slots[i] === 'hermes').map((k) => ({ value: k, label: label(agentName, k) }))}
            />
          </Field>
        ))}
        {!ultra && <p className="fx-muted" style={{ margin: 0, fontSize: 12.5 }}>Hermes Agent behind the chat comes with Ultra.</p>}
        {hermes && (
          <>
            {s && !s.found ? (
              <Callout tone="warning" title="Hermes Agent is not on this computer">
                {s.error} Install it, or the next agent answers in its place.
              </Callout>
            ) : s?.error ? (
              <Callout tone="warning" title="Hermes Agent does not start">
                {s.error}
              </Callout>
            ) : s ? (
              <div className="fx-muted" style={{ fontSize: 12.5 }}>
                <Status tone="good">Found</Status> {s.version ?? 'Hermes Agent'} · <span className="mono">{s.path}</span>
              </div>
            ) : null}
            {newChatsOffline && (
              <Callout
                tone="info"
                title="New chats start offline"
                actions={
                  onStartOnline && (
                    <Button size="sm" onClick={onStartOnline}>
                      Start new chats online
                    </Button>
                  )
                }
              >
                An offline chat stays with {agentName}’s own agent: Hermes Agent may use the internet, and an offline chat never does. Put a chat online for Hermes to answer it, or start new chats online.
              </Callout>
            )}
            <Field label="Hermes profile" help="Empty: its default profile (hermes profile list shows the others).">
              <Input
                value={profile ?? hermes.profile ?? ''}
                disabled={locked}
                placeholder="default"
                maxLength={64}
                onChange={(e) => setProfile(e.target.value)}
                onBlur={() => profile !== null && profile.trim() !== (hermes.profile ?? '') && (saveHermes({ profile: profile.trim() }), setProfile(null))}
              />
            </Field>
            <Field label="Hermes model" help="Empty: the model Hermes Agent is set up with.">
              <Input value={model ?? hermes.model ?? ''} disabled={locked} placeholder="Its own" maxLength={200} onChange={(e) => setModel(e.target.value)} onBlur={() => model !== null && model.trim() !== (hermes.model ?? '') && (saveHermes({ model: model.trim() }), setModel(null))} />
            </Field>
            <p className="fx-muted" style={{ margin: 0, fontSize: 12.5 }}>
              Hermes Agent works under its own settings: its model, its tools and when it asks before running a command (in ~/.hermes). What it does with FBRX OS's tools goes through {agentName}'s checks and approvals, as always. It answers your chats here; automations, other computers and anything narrowed to answers only stay with {agentName}'s own agent.
            </p>
          </>
        )}
      </div>
    </Card>
  );
}
