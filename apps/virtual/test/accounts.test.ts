import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DirectoryStatus, DirectoryUser } from '@fbrx/shared';
import { hashPassword } from '@fbrx/shared/node';
import { loadConfig } from '../src/config';
import { buildServer, type BuiltVirtual } from '../src/server';

// One account per person: the console's accounts are the directory's people, with console access and Fabrix per
// person, and the console accounts of an older version move into the directory.
let dir: string;
let s: BuiltVirtual;
let admin = '';

const req = async (method: string, url: string, token: string | null, payload?: unknown) => {
  const r = await s.app.inject({ method: method as 'GET', url, headers: token ? { authorization: `Bearer ${token}` } : {}, payload: payload as never });
  return { status: r.statusCode, body: r.body ? JSON.parse(r.body) : null };
};
const login = async (username: string, password: string) => {
  const r = await s.app.inject({ method: 'POST', url: '/v1/auth/login', payload: { username, password } });
  return { status: r.statusCode, token: r.statusCode === 200 ? (r.json().token as string) : '', body: r.json() };
};
const person = async (name: string) => ((await req('GET', '/v1/directory', admin)).body as DirectoryStatus).users.find((u) => u.username === name) as DirectoryUser;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'fbrx-accounts-'));
  // A server set up with no directory role: the directory is there all the same.
  s = await buildServer(
    loadConfig({
      FBRX_V_DATA_DIR: dir,
      FBRX_V_ROLES: 'virtual',
      FBRX_V_DRIVER: 'simulated',
      FBRX_V_TLS: 'off',
      FBRX_V_LOG_LEVEL: 'silent',
      FBRX_V_SYS_ROOT: join(dir, 'no-sysfs'),
      FBRX_V_ADMIN_USER: 'sam',
      FBRX_V_ADMIN_PASSWORD: 'correct horse battery',
      FBRX_V_CORE_TOKEN_FILE: join(dir, 'none.token'),
    }),
    {},
  );
  admin = (await login('sam', 'correct horse battery')).token;
});
afterAll(async () => {
  await s.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('one account per person, in the directory', () => {
  it('makes the first administrator a person in Administrators, with no accounts on computers', async () => {
    expect(await person('sam')).toMatchObject({ console: 'admin', groups: ['administrators'], computers: [], fabrix: true, signIn: true, passwordWaiting: false });
    // Nothing moved on a new server.
    expect(((await req('GET', '/v1/directory', admin)).body as DirectoryStatus).moved).toBeNull();
  });

  it('moves an older version’s console accounts into the directory once, and they still sign in by their old names', async () => {
    const db = s.ctx.db;
    // As an older version left them: console accounts whose names do not fit the directory, and no directory yet.
    const now = new Date().toISOString();
    db.run('INSERT INTO users (id, username, name, password_hash, role, created_at) VALUES (?,?,?,?,?,?)', randomUUID(), 'Admin', 'The Admin', await hashPassword('admin password 1'), 'admin', now);
    db.run('INSERT INTO users (id, username, name, password_hash, role, created_at) VALUES (?,?,?,?,?,?)', randomUUID(), 'j.doe', 'Jo Doe, IT', await hashPassword('operator password'), 'operator', now);
    db.run("DELETE FROM settings WHERE key = 'directory.merged'");
    await s.ctx.directory.syncPeople();

    const st = (await req('GET', '/v1/directory', admin)).body as DirectoryStatus;
    expect(st.moved?.people).toEqual(
      expect.arrayContaining([
        { from: 'Admin', to: 'admin2', console: 'admin' },
        { from: 'j.doe', to: 'j-doe', console: 'operator' },
      ]),
    );
    expect(await person('admin2')).toMatchObject({ console: 'admin', groups: ['administrators'], computers: [], formerly: 'Admin', fullName: 'The Admin' });
    // A full name loses the characters account databases use as separators.
    expect(await person('j-doe')).toMatchObject({ console: 'operator', groups: [], computers: [], formerly: 'j.doe', fullName: 'Jo Doe IT' });
    // The old spelling and the new one both sign in.
    expect((await login('Admin', 'admin password 1')).status).toBe(200);
    expect((await login('admin2', 'admin password 1')).status).toBe(200);
    expect((await login('j.doe', 'operator password')).body.user).toMatchObject({ username: 'j-doe', role: 'operator' });

    // Once: syncing again moves nothing new, and an administrator puts the notice away.
    await s.ctx.directory.syncPeople();
    expect((await req('DELETE', '/v1/directory/moved', admin)).status).toBe(200);
    expect(((await req('GET', '/v1/directory', admin)).body as DirectoryStatus).moved).toBeNull();
  });

  it('gives each person their console access and Fabrix: operators set Fabrix, administrators the rest', async () => {
    // Someone with no console access: in the directory, signs in nowhere in the console.
    expect((await req('POST', '/v1/directory/users', admin, { username: 'riley', fullName: 'Riley', password: 'Riley-Pass-1234', computers: [] })).status).toBe(200);
    expect(await person('riley')).toMatchObject({ console: null, fabrix: true, signIn: true });
    const r1 = await login('riley', 'Riley-Pass-1234');
    expect(r1.status).toBe(403);
    expect(r1.body.error.message).toMatch(/no access to this console/);

    // Given viewer access, they sign in; taking it away ends their session.
    expect((await req('PUT', '/v1/directory/users/riley', admin, { console: 'viewer' })).status).toBe(200);
    const riley = (await login('riley', 'Riley-Pass-1234')).token;
    expect((await req('GET', '/v1/auth/me', riley)).status).toBe(200);
    // A viewer may not set Fabrix; an operator may, but not console access.
    expect((await req('PUT', '/v1/directory/users/riley/fabrix', riley, { on: false })).status).toBe(403);
    const op = (await login('j-doe', 'operator password')).token;
    expect((await req('PUT', '/v1/directory/users/riley/fabrix', op, { on: false })).body.user).toMatchObject({ fabrix: false });
    expect((await req('PUT', '/v1/directory/users/riley', op, { console: 'admin' })).status).toBe(403);
    expect((await req('PUT', '/v1/directory/users/riley', admin, { console: null })).status).toBe(200);
    expect((await req('GET', '/v1/auth/me', riley)).status).toBe(401);

    // Turned off: no sign-in at all.
    expect((await req('PUT', '/v1/directory/users/riley', admin, { enabled: false, console: 'viewer' })).status).toBe(200);
    expect((await login('riley', 'Riley-Pass-1234')).body.error.message).toMatch(/turned off/);
  });

  it('keeps every administrator from locking themselves or everyone out', async () => {
    expect((await req('PUT', '/v1/directory/users/sam', admin, { console: 'viewer' })).status).toBe(403);
    expect((await req('PUT', '/v1/directory/users/sam', admin, { enabled: false })).status).toBe(403);
    expect((await req('DELETE', '/v1/directory/users/sam', admin)).status).toBe(403);
    // With admin2 gone, sam is the last administrator: nobody can take that away.
    const other = (await login('admin2', 'admin password 1')).token;
    expect((await req('DELETE', '/v1/directory/users/admin2', admin)).status).toBe(200);
    expect((await req('GET', '/v1/auth/me', other)).status).toBe(401);
    expect(await person('admin2')).toBeUndefined();
  });

  it('makes the console’s own new accounts people too, and a moved person gets a password before any computer', async () => {
    expect((await req('POST', '/v1/users', admin, { username: 'olly', password: 'operator password', role: 'operator' })).status).toBe(200);
    expect(await person('olly')).toMatchObject({ console: 'operator', computers: [], passwordWaiting: false });
    // Names that do not fit the directory are refused for new accounts.
    expect((await req('POST', '/v1/users', admin, { username: 'o.k', password: 'operator password', role: 'viewer' })).status).toBe(400);
    // Accounts on computers start with a first password: olly has none yet.
    expect((await req('PUT', '/v1/directory/users/olly', admin, { computers: 'all' })).body.error.message).toMatch(/password first/);
    expect((await req('PUT', '/v1/directory/users/olly', admin, { computers: 'all', password: 'Olly-Pass-12345' })).body.user).toMatchObject({ computers: 'all', passwordWaiting: true });
    // The new password is the one this server checks too.
    expect((await login('olly', 'Olly-Pass-12345')).status).toBe(200);
  });
});
