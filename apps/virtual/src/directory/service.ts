import { createHash, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import {
  DEFAULT_DIRECTORY_RULES,
  DIRECTORY_ADMINS,
  DIRECTORY_FULLNAME_RE,
  DIRECTORY_RESERVED_USERS,
  directoryCovers,
  directoryGroupProblem,
  directoryPasswordProblem,
  directoryUserProblem,
  newId,
  type DirectoryComputer,
  type DirectoryGroup,
  type DirectoryJoinCode,
  type DirectoryMoved,
  type DirectoryPolicy,
  type DirectoryReport,
  type DirectoryRules,
  type DirectoryStatus,
  type DirectoryUser,
  type VirtualRole,
} from '@fbrx/shared';
import { hashPassword, openString, sealString, type Db } from '@fbrx/shared/node';
import { MIN_PASSWORD, type UserRow } from '../auth';
import { badRequest, conflict, notFound, unauthorized } from '../errors';

/**
 * The FBRX directory: one account per person on this server, on from the first sign-in. Each person is a row in the
 * users table (their name, the password this server checks, what they may do in the console, whether they may use
 * Fabrix on your network, whether the account is on) and an entry in the directory's state in the settings table
 * (their groups, the computers they get an account on, and a first password for those computers). The two are kept
 * in step here: whatever makes or changes an account (this page, the console's setup, the command line) ends up as
 * one person in both.
 *
 * A first password is sealed with the server's key and handed once to each computer the person gets an account on;
 * computers prove themselves with a token the server keeps only a hash of, given in exchange for a join code (also
 * kept as a hash).
 */

interface SavedUser extends Omit<DirectoryUser, 'passwordWaiting' | 'console' | 'fabrix' | 'signIn' | 'lastLoginAt' | 'formerly'> {
  /** The first password, sealed. */
  secret: string | null;
}

interface SavedComputer extends DirectoryComputer {
  tokenHash: string;
  /** The first-password versions this computer set, by account. */
  passwords: Record<string, number>;
  /** Its FBRX Mesh id, as it says with each sync (to know its chats on this server's agent). */
  meshId?: string;
}

interface SavedCode extends DirectoryJoinCode {
  hash: string;
}

interface Saved {
  name: string;
  version: number;
  rules: DirectoryRules;
  users: SavedUser[];
  groups: DirectoryGroup[];
  computers: SavedComputer[];
  codes: SavedCode[];
  /** Accounts that were removed: computers disable them (never delete them). */
  retired: string[];
}

const KEY = 'directory.state';
/** When console accounts moved into the directory (once, on the update), and the notice about it. */
const MERGED = 'directory.merged';
const MOVED = 'directory.moved';
/** A password nobody can sign in with (an account moved here without one of its own). */
const NO_PASSWORD = '!';
const ADMINS_GROUP: DirectoryGroup = { name: DIRECTORY_ADMINS, description: 'Administrators of the computers they have an account on', builtIn: true };
export const MAX_DIRECTORY_USERS = 500;
const MAX_GROUPS = 100;
const MAX_COMPUTERS = 2000;
const MAX_CODES = 50;
/** Join codes: no letters that read like others (0/O, 1/I/L). */
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
/** Join codes are typed by people: case, spaces and dashes do not count. */
export const normalCode = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '');

export interface UserInput {
  username: string;
  fullName?: string;
  enabled?: boolean;
  groups?: string[];
  computers?: 'all' | string[];
  password?: string;
  /** What they may do in this console (null: nothing). */
  console?: VirtualRole | null;
  fabrix?: boolean;
}

/** A name that fits the directory, made from a console name (Sam → sam, j.doe → j-doe, admin → admin2). */
export function fitName(name: string, taken: (n: string) => boolean): string {
  let base = name.toLowerCase().replace(/[^a-z0-9_-]/g, '-').replace(/^[^a-z]+/, '');
  if (!base) base = 'user';
  base = base.slice(0, 20);
  if (!DIRECTORY_RESERVED_USERS.includes(base) && !taken(base)) return base;
  for (let i = 2; ; i++) {
    const n = `${base.slice(0, 20 - String(i).length)}${i}`;
    if (!DIRECTORY_RESERVED_USERS.includes(n) && !taken(n)) return n;
  }
}

/** A full name without the characters the account databases use as separators. */
const cleanFullName = (s: string) => s.replace(/[\u0000-\u001f\u007f:,;"\\]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 64);

export interface DirectoryServiceOptions {
  db: Db;
  key: Uint8Array;
  /** The directory's name until an administrator gives it one (the server's). */
  defaultName: string;
  now?: () => Date;
}

export class DirectoryService {
  private readonly listeners: Array<() => void> = [];

  constructor(private readonly o: DirectoryServiceOptions) {}

  /** Called after each change of the directory here (people, groups, computers). */
  onChange(cb: () => void): void {
    this.listeners.push(cb);
  }

  private now() {
    return (this.o.now?.() ?? new Date()).toISOString();
  }

  private load(): Saved {
    const r = this.o.db.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', KEY);
    const s: Partial<Saved> = r ? JSON.parse(r.value) : {};
    return {
      name: s.name ?? this.o.defaultName,
      version: s.version ?? 1,
      rules: { ...DEFAULT_DIRECTORY_RULES, ...s.rules },
      users: s.users ?? [],
      groups: s.groups?.some((g) => g.name === DIRECTORY_ADMINS) ? s.groups : [ADMINS_GROUP, ...(s.groups ?? [])],
      computers: s.computers ?? [],
      codes: s.codes ?? [],
      retired: s.retired ?? [],
    };
  }

  private save(s: Saved) {
    this.o.db.run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', KEY, JSON.stringify(s));
    for (const cb of this.listeners) cb();
  }

  /**
   * The computers that said their FBRX Mesh id, and the people with an account on each (enabled ones): whose chats
   * from that computer are theirs. A computer speaks only for itself (it says its id with its own token).
   */
  meshComputers(): Array<{ meshId: string; computerId: string; people: DirectoryUser[] }> {
    const s = this.load();
    const people = this.people(s).filter((u) => u.enabled);
    return s.computers.filter((c) => c.meshId).map((c) => ({ meshId: c.meshId!, computerId: c.id, people: people.filter((u) => directoryCovers(u, c.id)) }));
  }

  /** A change computers apply: the version goes up. */
  private change(fn: (s: Saved) => void): Saved {
    const s = this.load();
    fn(s);
    s.version += 1;
    this.save(s);
    return s;
  }

  // ------------------------------------------------------------------------------------- people and accounts

  private rows(): Map<string, UserRow> {
    return new Map(this.o.db.all<UserRow>('SELECT * FROM users').map((r) => [r.username.toLowerCase(), r]));
  }

  private row(username: string): UserRow | undefined {
    return this.o.db.get<UserRow>('SELECT * FROM users WHERE username = ?', username);
  }

  /** The people with every part of them: the directory's and the account's. */
  private people(s: Saved): DirectoryUser[] {
    const rows = this.rows();
    return s.users.map(({ secret, ...u }) => {
      const r = rows.get(u.username);
      const role = r?.role;
      return {
        ...u,
        passwordWaiting: !!secret,
        console: role === 'admin' || role === 'operator' || role === 'viewer' ? role : null,
        fabrix: r ? !!r.fabrix : true,
        signIn: !!r && r.password_hash !== NO_PASSWORD,
        lastLoginAt: r?.last_login_at ?? null,
        formerly: r?.old_username ?? null,
      };
    });
  }

  /**
   * Keeps the accounts and the directory's people one and the same. An account made or changed elsewhere (the
   * console's setup, the command line, an older version's console accounts) becomes a person: its name made to fit
   * the directory (it still signs in with the old one), administrators in Administrators, and no accounts on
   * computers until someone gives them some. A person without an account gets one, with their first password as the
   * password this server checks. Names and whether the account is on follow the account. The first time (the update
   * that brings this), what moved is kept for administrators to read.
   */
  async syncPeople(): Promise<void> {
    const first = !this.o.db.get('SELECT 1 FROM settings WHERE key = ?', MERGED);
    const s0 = this.load();
    const rows = this.o.db.all<UserRow>('SELECT * FROM users');
    const names = new Set([...s0.users.map((u) => u.username), ...rows.map((r) => r.username.toLowerCase())]);
    // People who need an account: their password is hashed before anything is written.
    const hashes = new Map<string, string>();
    for (const u of s0.users) {
      if (rows.some((r) => r.username.toLowerCase() === u.username)) continue;
      hashes.set(u.username, u.secret ? await hashPassword(openString(this.o.key, u.secret, `directory.user:${u.username}`)) : NO_PASSWORD);
    }
    const moved: DirectoryMoved['people'] = [];
    const now = this.now();
    this.o.db.tx(() => {
      const s = this.load();
      let changed = false;
      for (const r of rows) {
        let name = r.username.toLowerCase();
        if (!s.users.some((u) => u.username === name)) {
          // An account that is not one of the people yet: its name made to fit, unless it already does.
          if (directoryUserProblem(name)) {
            names.delete(name);
            name = fitName(r.username, (n) => names.has(n));
            names.add(name);
          }
          if (!s.users.some((u) => u.username === name)) {
            s.users.push({ username: name, fullName: cleanFullName(r.name), enabled: !!r.enabled, groups: r.role === 'admin' ? [DIRECTORY_ADMINS] : [], computers: [], secret: null, passwordVersion: 1, createdAt: r.created_at, updatedAt: now });
            s.retired = s.retired.filter((x) => x !== name);
            changed = true;
          }
          if (first && (r.role === 'admin' || r.role === 'operator' || r.role === 'viewer')) moved.push({ from: r.username, to: name, console: r.role });
        }
        if (r.username !== name) this.o.db.run('UPDATE users SET username = ?, old_username = coalesce(old_username, ?) WHERE id = ?', name, r.username, r.id);
        // The account's name and whether it is on are the person's.
        const u = s.users.find((x) => x.username === name)!;
        const fullName = cleanFullName(r.name);
        if (u.fullName !== fullName || u.enabled !== !!r.enabled) {
          u.fullName = fullName;
          u.enabled = !!r.enabled;
          u.updatedAt = now;
          changed = true;
        }
      }
      for (const u of s.users) {
        if (!hashes.has(u.username)) continue;
        this.o.db.run('INSERT INTO users (id, username, name, password_hash, role, created_at, fabrix, enabled) VALUES (?,?,?,?,?,?,?,?)', randomUUID(), u.username, u.fullName || u.username, hashes.get(u.username)!, 'none', u.createdAt, 1, u.enabled ? 1 : 0);
      }
      if (changed) {
        s.version += 1;
        this.save(s);
      }
      if (first) {
        this.o.db.run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO NOTHING', MERGED, now);
        if (moved.length) this.o.db.run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', MOVED, JSON.stringify({ at: now, people: moved } satisfies DirectoryMoved));
      }
    });
  }

  /** An administrator has read what moved. */
  dismissMoved(): void {
    this.o.db.run('DELETE FROM settings WHERE key = ?', MOVED);
  }

  private moved(): DirectoryMoved | null {
    const r = this.o.db.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', MOVED);
    return r ? (JSON.parse(r.value) as DirectoryMoved) : null;
  }

  /** Administrators of this console whose account is on. */
  private consoleAdmins(): string[] {
    return this.o.db.all<{ username: string }>("SELECT username FROM users WHERE role = 'admin' AND enabled = 1").map((r) => r.username);
  }

  status(): Omit<DirectoryStatus, 'certificate'> {
    const s = this.load();
    const nowMs = Date.parse(this.now());
    return {
      enabled: true,
      name: s.name,
      version: s.version,
      rules: s.rules,
      moved: this.moved(),
      users: this.people(s),
      groups: s.groups,
      computers: s.computers.map(({ tokenHash: _t, passwords: _p, ...c }) => c),
      codes: s.codes.filter((c) => c.usesLeft > 0 && Date.parse(c.expiresAt) > nowMs).map(({ hash: _h, ...c }) => c),
    };
  }

  setup(p: { name?: string; rules?: Partial<DirectoryRules> }): Omit<DirectoryStatus, 'certificate'> {
    const name = p.name?.trim();
    if (name !== undefined && (!name || name.length > 80 || !DIRECTORY_FULLNAME_RE.test(name))) throw badRequest('Give the directory a name of up to 80 characters');
    const rules = p.rules ? checkRules({ ...this.load().rules, ...p.rules }) : null;
    this.change((s) => {
      if (name) s.name = name;
      if (rules) s.rules = rules;
    });
    return this.status();
  }

  private checkGroups(s: Saved, groups: string[]): string[] {
    const out = [...new Set(groups.map((g) => g.trim().toLowerCase()))];
    for (const g of out) if (!s.groups.some((x) => x.name === g)) throw badRequest(`There is no group ${g}: add it first`);
    return out;
  }

  private checkComputers(s: Saved, computers: 'all' | string[]): 'all' | string[] {
    if (computers === 'all') return 'all';
    const out = [...new Set(computers)];
    for (const c of out) if (!s.computers.some((x) => x.id === c)) throw badRequest('One of those computers is not in the directory any more');
    return out;
  }

  /** A password: long enough to sign in here, and the directory's rules when computers set it too. */
  private checkPassword(password: string, rules: DirectoryRules, computers: 'all' | string[]) {
    if (password.length < MIN_PASSWORD) throw badRequest(`Passwords need at least ${MIN_PASSWORD} characters`);
    if (computers === 'all' || computers.length) {
      const problem = directoryPasswordProblem(password, rules);
      if (problem) throw badRequest(problem);
    }
  }

  /**
   * A new person: their account here (the password this server checks) and, on the computers they get an account
   * on, the same password as their first one there (each computer asks them to choose their own).
   */
  async addUser(p: UserInput): Promise<DirectoryUser> {
    const username = p.username.trim().toLowerCase();
    const problem = directoryUserProblem(username);
    if (problem) throw badRequest(problem);
    const s0 = this.load();
    if (s0.users.some((u) => u.username === username) || this.o.db.get('SELECT 1 FROM users WHERE username = ? OR old_username = ? COLLATE NOCASE', username, username)) throw conflict(`${username} is in the directory already`);
    if (s0.users.length >= MAX_DIRECTORY_USERS) throw conflict(`At most ${MAX_DIRECTORY_USERS} people are in a directory`);
    if (!p.password) throw badRequest('Give a password: they sign in with it here, and each computer they get an account on starts with it');
    const computers = this.checkComputers(s0, p.computers ?? 'all');
    this.checkPassword(p.password, s0.rules, computers);
    const fullName = checkFullName(p.fullName ?? '');
    const hash = await hashPassword(p.password);
    const now = this.now();
    this.o.db.tx(() => {
      this.change((s) => {
        s.users.push({
          username,
          fullName,
          enabled: p.enabled ?? true,
          groups: this.checkGroups(s, p.groups ?? []),
          computers: this.checkComputers(s, computers),
          secret: sealString(this.o.key, p.password!, `directory.user:${username}`),
          passwordVersion: 1,
          createdAt: now,
          updatedAt: now,
        });
        s.retired = s.retired.filter((r) => r !== username);
      });
      this.o.db.run('INSERT INTO users (id, username, name, password_hash, role, created_at, fabrix, enabled) VALUES (?,?,?,?,?,?,?,?)', randomUUID(), username, fullName || username, hash, p.console ?? 'none', now, p.fabrix === false ? 0 : 1, p.enabled === false ? 0 : 1);
    });
    return this.user(username);
  }

  user(username: string): DirectoryUser {
    const u = this.status().users.find((x) => x.username === username);
    if (!u) throw notFound(`${username} is not in the directory`);
    return u;
  }

  /**
   * Changes a person. A new password is the one this server checks and a new first password for their computers;
   * a person turned off, or given a new password, is signed out everywhere here.
   */
  async updateUser(username: string, p: Omit<UserInput, 'username'>): Promise<DirectoryUser> {
    const s0 = this.load();
    const was = s0.users.find((u) => u.username === username);
    if (!was) throw notFound(`${username} is not in the directory`);
    const computers = p.computers ? this.checkComputers(s0, p.computers) : was.computers;
    if (p.password !== undefined) this.checkPassword(p.password, s0.rules, computers);
    // Accounts on computers start with a first password: one moved here without one needs one first.
    if (!was.secret && p.password === undefined && (computers === 'all' || computers.length)) throw badRequest(`Give ${username} a password first: their computers start with it`);
    const r = this.row(username);
    const losesAdmin = r?.role === 'admin' && r.enabled && ((p.console !== undefined && p.console !== 'admin') || p.enabled === false);
    if (losesAdmin && this.consoleAdmins().length <= 1) throw conflict('Keep at least one administrator of this console');
    const fullName = p.fullName !== undefined ? checkFullName(p.fullName) : undefined;
    const hash = p.password !== undefined ? await hashPassword(p.password) : null;
    this.o.db.tx(() => {
      this.change((s) => {
        const u = s.users.find((x) => x.username === username)!;
        if (fullName !== undefined) u.fullName = fullName;
        if (p.enabled !== undefined) u.enabled = p.enabled;
        if (p.groups) u.groups = this.checkGroups(s, p.groups);
        u.computers = computers;
        if (p.password !== undefined) {
          u.secret = sealString(this.o.key, p.password, `directory.user:${username}`);
          u.passwordVersion += 1;
        }
        u.updatedAt = this.now();
      });
      if (fullName !== undefined) this.o.db.run('UPDATE users SET name = ? WHERE username = ?', fullName || username, username);
      if (p.enabled !== undefined) this.o.db.run('UPDATE users SET enabled = ? WHERE username = ?', p.enabled ? 1 : 0, username);
      if (p.console !== undefined) this.o.db.run('UPDATE users SET role = ? WHERE username = ?', p.console ?? 'none', username);
      if (p.fabrix !== undefined) this.o.db.run('UPDATE users SET fabrix = ? WHERE username = ?', p.fabrix ? 1 : 0, username);
      if (hash) this.o.db.run('UPDATE users SET password_hash = ? WHERE username = ?', hash, username);
      if (hash || p.enabled === false || p.console === null) this.o.db.run('DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE username = ?)', username);
    });
    return this.user(username);
  }

  /** Whether a person may use Fabrix on your network (administrators and operators set it). */
  setFabrix(username: string, on: boolean): DirectoryUser {
    if (!this.load().users.some((u) => u.username === username)) throw notFound(`${username} is not in the directory`);
    this.o.db.run('UPDATE users SET fabrix = ? WHERE username = ?', on ? 1 : 0, username);
    return this.user(username);
  }

  /** The person leaves: their account here goes, and computers disable theirs and keep its files. */
  removeUser(username: string): void {
    if (!this.load().users.some((u) => u.username === username)) throw notFound(`${username} is not in the directory`);
    const r = this.row(username);
    if (r?.role === 'admin' && r.enabled && this.consoleAdmins().length <= 1) throw conflict('Keep at least one administrator of this console');
    this.o.db.tx(() => {
      this.retire(username);
      this.o.db.run('DELETE FROM users WHERE username = ?', username);
    });
  }

  /** The person leaves the directory (their account here is gone already, or goes with it). */
  retire(username: string): void {
    if (!this.load().users.some((u) => u.username === username)) return;
    this.change((s) => {
      s.users = s.users.filter((u) => u.username !== username);
      if (!s.retired.includes(username)) s.retired.push(username);
      for (const c of s.computers) delete c.passwords[username];
    });
  }

  addGroup(p: { name: string; description?: string }): DirectoryGroup {
    const name = p.name.trim().toLowerCase();
    const problem = directoryGroupProblem(name);
    if (problem) throw badRequest(problem);
    const s0 = this.load();
    if (s0.groups.some((g) => g.name === name)) throw conflict(`There is a group ${name} already`);
    if (s0.groups.length >= MAX_GROUPS) throw conflict(`At most ${MAX_GROUPS} groups`);
    const group: DirectoryGroup = { name, description: checkFullName(p.description ?? '', 'The description'), builtIn: false };
    this.change((s) => s.groups.push(group));
    return group;
  }

  updateGroup(name: string, p: { description: string }): DirectoryGroup {
    const description = checkFullName(p.description, 'The description');
    const s = this.load();
    const g = s.groups.find((x) => x.name === name);
    if (!g) throw notFound(`There is no group ${name}`);
    g.description = description;
    this.save(s);
    return g;
  }

  /** Its members leave it on their computers; the group itself stays there. */
  removeGroup(name: string): void {
    const g = this.load().groups.find((x) => x.name === name);
    if (!g) throw notFound(`There is no group ${name}`);
    if (g.builtIn) throw conflict('Administrators is built in: take people out of it instead');
    this.change((s) => {
      s.groups = s.groups.filter((x) => x.name !== name);
      for (const u of s.users) u.groups = u.groups.filter((x) => x !== name);
    });
  }

  /** A join code, shown this once. */
  addCode(p: { label?: string; days?: number; uses?: number }): { code: DirectoryJoinCode; value: string } {
    const s = this.load();
    const nowMs = Date.parse(this.now());
    s.codes = s.codes.filter((c) => c.usesLeft > 0 && Date.parse(c.expiresAt) > nowMs);
    if (s.codes.length >= MAX_CODES) throw conflict(`At most ${MAX_CODES} join codes at a time: remove some`);
    const raw = Array.from({ length: 10 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('');
    const days = Math.min(Math.max(Math.round(p.days ?? 7), 1), 90);
    const code: SavedCode = {
      id: newId('jc'),
      label: checkFullName(p.label ?? '', 'The label'),
      expiresAt: new Date(nowMs + days * 86_400_000).toISOString(),
      usesLeft: Math.min(Math.max(Math.round(p.uses ?? 1), 1), 500),
      createdAt: this.now(),
      hash: sha256(raw),
    };
    s.codes.push(code);
    this.save(s);
    const { hash: _h, ...view } = code;
    return { code: view, value: `${raw.slice(0, 5)}-${raw.slice(5)}` };
  }

  removeCode(id: string): void {
    const s = this.load();
    if (!s.codes.some((c) => c.id === id)) throw notFound('That join code is gone already');
    s.codes = s.codes.filter((c) => c.id !== id);
    this.save(s);
  }

  /** The computer's token stops working; the accounts on it stay as they are. */
  removeComputer(id: string): DirectoryComputer {
    const c = this.load().computers.find((x) => x.id === id);
    if (!c) throw notFound('That computer is not in the directory any more');
    this.change((s) => {
      s.computers = s.computers.filter((x) => x.id !== id);
      for (const u of s.users) if (u.computers !== 'all') u.computers = u.computers.filter((x) => x !== id);
    });
    const { tokenHash: _t, passwords: _p, ...view } = c;
    return view;
  }

  /** A computer joins with a join code and gets its token (shown this once). */
  join(p: { code: string; name: string; os: DirectoryComputer['os'] }): { computerId: string; token: string; directory: string } {
    const s = this.load();
    const nowMs = Date.parse(this.now());
    const hash = sha256(normalCode(p.code));
    const code = s.codes.find((c) => same(c.hash, hash) && c.usesLeft > 0 && Date.parse(c.expiresAt) > nowMs);
    if (!code) throw unauthorized('That join code is not right, or it was used up or ran out');
    if (s.computers.length >= MAX_COMPUTERS) throw conflict(`At most ${MAX_COMPUTERS} computers are in a directory`);
    const secret = randomBytes(32).toString('base64url');
    const computer: SavedComputer = {
      id: newId('dc'),
      name: p.name.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 64) || 'Computer',
      os: p.os,
      joinedAt: this.now(),
      lastSeenAt: this.now(),
      applied: null,
      tokenHash: sha256(secret),
      passwords: {},
    };
    code.usesLeft -= 1;
    s.computers.push(computer);
    this.save(s);
    return { computerId: computer.id, token: `${computer.id}.${secret}`, directory: s.name };
  }

  /** The computer a token belongs to (it is seen now). */
  private computerFor(s: Saved, token: string | null): SavedComputer {
    const m = token ? /^(dc_[A-Za-z0-9_-]{1,64})\.([A-Za-z0-9_-]{20,100})$/.exec(token) : null;
    const c = m ? s.computers.find((x) => x.id === m[1]) : undefined;
    if (!c || !same(c.tokenHash, sha256(m![2]))) throw unauthorized('This computer is not in the directory (any more): join it again with a new join code');
    c.lastSeenAt = this.now();
    return c;
  }

  /** The computer a token belongs to, for the audit log. */
  computerName(token: string | null): string {
    return this.computerFor(this.load(), token).name;
  }

  /** What this computer should have; first passwords it has not set yet come along. */
  policy(token: string | null, meshId?: string | null): DirectoryPolicy {
    const s = this.load();
    const c = this.computerFor(s, token);
    if (meshId && /^[0-9a-f]{32}$/.test(meshId) && c.meshId !== meshId) {
      // One computer per mesh id, and the one that said it first keeps it: another computer in the directory that says
      // the same id (to be taken for it, and its people's chats for its own) does not get it. Only a computer that
      // joined after the holder last synced does: the same computer joined again, whose old entry went quiet first.
      const holder = s.computers.find((o) => o !== c && o.meshId === meshId);
      if (!holder || (holder.lastSeenAt ?? holder.joinedAt) < c.joinedAt) {
        if (holder) delete holder.meshId;
        c.meshId = meshId;
      }
    }
    this.save(s);
    const mine = s.users.filter((u) => directoryCovers(u, c.id));
    return {
      directory: s.name,
      version: s.version,
      rules: s.rules,
      users: mine.map((u) => {
        const set = c.passwords[u.username] ?? 0;
        return {
          username: u.username,
          fullName: u.fullName,
          enabled: u.enabled,
          admin: u.groups.includes(DIRECTORY_ADMINS),
          groups: u.groups.filter((g) => g !== DIRECTORY_ADMINS),
          ...(u.secret && set < u.passwordVersion ? { password: { version: u.passwordVersion, value: openString(this.o.key, u.secret, `directory.user:${u.username}`) } } : {}),
        };
      }),
      groups: s.groups.filter((g) => !g.builtIn).map((g) => g.name),
      retired: [...s.retired, ...s.users.filter((u) => !directoryCovers(u, c.id)).map((u) => u.username)],
    };
  }

  /** How applying went on a computer; the first passwords it set are not sent to it again. */
  report(token: string | null, r: DirectoryReport): void {
    const s = this.load();
    const c = this.computerFor(s, token);
    c.applied = { version: Math.min(r.version, s.version), at: this.now(), ok: r.ok, problems: r.problems.slice(0, 50).map((p) => p.slice(0, 300)) };
    for (const [name, v] of Object.entries(r.passwords)) {
      const u = s.users.find((x) => x.username === name);
      if (u && Number.isInteger(v) && v >= 1 && v <= u.passwordVersion) c.passwords[name] = Math.max(c.passwords[name] ?? 0, v);
    }
    this.save(s);
  }

  /** The computer leaves the directory itself. */
  leave(token: string | null): string {
    const s = this.load();
    const c = this.computerFor(s, token);
    this.removeComputer(c.id);
    return c.name;
  }
}

function checkFullName(v: string, what = 'A full name'): string {
  const t = v.trim();
  if (!DIRECTORY_FULLNAME_RE.test(t)) throw badRequest(`${what} is up to 64 characters, without : , ; " or \\`);
  return t;
}

function checkRules(r: DirectoryRules): DirectoryRules {
  const int = (v: number, lo: number, hi: number, what: string) => {
    if (!Number.isInteger(v) || v < lo || v > hi) throw badRequest(`${what}: ${lo}-${hi}`);
    return v;
  };
  return {
    minLength: int(r.minLength, 8, 64, 'Fewest characters'),
    complex: !!r.complex,
    maxAgeDays: int(r.maxAgeDays, 0, 999, 'Days before a change'),
    lockoutAttempts: int(r.lockoutAttempts, 0, 100, 'Wrong passwords before a lockout'),
    lockoutMinutes: int(r.lockoutMinutes, 1, 1440, 'Minutes locked'),
  };
}
