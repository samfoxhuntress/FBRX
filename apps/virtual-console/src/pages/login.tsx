import { useState, type FormEvent, type ReactNode } from 'react';
import { directoryUserProblem } from '@fbrx/shared';
import { Button, Callout, Card, FbrxMark, Field, Input } from '@fbrx/ui';
import { api, session } from '../api';

function Centered({ children }: { children: ReactNode }) {
  return (
    <div style={{ minHeight: '100%', display: 'grid', placeItems: 'center', padding: 16 }}>
      <div style={{ width: 'min(440px, 100%)' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 18 }}>
          <FbrxMark className="fx-brand-mark" size={34} />
          <div>
            <div className="fx-brand-name">FBRX Virtual</div>
            <div className="fx-brand-sub">The hypervisor of FBRX Server</div>
          </div>
        </div>
        {children}
      </div>
    </div>
  );
}

export function LoginPage({ onLogin }: { onLogin: () => void }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ token: string }>('POST', '/v1/auth/login', { username, password });
      session.token = r.token;
      onLogin();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Centered>
      <Card title="Sign in">
        <form className="fx-form" onSubmit={submit}>
          <Field label="Username">
            <Input autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} autoFocus />
          </Field>
          <Field label="Password">
            <Input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
          </Field>
          {error && <Callout tone="critical">{error}</Callout>}
          <Button variant="primary" type="submit" loading={busy} disabled={!username || !password}>
            Sign in
          </Button>
        </form>
      </Card>
    </Centered>
  );
}

export function SetupPage({ onDone }: { onDone: () => void }) {
  const [setupToken, setToken] = useState('');
  const [username, setUsername] = useState('');
  // Everyone's one account is in the directory: the first one too, so its name follows the directory's rules.
  const name_ = username.trim().toLowerCase();
  const nameProblem = name_ ? directoryUserProblem(name_) : null;
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (password !== again) return setError('The passwords do not match');
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ token: string }>('POST', '/v1/setup', { setupToken: setupToken.trim(), username: name_, name, password });
      session.token = r.token;
      onDone();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Centered>
      <Card title="Set up this server" subtitle="Make your account: the first person in this server's directory, and its first administrator.">
        <form className="fx-form" onSubmit={submit}>
          <Field label="Setup code" help="Shown on the FBRX Server screen and in the service log (journalctl -u fbrx-virtual).">
            <Input value={setupToken} onChange={(e) => setToken(e.target.value)} autoFocus className="mono" />
          </Field>
          <Field label="Account name" error={nameProblem ?? undefined} help="What you type to sign in: small letters, numbers, - or _ (up to 20).">
            <Input autoComplete="username" value={username} maxLength={20} placeholder="sam" onChange={(e) => setUsername(e.target.value)} />
          </Field>
          <Field label="Your name">
            <Input value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label="Password" help="At least 10 characters.">
            <Input type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
          </Field>
          <Field label="Password again">
            <Input type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} />
          </Field>
          {error && <Callout tone="critical">{error}</Callout>}
          <Button variant="primary" type="submit" loading={busy} disabled={!setupToken || !name_ || !!nameProblem || password.length < 10}>
            Create my account
          </Button>
        </form>
      </Card>
    </Centered>
  );
}
