import { networkInterfaces } from 'node:os';
import type { FastifyInstance } from 'fastify';
import QRCode from 'qrcode';
import {
  FABRIX_WEB_DEFAULT_NAME,
  FABRIX_WEB_DEFAULT_PORT,
  FABRIX_WEB_SESSION_DAYS,
  type FabrixWebAccess,
  type FabrixWebPerson,
  type FabrixWebSession,
  type FabrixWebStatus,
} from '@fbrx/shared';
import { randomToken, sha256Hex } from '@fbrx/shared/node';
import type { GateConfig } from '@fbrx/gate';
import type { UserRow } from '../auth';
import type { VirtualContext } from '../context';
import type { TlsMaterial } from '../tls';
import { badRequest, conflict, errorMessage, forbidden } from '../errors';

const KEY = 'fabrixweb.state';
const TOKEN_PREFIX = 'fbxf';
const DAY = 86400_000;

interface Saved {
  enabled: boolean;
  port: number;
  name: string;
}
const DEFAULTS: Saved = { enabled: false, port: FABRIX_WEB_DEFAULT_PORT, name: FABRIX_WEB_DEFAULT_NAME };

/** A name for the page in your networks: fabrix → fabrix.lan. */
export const NAME_PATTERN = /^[a-z0-9]([a-z0-9-]{0,30}[a-z0-9])?$/;

/** The person behind a sign-in on the page. */
export interface PagePerson extends FabrixWebPerson {
  userId: string;
  sessionId: string;
}

/**
 * What the AI may do for this person: what they may do in the console. Administrators and operators get the server's
 * agent as the console gives it (what needs a yes waits for an administrator); everyone else gets answers only.
 */
export function accessOf(role: string): FabrixWebAccess {
  return role === 'admin' || role === 'operator' ? 'all' : 'answers';
}

/** The core's limits for a run: none for the server's people, everything off for answers only. */
export function limitsFor(access: FabrixWebAccess): { tools: 'none'; assist: false; memory: false } | null {
  return access === 'answers' ? { tools: 'none', assist: false, memory: false } : null;
}

/** "iPhone · Safari": enough to tell someone's devices apart in the console. */
export function deviceName(ua: string | undefined): string {
  const s = ua ?? '';
  const os = /iPad/.test(s) ? 'iPad' : /iPhone/.test(s) ? 'iPhone' : /Android/.test(s) ? 'Android' : /Mac OS X|Macintosh/.test(s) ? 'Mac' : /Windows/.test(s) ? 'Windows' : /CrOS/.test(s) ? 'Chromebook' : /Linux/.test(s) ? 'Linux' : 'A device';
  const browser = /Edg\//.test(s) ? 'Edge' : /Firefox\/|FxiOS/.test(s) ? 'Firefox' : /Chrome\/|CriOS/.test(s) ? 'Chrome' : /Safari\//.test(s) ? 'Safari' : null;
  return browser ? `${os} · ${browser}` : os;
}

/** Ties a sign-in to the password it was made with: a new password signs every phone out. */
const passwordMark = (hash: string) => sha256Hex(`fabrix-web:${hash}`).slice(0, 32);

/**
 * Fabrix on your network: FBRX Server's own Fabrix page, made for phones and tablets, on a port of its own (443 by
 * default). Everyone in the directory who may use Fabrix signs in with their one account and has their own chats;
 * the chats themselves are the core's, and this keeps whose each one is. On a gate, its networks reach it by a name of
 * its own (fabrix.lan) once the firewall lets them.
 */
export class FabrixWeb {
  private app: FastifyInstance | null = null;
  private listening: number | null = null;
  private error: string | null = null;
  private applying: Promise<void> = Promise.resolve();
  private sweeper: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly ctx: VirtualContext,
    private readonly o: { tls: TlsMaterial | null; build: (web: FabrixWeb) => Promise<FastifyInstance> },
  ) {}

  // -------------------------------------------------------------------------------------------- settings

  settings(): Saved {
    const r = this.ctx.db.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', KEY);
    try {
      return r ? { ...DEFAULTS, ...(JSON.parse(r.value) as Partial<Saved>) } : { ...DEFAULTS };
    } catch {
      return { ...DEFAULTS };
    }
  }

  async update(patch: Partial<Saved>): Promise<void> {
    const next = { ...this.settings(), ...patch };
    if (!Number.isInteger(next.port) || next.port < 1 || next.port > 65535) throw badRequest('Pick a port from 1 to 65535');
    if (next.port === this.ctx.config.port) throw badRequest(`Port ${next.port} is the console's: pick another (443 lets phones leave the port out)`);
    next.name = next.name.trim().toLowerCase();
    if (!NAME_PATTERN.test(next.name)) throw badRequest('Name it with small letters, digits and dashes, like fabrix');
    this.ctx.db.run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', KEY, JSON.stringify(next));
    await this.apply();
    if (next.enabled && this.error) throw conflict(this.error);
  }

  // -------------------------------------------------------------------------------------------- listener

  /** The page's server, made now if it is not listening (the tests talk to it without a port). */
  async server(): Promise<FastifyInstance> {
    this.app ??= await this.o.build(this);
    return this.app;
  }

  /** Listens on its port, or stops, as the settings say (one change at a time). */
  apply(): Promise<void> {
    this.applying = this.applying.then(() => this.applyNow()).catch(() => undefined);
    return this.applying;
  }

  private async applyNow(): Promise<void> {
    const s = this.settings();
    const want = s.enabled ? s.port : null;
    if (want !== null && this.listening === want) return;
    await this.stop();
    if (want === null) return;
    const app = await this.o.build(this);
    try {
      await app.listen({ host: this.ctx.config.host, port: want });
      this.app = app;
      this.listening = want;
      this.error = null;
      this.ctx.log.info(`Fabrix on your network: listening on port ${want}`);
    } catch (e) {
      const code = (e as { code?: string }).code;
      this.error = code === 'EADDRINUSE' ? `Port ${want} is taken by another program on this server: pick another` : code === 'EACCES' ? `This server may not listen on port ${want}` : `The page could not start: ${errorMessage(e)}`;
      this.ctx.log.warn(`Fabrix on your network: ${this.error}`);
      await app.close().catch(() => undefined);
    }
  }

  private async stop() {
    const app = this.app;
    this.app = null;
    this.listening = null;
    if (app) await app.close().catch(() => undefined);
  }

  async start(): Promise<void> {
    await this.apply();
    // The chats of people who left go, now and then (their rows wait until the core says they are gone).
    void this.sweep();
    this.sweeper = setInterval(() => void this.sweep(), 3600_000);
    this.sweeper.unref?.();
  }

  async close(): Promise<void> {
    if (this.sweeper) clearInterval(this.sweeper);
    this.sweeper = null;
    await this.applying;
    await this.stop();
  }

  // -------------------------------------------------------------------------------------------- sign-ins

  /** Signs someone in on the page: their one account, if they may use Fabrix. */
  async signIn(username: string, password: string, ua: string | undefined, ip: string | null): Promise<{ token: string; person: PagePerson }> {
    const r = await this.ctx.auth.check(username, password);
    if (!r.fabrix) throw forbidden('You may not use Fabrix here yet: an administrator or operator turns it on for you in Directory');
    const token = randomToken(TOKEN_PREFIX);
    const now = new Date();
    const hash = sha256Hex(token);
    this.ctx.db.run(
      'INSERT INTO fabrix_sessions (token_hash, user_id, password_mark, device, ip, created_at, last_seen_at, expires_at) VALUES (?,?,?,?,?,?,?,?)',
      hash,
      r.id,
      passwordMark(r.password_hash),
      deviceName(ua),
      ip,
      now.toISOString(),
      now.toISOString(),
      new Date(now.getTime() + FABRIX_WEB_SESSION_DAYS * DAY).toISOString(),
    );
    this.ctx.db.run('UPDATE users SET last_login_at = ? WHERE id = ?', now.toISOString(), r.id);
    return { token, person: this.person(r, hash) };
  }

  private person(r: UserRow, hash: string): PagePerson {
    const access = accessOf(r.role);
    return { userId: r.id, sessionId: hash.slice(0, 16), username: r.username, fullName: r.name, access, approves: r.role === 'admin' };
  }

  /**
   * The person behind a sign-in, as they are now: nobody once the account is turned off or removed, Fabrix is taken
   * away, the password changed, or the phone went unused for a month.
   */
  session(token: string | null): PagePerson | null {
    if (!token?.startsWith(`${TOKEN_PREFIX}_`)) return null;
    const hash = sha256Hex(token);
    const r = this.ctx.db.get<UserRow & { password_mark: string; last_seen_at: string; expires_at: string }>(
      'SELECT u.*, s.password_mark, s.last_seen_at, s.expires_at FROM fabrix_sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?',
      hash,
    );
    if (!r) return null;
    const now = Date.now();
    if (new Date(r.expires_at).getTime() < now || !r.enabled || !r.fabrix || r.password_mark !== passwordMark(r.password_hash)) {
      this.ctx.db.run('DELETE FROM fabrix_sessions WHERE token_hash = ?', hash);
      return null;
    }
    if (now - new Date(r.last_seen_at).getTime() > 3600_000) {
      this.ctx.db.run('UPDATE fabrix_sessions SET last_seen_at = ?, expires_at = ? WHERE token_hash = ?', new Date(now).toISOString(), new Date(now + FABRIX_WEB_SESSION_DAYS * DAY).toISOString(), hash);
    }
    return this.person(r, hash);
  }

  signOut(token: string | null): void {
    if (token) this.ctx.db.run('DELETE FROM fabrix_sessions WHERE token_hash = ?', sha256Hex(token));
  }

  sessions(): FabrixWebSession[] {
    return this.ctx.db
      .all<{ token_hash: string; username: string; device: string; ip: string | null; created_at: string; last_seen_at: string }>(
        'SELECT s.token_hash, u.username, s.device, s.ip, s.created_at, s.last_seen_at FROM fabrix_sessions s JOIN users u ON u.id = s.user_id WHERE s.expires_at > ? ORDER BY s.last_seen_at DESC',
        new Date().toISOString(),
      )
      .map((s) => ({ id: s.token_hash.slice(0, 16), username: s.username, device: s.device, ip: s.ip, createdAt: s.created_at, lastSeenAt: s.last_seen_at }));
  }

  /** Signs one phone out (from the console). */
  endSession(id: string): string {
    const r = this.ctx.db.get<{ token_hash: string; username: string }>('SELECT s.token_hash, u.username FROM fabrix_sessions s JOIN users u ON u.id = s.user_id WHERE substr(s.token_hash, 1, 16) = ?', id);
    if (!r) throw badRequest('That device is not signed in');
    this.ctx.db.run('DELETE FROM fabrix_sessions WHERE token_hash = ?', r.token_hash);
    return r.username;
  }

  // -------------------------------------------------------------------------------------------- chats

  /** The chat is this person's. */
  owns(userId: string, conversationId: string): boolean {
    return !!this.ctx.db.get('SELECT 1 FROM fabrix_chats WHERE conversation_id = ? AND user_id = ?', conversationId, userId);
  }

  /** The chat was started on the page (by anyone): it is not the console's. */
  isPageChat(conversationId: string): boolean {
    return !!this.ctx.db.get('SELECT 1 FROM fabrix_chats WHERE conversation_id = ?', conversationId);
  }

  /** Every chat started on the page. */
  pageChats(): Set<string> {
    return new Set(this.ctx.db.all<{ conversation_id: string }>('SELECT conversation_id FROM fabrix_chats').map((r) => r.conversation_id));
  }

  chatsOf(userId: string): Set<string> {
    return new Set(this.ctx.db.all<{ conversation_id: string }>('SELECT conversation_id FROM fabrix_chats WHERE user_id = ?', userId).map((r) => r.conversation_id));
  }

  remember(userId: string, conversationId: string): void {
    this.ctx.db.run('INSERT OR IGNORE INTO fabrix_chats (conversation_id, user_id, created_at) VALUES (?,?,?)', conversationId, userId, new Date().toISOString());
  }

  forget(conversationId: string): void {
    this.ctx.db.run('DELETE FROM fabrix_chats WHERE conversation_id = ?', conversationId);
  }

  /** The chats of people who are no longer here are deleted from the core (theirs alone, nobody else's to read). */
  async sweep(): Promise<number> {
    const gone = this.ctx.db.all<{ conversation_id: string }>('SELECT conversation_id FROM fabrix_chats WHERE user_id NOT IN (SELECT id FROM users)');
    if (!gone.length || !(await this.ctx.core.state()).running) return 0;
    let n = 0;
    for (const g of gone) {
      try {
        await this.ctx.core.call('ai.conversations.delete', { id: g.conversation_id }, 'system');
        this.forget(g.conversation_id);
        n++;
      } catch (e) {
        if (/not found/i.test(errorMessage(e))) this.forget(g.conversation_id);
      }
    }
    return n;
  }

  // -------------------------------------------------------------------------------------------- the gate

  /** The firewall rules that let each of the gate's networks reach the page. */
  private gateRules(c: GateConfig, port: number) {
    return c.networks.map((n) => ({ id: `fbrx-fabrix-${n.name}`, name: `Fabrix on your network for ${n.name}`, enabled: true, from: n.name, to: 'gate', proto: 'tcp' as const, ports: String(port), action: 'accept' as const, log: false }));
  }

  private open(c: GateConfig, s: Saved) {
    const has = (r: ReturnType<FabrixWeb['gateRules']>[number]) => c.firewall.rules.some((x) => x.id === r.id && x.enabled && x.from === r.from && x.to === 'gate' && x.ports === r.ports && x.action === 'accept');
    return { closed: this.gateRules(c, s.port).filter((r) => !has(r)).map((r) => r.from), named: (c.dns.aliases ?? []).includes(s.name) };
  }

  /** Adds the rules and the name to what is being edited on the gate, to commit with What If. */
  openGate(by: string): { added: number } {
    const g = this.ctx.gate;
    if (!g) throw conflict('This server is not a gate');
    const s = this.settings();
    const c = structuredClone(g.engine.candidate());
    let added = 0;
    for (const r of this.gateRules(c, s.port)) {
      const i = c.firewall.rules.findIndex((x) => x.id === r.id);
      const next = i < 0 ? r : { ...c.firewall.rules[i], ...r };
      if (i >= 0 && JSON.stringify(next) === JSON.stringify(c.firewall.rules[i])) continue;
      if (i < 0) c.firewall.rules.push(r);
      else c.firewall.rules[i] = next;
      added++;
    }
    const named = (c.dns.aliases ?? []).includes(s.name);
    if (!named) c.dns.aliases = [...(c.dns.aliases ?? []), s.name];
    if (!added && named) return { added: 0 };
    // Saved as edited; What If and the commit say what else in it needs fixing.
    g.engine.setCandidate(c, by);
    return { added };
  }

  // -------------------------------------------------------------------------------------------- status

  /** Where to open the page: the gate's name for it first, then its addresses. */
  urls(): string[] {
    const s = this.settings();
    const scheme = this.o.tls ? 'https' : 'http';
    const at = (host: string) => `${scheme}://${host}${(scheme === 'https' && s.port === 443) || (scheme === 'http' && s.port === 80) ? '' : `:${s.port}`}`;
    const run = this.ctx.gate?.engine.running() ?? null;
    if (run) return [...((run.dns.aliases ?? []).includes(s.name) ? [at(`${s.name}.${run.dns.domain}`)] : []), ...run.networks.map((n) => at(n.address.split('/')[0]))];
    const own = Object.entries(networkInterfaces())
      .filter(([name]) => !/^(lo|virbr|docker|veth|vnet|tap|fbrx)/.test(name))
      .flatMap(([, list]) => list ?? [])
      .filter((n) => n.family === 'IPv4' && !n.internal && !n.address.startsWith('169.254.'))
      .map((n) => at(n.address));
    return [...new Set(own)];
  }

  async status(): Promise<FabrixWebStatus> {
    const s = this.settings();
    const urls = this.urls();
    const core = await this.ctx.core.state();
    const g = this.ctx.gate;
    let gate: FabrixWebStatus['gate'] = null;
    if (g) {
      const run = g.engine.running();
      const live = run ? this.open(run, s) : { closed: g.engine.candidate().networks.map((n) => n.name), named: false };
      const edit = this.open(g.engine.candidate(), s);
      gate = { ...live, pending: (live.closed.length > 0 || !live.named) && !edit.closed.length && edit.named };
    }
    const people = this.ctx.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM users WHERE fabrix = 1 AND enabled = 1 AND password_hash LIKE 'scrypt$%'")!.n;
    return {
      enabled: s.enabled,
      port: s.port,
      name: s.name,
      listening: this.listening !== null,
      error: s.enabled ? this.error : null,
      urls,
      qr: s.enabled && urls[0] ? await QRCode.toDataURL(urls[0], { margin: 1, width: 280 }) : null,
      ai: { installed: core.installed, running: core.running },
      people,
      gate,
      selfSigned: !!this.o.tls?.selfSigned,
      sessions: this.sessions(),
    };
  }
}
