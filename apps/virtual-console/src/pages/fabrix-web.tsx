import { useEffect, useState } from 'react';
import type { FabrixWebStatus } from '@fbrx/shared';
import { Button, Callout, CopyText, Field, Input, Modal, Spinner, Table, Toggle, timeAgo, useAction } from '@fbrx/ui';
import { api } from '../api';
import { useApp, usePoll, useRoute } from '../state';

/**
 * Fabrix on your network, from the console's Fabrix page: where phones and tablets open the page (a QR code for the
 * camera), who may sign in, and for administrators turning it on, its port, the gate's networks and the signed-in
 * devices.
 */
export function FabrixWebPanel({ name, onClose }: { name: string; onClose: () => void }) {
  const app = useApp();
  const [, go] = useRoute();
  const admin = app.can('admin');
  const st = usePoll<FabrixWebStatus>('/v1/fabrix-web', 5000);
  const { run, busy } = useAction();
  const [port, setPort] = useState('');
  const s = st.data;
  useEffect(() => {
    if (s && !port) setPort(String(s.port));
  }, [s, port]);
  const save = (patch: Partial<Pick<FabrixWebStatus, 'enabled' | 'port'>>, done: string) => void run('save', () => api('PUT', '/v1/fabrix-web', patch), done).then(() => st.reload());

  return (
    <Modal title={`${name} on your network`} description={`${name} on phones and tablets: a page of its own on this server, for everyone in Directory who may use ${name}.`} onClose={onClose} wide>
      {!s ? (
        <Spinner />
      ) : (
        <div className="vt-stack">
          {!s.ai.installed && <Callout tone="warning">This server has no AI yet (the ai role): the page signs people in, and tells them so.</Callout>}
          {admin && (
            <Toggle
              checked={s.enabled}
              disabled={busy === 'save'}
              onChange={(enabled) => save({ enabled }, enabled ? `${name} is on your network` : `${name} is off your network`)}
              label={s.enabled ? (s.listening ? `On, at port ${s.port}` : 'On, but not answering') : 'Off'}
            />
          )}
          {s.error && <Callout tone="critical">{s.error}</Callout>}
          {s.enabled && s.listening ? (
            <div className="vt-fabrix-web">
              {s.qr && <img className="vt-fabrix-web-qr" src={s.qr} alt={`QR code for ${s.urls[0]}`} width={180} height={180} />}
              <div className="vt-stack">
                <span className="fx-secondary">Open it on a phone or tablet in your network (point the camera at the code):</span>
                {s.urls.slice(0, 4).map((u) => (
                  <CopyText key={u} value={u} />
                ))}
                <span className="fx-muted">
                  {s.people} {s.people === 1 ? 'person' : 'people'} may sign in: everyone in Directory with {name} on, with their own account.{' '}
                  <Button size="sm" variant="ghost" onClick={() => (onClose(), go('directory'))}>
                    Open Directory
                  </Button>
                </span>
              </div>
            </div>
          ) : (
            !s.enabled && <p className="fx-secondary">When it is on, people open {name} in their phone's browser and sign in with their account from Directory. Each has their own chats; {name} does for each what they may do in this console, and only answers for everyone else.</p>
          )}
          {s.enabled && s.selfSigned && (
            <Callout tone="info" title="Phones warn the first time">
              This server's certificate is its own, so a phone asks once whether to trust it. Tap through the warning (on an iPhone: Show Details, then visit this website), or give the server a certificate your devices already trust.
            </Callout>
          )}
          {s.enabled && s.gate && (s.gate.closed.length > 0 || !s.gate.named) && (
            <Callout
              tone="warning"
              title={s.gate.pending ? 'Waiting for a commit on the gate' : 'Your networks cannot reach it yet'}
              actions={
                admin &&
                (s.gate.pending ? (
                  <Button size="sm" onClick={() => (onClose(), go('gate-changes'))}>
                    Review and commit
                  </Button>
                ) : (
                  <Button size="sm" variant="primary" loading={busy === 'gate'} onClick={() => void run('gate', () => api('POST', '/v1/fabrix-web/gate'), 'Added to the gate’s changes').then(() => st.reload())}>
                    Let them reach it
                  </Button>
                ))
              }
            >
              {s.gate.pending
                ? `The firewall rules and the name ${s.name} are in the gate's changes: commit them (with What If) and phones reach it.`
                : `This gate lets in nothing it has no rule for. Let them reach it adds a rule for each network${s.gate.closed.length ? ` (${s.gate.closed.join(', ')})` : ''} and the name ${s.name}, to the gate's changes for you to commit.`}
            </Callout>
          )}
          {admin && (
            <Field label="Port" help="443 lets phones leave the port out of the address. The console keeps its own.">
              <div className="fx-row" style={{ gap: 8 }}>
                <Input className="mono" inputMode="numeric" value={port} onChange={(e) => setPort(e.target.value.replace(/\D/g, ''))} style={{ width: 110 }} />
                <Button size="sm" disabled={!port || Number(port) === s.port} loading={busy === 'save'} onClick={() => save({ port: Number(port) }, `${name} is at port ${port}`)}>
                  Change
                </Button>
              </div>
            </Field>
          )}
          {admin && s.sessions.length > 0 && (
            <Table
              rows={s.sessions}
              rowKey={(r) => r.id}
              columns={[
                { key: 'w', header: 'Signed in', render: (r) => <strong>{r.username}</strong> },
                { key: 'd', header: 'Device', render: (r) => r.device },
                { key: 'l', header: 'Last seen', render: (r) => <span title={r.ip ?? undefined}>{timeAgo(r.lastSeenAt)}</span> },
                {
                  key: 'x',
                  header: '',
                  render: (r) => (
                    <Button size="sm" variant="ghost" loading={busy === r.id} onClick={() => void run(r.id, () => api('DELETE', `/v1/fabrix-web/sessions/${r.id}`), `${r.username} is signed out there`).then(() => st.reload())}>
                      Sign out
                    </Button>
                  ),
                },
              ]}
            />
          )}
        </div>
      )}
    </Modal>
  );
}
