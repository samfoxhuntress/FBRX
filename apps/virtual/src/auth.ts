import { randomUUID } from 'node:crypto';
import { directoryUserProblem, VIRTUAL_ROLES, type VirtualRole, type VirtualUser } from '@fbrx/shared';
import { hashPassword, randomToken, sha256Hex, verifyPassword, type Db } from '@fbrx/shared/node';
import { badRequest, conflict, forbidden, notFound, unauthorized } from './errors';

export const MIN_PASSWORD = 10;

export interface UserRow {
  id: string;
  username: string;
  name: string;
  password_hash: string;
  /** admin, operator, viewer, or none: a person in the directory without access to this console. */
  role: string;
  created_at: string;
  last_login_at: string | null;
  fabrix: number;
  enabled: number;
  old_username: string | null;
}

/** The hooks the directory keeps its people in step with (each account is one of its people). */
export interface AuthHooks {
  /** An account was made or changed here (console accounts, the setup, the command line). */
  changed(): Promise<void>;
  /** An account was removed here: it leaves the directory too. */
  removed(username: string): void;
}

export interface AppToken {
  id: string;
  name: string;
  createdBy: string;
  createdAt: string;
  lastUsedAt: string | null;
}

const toUser = (r: UserRow): VirtualUser => ({ id: r.id, username: r.username, name: r.name, role: (VIRTUAL_ROLES as readonly string[]).includes(r.role) ? (r.role as VirtualRole) : 'viewer', createdAt: r.created_at, lastLoginAt: r.last_login_at });

/** What each role may do. Viewers look; operators run virtual machines; administrators change the server itself. */
export const RANK: Record<VirtualRole, number> = { viewer: 0, operator: 1, admin: 2 };
export const allows = (role: VirtualRole, needed: VirtualRole) => RANK[role] >= RANK[needed];

/**
 * Signing in to this server. Each account is one of the directory's people (one account per person, as the directory
 * keeps them): this is the part that checks passwords, keeps sessions and says what each may do in the console.
 */
export class Auth {
  // A password check costs the same whether or not the account exists.
  private dummyHash: Promise<string> | null = null;
  /** The directory, kept in step (set once both are made). */
  hooks: AuthHooks | null = null;

  constructor(
    private readonly db: Db,
    private readonly sessionHours: number,
  ) {}

  userCount(): number {
    return Number(this.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM users')?.n ?? 0);
  }

  /** The people with access to this console. */
  listUsers(): VirtualUser[] {
    return this.db.all<UserRow>("SELECT * FROM users WHERE role != 'none' ORDER BY username").map(toUser);
  }

  getUser(id: string): VirtualUser {
    const r = this.db.get<UserRow>('SELECT * FROM users WHERE id = ?', id);
    if (!r) throw notFound('No such user');
    return toUser(r);
  }

  /** A new account, as one of the directory's people (with no accounts on computers until someone gives them some). */
  async createUser(p: { username: string; name: string; password: string; role: VirtualRole }): Promise<VirtualUser> {
    const username = p.username.trim().toLowerCase();
    const problem = directoryUserProblem(username);
    if (problem) throw badRequest(problem);
    if (p.password.length < MIN_PASSWORD) throw badRequest(`Passwords need at least ${MIN_PASSWORD} characters`);
    if (this.db.get('SELECT 1 FROM users WHERE username = ? OR lower(old_username) = ?', username, username)) throw conflict(`There is already someone called ${username}`);
    const id = randomUUID();
    this.db.run('INSERT INTO users (id, username, name, password_hash, role, created_at) VALUES (?,?,?,?,?,?)', id, username, p.name.trim() || username, await hashPassword(p.password), p.role, new Date().toISOString());
    await this.hooks?.changed();
    return this.getUser(id);
  }

  /** Administrators of this console whose account is on: there is always at least one. */
  admins(): number {
    return Number(this.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND enabled = 1")?.n ?? 0);
  }

  async updateUser(id: string, p: { name?: string; role?: VirtualRole; password?: string }): Promise<VirtualUser> {
    const u = this.getUser(id);
    if (p.role && p.role !== 'admin' && u.role === 'admin' && this.admins() <= 1) throw conflict('Keep at least one administrator');
    if (p.password !== undefined && p.password.length < MIN_PASSWORD) throw badRequest(`Passwords need at least ${MIN_PASSWORD} characters`);
    this.db.tx(() => {
      if (p.name !== undefined) this.db.run('UPDATE users SET name = ? WHERE id = ?', p.name.trim() || u.username, id);
      if (p.role !== undefined) this.db.run('UPDATE users SET role = ? WHERE id = ?', p.role, id);
    });
    if (p.password !== undefined) {
      this.db.run('UPDATE users SET password_hash = ? WHERE id = ?', await hashPassword(p.password), id);
      this.db.run('DELETE FROM sessions WHERE user_id = ?', id);
    }
    await this.hooks?.changed();
    return this.getUser(id);
  }

  deleteUser(id: string): void {
    const u = this.getUser(id);
    if (u.role === 'admin' && this.admins() <= 1) throw conflict('Keep at least one administrator');
    this.db.run('DELETE FROM users WHERE id = ?', id);
    this.hooks?.removed(u.username);
  }

  async changeOwnPassword(id: string, current: string, next: string, keepToken: string): Promise<void> {
    const r = this.db.get<UserRow>('SELECT * FROM users WHERE id = ?', id);
    if (!r || !(await verifyPassword(current, r.password_hash))) throw badRequest('Your current password is not right');
    if (next.length < MIN_PASSWORD) throw badRequest(`Passwords need at least ${MIN_PASSWORD} characters`);
    this.db.run('UPDATE users SET password_hash = ? WHERE id = ?', await hashPassword(next), id);
    this.db.run('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?', id, sha256Hex(keepToken));
  }

  /** The account a name signs in to: its directory name, or the console name it had before it moved there. */
  private byName(username: string): UserRow | undefined {
    const name = username.trim();
    return this.db.get<UserRow>('SELECT * FROM users WHERE username = ?', name) ?? this.db.get<UserRow>('SELECT * FROM users WHERE old_username = ? COLLATE NOCASE', name);
  }

  /** Checks a username and password (only): the account, or why not. */
  async check(username: string, password: string): Promise<UserRow> {
    const r = this.byName(username);
    // An account without a password of its own here ("!") is checked against the dummy, so it takes as long.
    if (!r || !r.password_hash.startsWith('scrypt$')) {
      this.dummyHash ??= hashPassword('not-a-real-password');
      await verifyPassword(password, await this.dummyHash);
      throw unauthorized('Wrong username or password');
    }
    if (!(await verifyPassword(password, r.password_hash))) throw unauthorized('Wrong username or password');
    if (!r.enabled) throw unauthorized('This account is turned off: ask an administrator');
    return r;
  }

  /** Checks a username and password and starts a session in this console. */
  async login(username: string, password: string, ip: string | null): Promise<{ token: string; user: VirtualUser; expiresAt: string }> {
    const r = await this.check(username, password);
    if (r.role === 'none') throw forbidden('Your account has no access to this console: an administrator gives it in Directory');
    const now = new Date();
    this.db.run('UPDATE users SET last_login_at = ? WHERE id = ?', now.toISOString(), r.id);
    return { ...this.startSession(r.id, ip), user: this.getUser(r.id) };
  }

  startSession(userId: string, ip: string | null): { token: string; expiresAt: string } {
    const token = randomToken('fbv');
    const expiresAt = new Date(Date.now() + this.sessionHours * 3600_000).toISOString();
    this.db.run('INSERT INTO sessions (token_hash, user_id, created_at, expires_at, ip) VALUES (?,?,?,?,?)', sha256Hex(token), userId, new Date().toISOString(), expiresAt, ip);
    return { token, expiresAt };
  }

  /** The signed-in person behind a session token, or null. */
  session(token: string | null | undefined): VirtualUser | null {
    if (!token) return null;
    if (token.startsWith('fbvapp_')) return this.appSession(token);
    const r = this.db.get<UserRow & { expires_at: string }>('SELECT u.*, s.expires_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?', sha256Hex(token));
    if (!r || r.role === 'none' || !r.enabled) return null;
    if (r.expires_at < new Date().toISOString()) {
      this.logout(token);
      return null;
    }
    return toUser(r);
  }

  logout(token: string): void {
    this.db.run('DELETE FROM sessions WHERE token_hash = ?', sha256Hex(token));
  }

  // ----------------------------------------------------------------------------------------- app access

  /**
   * Read-only access for an app (Fabrix on a computer, to look at the gate and MiniDome): a viewer that is not a person
   * and lasts until an administrator (or the app itself) revokes it. Only its hash is kept.
   */
  createAppToken(name: string, by: string): { id: string; name: string; token: string } {
    const clean = name.replace(/[^\p{L}\p{N} ._()'’-]/gu, '').trim().slice(0, 80);
    if (!clean) throw badRequest('Give the app a name');
    if ((this.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM app_tokens')?.n ?? 0) >= 50) throw conflict('50 apps have access already: revoke one first');
    const id = randomUUID();
    const token = randomToken('fbvapp');
    this.db.run('INSERT INTO app_tokens (id, name, token_hash, created_by, created_at) VALUES (?,?,?,?,?)', id, clean, sha256Hex(token), by, new Date().toISOString());
    return { id, name: clean, token };
  }

  listAppTokens(): AppToken[] {
    return this.db
      .all<{ id: string; name: string; created_by: string; created_at: string; last_used_at: string | null }>('SELECT id, name, created_by, created_at, last_used_at FROM app_tokens ORDER BY created_at')
      .map((r) => ({ id: r.id, name: r.name, createdBy: r.created_by, createdAt: r.created_at, lastUsedAt: r.last_used_at }));
  }

  revokeAppToken(id: string): string {
    const r = this.db.get<{ name: string }>('SELECT name FROM app_tokens WHERE id = ?', id);
    if (!r) throw notFound('That app has no access');
    this.db.run('DELETE FROM app_tokens WHERE id = ?', id);
    return r.name;
  }

  /** The app behind an app token, as a viewer, or null. */
  private appSession(token: string): VirtualUser | null {
    const r = this.db.get<{ id: string; name: string; created_at: string; last_used_at: string | null }>('SELECT id, name, created_at, last_used_at FROM app_tokens WHERE token_hash = ?', sha256Hex(token));
    if (!r) return null;
    const now = new Date();
    if (!r.last_used_at || now.getTime() - Date.parse(r.last_used_at) > 5 * 60_000) this.db.run('UPDATE app_tokens SET last_used_at = ? WHERE id = ?', now.toISOString(), r.id);
    return { id: `app:${r.id}`, username: `app:${r.name}`, name: r.name, role: 'viewer', createdAt: r.created_at, lastLoginAt: r.last_used_at };
  }

  sweep(): void {
    this.db.run('DELETE FROM sessions WHERE expires_at < ?', new Date().toISOString());
  }
}
