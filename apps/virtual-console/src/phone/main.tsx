import { StrictMode, useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { createRoot } from 'react-dom/client';
import '@fbrx/ui/styles.css';
import './phone.css';
import type { FabrixWebChat, FabrixWebHello, FabrixWebMessage, FabrixWebPerson, FabrixWebThread } from '@fbrx/shared';
import { FbrxMark, Icon, Markdown, Spinner, timeAgo } from '@fbrx/ui';

/**
 * Fabrix on your network: FBRX Server's Fabrix page, made for a phone held in one hand. Sign in with your one account,
 * then chat; the list of your chats slides in from the side.
 */

class Failed extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, { method, headers: body !== undefined ? { 'content-type': 'application/json' } : {}, body: body !== undefined ? JSON.stringify(body) : undefined, credentials: 'same-origin' });
  const json = await res.json().catch(() => null);
  if (!res.ok) throw new Failed(res.status, json?.error?.message ?? `Something went wrong (${res.status})`);
  return json as T;
}

/** Things to ask, for an empty chat: about the server for the people who run it, everyday help for everyone else. */
const IDEAS = {
  all: ['How is the server doing?', 'Which virtual machines are running?', 'Is anything on the network down?', 'What changed on the server today?'],
  answers: ['Help me write a short email', 'How do I connect to the office Wi-Fi?', 'Explain this error message', 'Summarize a long text for me'],
};

const readFile = (f: File) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1] ?? '');
    r.onerror = () => reject(r.error);
    r.readAsDataURL(f);
  });

function SignIn({ hello, onIn }: { hello: FabrixWebHello; onIn: (me: FabrixWebPerson) => void }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      onIn((await call<{ me: FabrixWebPerson }>('POST', '/api/sign-in', { username: username.trim(), password })).me);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <main className="fp-signin">
      <div className="fp-signin-card">
        <FbrxMark size={56} tile />
        <h1>{hello.name}</h1>
        <p className="fp-muted">on {hello.server}</p>
        <form onSubmit={submit}>
          <label>
            <span>Your account</span>
            <input autoComplete="username" autoCapitalize="none" autoCorrect="off" spellCheck={false} value={username} onChange={(e) => setUsername(e.target.value)} required />
          </label>
          <label>
            <span>Password</span>
            <input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
          </label>
          {error && (
            <p className="fp-error" role="alert">
              {error}
            </p>
          )}
          <button className="fp-primary" disabled={busy || !username || !password}>
            {busy ? <Spinner /> : 'Sign in'}
          </button>
        </form>
        <p className="fp-muted fp-small">The account you have in your organization’s FBRX directory.</p>
      </div>
    </main>
  );
}

function Steps({ m }: { m: FabrixWebMessage }) {
  if (!m.steps.length) return null;
  return (
    <div className="fp-steps">
      {m.steps.map((s, i) => (
        <span key={i} className={`fp-step ${s.status}`}>
          {s.name}
        </span>
      ))}
    </div>
  );
}

/** One chat: its messages, the answer being written, what waits for a yes, and the box to write in. */
function Chat({ id, me, hello, onStarted }: { id: string | null; me: FabrixWebPerson; hello: FabrixWebHello; onStarted: (id: string) => void }) {
  const [thread, setThread] = useState<FabrixWebThread | null>(null);
  const [text, setText] = useState('');
  const [files, setFiles] = useState<Array<{ id: string; name: string }>>([]);
  const [reading, setReading] = useState(false);
  const [online, setOnline] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    if (!id) return setThread(null);
    try {
      setThread(await call<FabrixWebThread>('GET', `/api/chats/${id}`));
    } catch (e) {
      setError((e as Error).message);
    }
  }, [id]);
  useEffect(() => {
    setThread(null);
    void load();
  }, [load]);
  // While it works, the answer is followed closely; otherwise not at all.
  const live = thread?.run ?? null;
  useEffect(() => {
    if (!live) return;
    const t = setInterval(() => void load(), 800);
    return () => clearInterval(t);
  }, [live, load]);
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' });
  }, [thread?.messages.length, live?.reply.length, live?.step]);

  const send = async () => {
    const message = text.trim();
    if ((!message && !files.length) || busy || live || reading) return;
    setBusy(true);
    setError(null);
    try {
      const r = await call<{ conversationId: string }>('POST', '/api/chats', { message, ...(id ? { conversationId: id } : { online }), ...(files.length ? { attachments: files.map((f) => f.id) } : {}) });
      setText('');
      setFiles([]);
      if (box.current) box.current.style.height = '';
      if (r.conversationId !== id) onStarted(r.conversationId);
      else await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const attach = async (list: FileList | null) => {
    if (!list?.length) return;
    setReading(true);
    setError(null);
    try {
      for (const f of [...list].slice(0, 10 - files.length)) {
        if (f.size > 12 * 1024 * 1024) throw new Error(`${f.name} is larger than 12 MB`);
        const added = await call<{ id: string; name: string }>('POST', '/api/attachments', { name: f.name, data: await readFile(f), mime: f.type || undefined });
        setFiles((x) => [...x, added]);
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setReading(false);
    }
  };
  const answer = async (question: string, yes: boolean) => {
    try {
      await call('POST', `/api/chats/${id}/answer`, { question, yes });
      await load();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const messages = thread?.messages ?? [];
  return (
    <>
      <div className="fp-messages">
        {!id ? (
          <div className="fp-hello">
            <FbrxMark size={44} tile />
            <h2>Ask {hello.name}</h2>
            <p className="fp-muted">
              {me.access === 'all'
                ? `It works on ${hello.server} as it does in the console: it looks things up freely and ${me.approves ? 'asks you' : 'asks an administrator'} before it changes anything.`
                : 'It answers questions and helps with writing and everyday problems. It does not change anything on the server.'}
            </p>
            <div className="fp-ideas">
              {IDEAS[me.access].map((i) => (
                <button key={i} onClick={() => setText(i)}>
                  {i}
                </button>
              ))}
            </div>
          </div>
        ) : !thread ? (
          <div className="fp-center">
            <Spinner />
          </div>
        ) : (
          messages.map((m) =>
            m.role === 'user' ? (
              <div key={m.id} className="fp-msg user">
                {m.files.length > 0 && <div className="fp-files">{m.files.map((f) => <span key={f}>{f}</span>)}</div>}
                {m.text}
              </div>
            ) : (
              <div key={m.id} className="fp-msg">
                <Steps m={m} />
                {m.text && <Markdown text={m.text} />}
              </div>
            ),
          )
        )}
        {live && (
          <div className="fp-msg">
            <div className="fp-working">
              <Spinner /> {live.step ?? 'Thinking'}
            </div>
            {live.reply && <Markdown text={live.reply} />}
          </div>
        )}
        {thread?.waiting.map((q) => (
          <div key={q.id} className="fp-question">
            <div>
              <span className="fp-risk">{q.risk}</span> <strong>{q.title}</strong>
            </div>
            {q.detail && <pre className="fp-detail">{q.detail}</pre>}
            <p className="fp-muted">{q.reason}</p>
            {me.approves ? (
              <div className="fp-row">
                <button className="fp-primary" onClick={() => void answer(q.id, true)}>
                  Yes, go ahead
                </button>
                <button className="fp-secondary" onClick={() => void answer(q.id, false)}>
                  No
                </button>
              </div>
            ) : (
              <p className="fp-muted fp-small">An administrator answers this one.</p>
            )}
          </div>
        ))}
        {error && (
          <p className="fp-error" role="alert">
            {error}
          </p>
        )}
        <div ref={end} />
      </div>
      <div className="fp-composer">
        {files.length > 0 && (
          <div className="fp-files">
            {files.map((f) => (
              <span key={f.id}>
                {f.name}
                <button aria-label={`Remove ${f.name}`} onClick={() => setFiles((x) => x.filter((y) => y.id !== f.id))}>
                  <Icon name="x" size={12} />
                </button>
              </span>
            ))}
          </div>
        )}
        {!id && me.access === 'all' && (
          <label className="fp-online">
            <input type="checkbox" checked={online} onChange={(e) => setOnline(e.target.checked)} /> May use the internet
          </label>
        )}
        <div className="fp-compose-row">
          <input ref={picker} type="file" accept="image/*,.pdf,.txt,.md,.csv,.log,.json,.docx,.xlsx" multiple hidden onChange={(e) => void attach(e.target.files).then(() => (e.target.value = ''))} />
          <button className="fp-icon" aria-label="Attach a picture or a file" disabled={reading || files.length >= 10} onClick={() => picker.current?.click()}>
            {reading ? <Spinner /> : <Icon name="paperclip" size={20} />}
          </button>
          <textarea
            ref={box}
            rows={1}
            value={text}
            maxLength={20000}
            placeholder={`Ask ${hello.name}…`}
            onChange={(e) => {
              setText(e.target.value);
              e.target.style.height = 'auto';
              e.target.style.height = `${Math.min(e.target.scrollHeight, 160)}px`;
            }}
            onKeyDown={(e) => {
              // A keyboard on a computer or tablet: Enter sends, Shift+Enter is a new line. A phone's return key adds lines.
              if (e.key === 'Enter' && !e.shiftKey && !('ontouchstart' in window)) {
                e.preventDefault();
                void send();
              }
            }}
          />
          {live ? (
            <button className="fp-icon fp-send" aria-label="Stop" onClick={() => void call('POST', `/api/chats/${id}/stop`).then(load)}>
              <Icon name="stop" size={18} />
            </button>
          ) : (
            <button className="fp-icon fp-send" aria-label="Send" disabled={busy || reading || (!text.trim() && !files.length)} onClick={() => void send()}>
              {busy ? <Spinner /> : <Icon name="send" size={18} />}
            </button>
          )}
        </div>
      </div>
    </>
  );
}

function App() {
  const [hello, setHello] = useState<FabrixWebHello | null>(null);
  const [me, setMe] = useState<FabrixWebPerson | null>(null);
  const [chats, setChats] = useState<FabrixWebChat[]>([]);
  const [open, setOpen] = useState<string | null>(() => new URLSearchParams(location.hash.slice(1)).get('chat'));
  const [drawer, setDrawer] = useState(false);
  const [down, setDown] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const h = await call<FabrixWebHello>('GET', '/api/hello');
      setHello(h);
      setMe(h.me);
      setDown(null);
    } catch (e) {
      setDown((e as Error).message);
    }
  }, []);
  useEffect(() => void refresh(), [refresh]);
  const loadChats = useCallback(async () => {
    try {
      setChats((await call<{ chats: FabrixWebChat[] }>('GET', '/api/chats')).chats);
    } catch (e) {
      if (e instanceof Failed && e.status === 401) setMe(null);
    }
  }, []);
  useEffect(() => {
    if (me) void loadChats();
  }, [me, loadChats]);
  useEffect(() => {
    history.replaceState(null, '', open ? `#chat=${open}` : location.pathname);
  }, [open]);

  if (!hello)
    return <main className="fp-center fp-full">{down ? <p className="fp-error">{down}</p> : <Spinner />}</main>;
  if (!me) return <SignIn hello={hello} onIn={(m) => setMe(m)} />;
  const title = open ? (chats.find((c) => c.id === open)?.title ?? hello.name) : hello.name;
  return (
    <div className="fp-app">
      <header className="fp-bar">
        <button className="fp-icon" aria-label="Your chats" onClick={() => (setDrawer(true), void loadChats())}>
          <Icon name="menu" size={20} />
        </button>
        <h1>{title}</h1>
        <button className="fp-icon" aria-label="New chat" onClick={() => setOpen(null)}>
          <Icon name="plus" size={20} />
        </button>
      </header>
      {hello.note && <div className="fp-note">{hello.note}</div>}
      <Chat
        key={open ?? 'new'}
        id={open}
        me={me}
        hello={hello}
        onStarted={(id) => {
          setOpen(id);
          void loadChats();
        }}
      />
      {drawer && (
        <div className="fp-shade" onClick={() => setDrawer(false)}>
          <nav className="fp-drawer" onClick={(e) => e.stopPropagation()} aria-label="Your chats">
            <div className="fp-who">
              <strong>{me.fullName || me.username}</strong>
              <span className="fp-muted fp-small">{me.access === 'all' ? `${hello.name} works on ${hello.server} for you` : 'Answers only'}</span>
            </div>
            <button
              className="fp-primary fp-new"
              onClick={() => {
                setOpen(null);
                setDrawer(false);
              }}
            >
              <Icon name="plus" size={16} /> New chat
            </button>
            <div className="fp-list">
              {chats.length === 0 && <p className="fp-muted fp-small">Your chats show here.</p>}
              {chats.map((c) => (
                <div key={c.id} className={`fp-item${c.id === open ? ' active' : ''}`}>
                  <button
                    className="fp-open"
                    onClick={() => {
                      setOpen(c.id);
                      setDrawer(false);
                    }}
                  >
                    <span>{c.title}</span>
                    <span className="fp-muted fp-small">{timeAgo(c.updatedAt)}</span>
                  </button>
                  <button
                    className="fp-icon"
                    aria-label={`Delete ${c.title}`}
                    onClick={async () => {
                      if (!confirm(`Delete “${c.title}”?`)) return;
                      await call('DELETE', `/api/chats/${c.id}`).catch(() => undefined);
                      if (c.id === open) setOpen(null);
                      void loadChats();
                    }}
                  >
                    <Icon name="trash" size={16} />
                  </button>
                </div>
              ))}
            </div>
            <button
              className="fp-secondary fp-out"
              onClick={async () => {
                await call('POST', '/api/sign-out').catch(() => undefined);
                setDrawer(false);
                setOpen(null);
                setMe(null);
              }}
            >
              <Icon name="logout" size={16} /> Sign out
            </button>
          </nav>
        </div>
      )}
    </div>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
