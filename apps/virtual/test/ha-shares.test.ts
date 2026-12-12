import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { plainNames, SHARE_CHUNK, SHARE_TMP, ShareMirror, type ShareAccount } from '../src/ha/shares';
import { parseSmbpasswd } from '../src/files/system';

const dirs: string[] = [];
const mirrors: ShareMirror[] = [];
afterEach(() => {
  for (const m of mirrors.splice(0)) m.stop();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'fbrx-ha-shares-'));
  dirs.push(d);
  return d;
};

/** Two servers' share folders: the active one sends straight into the standby's (as over the pair's link). */
function pair(o: { accounts?: ShareAccount[]; reconcileMs?: number; beforePut?: () => Promise<void> } = {}) {
  const a = tmp();
  const b = tmp();
  const written: ShareAccount[][] = [];
  const log: string[] = [];
  const standby = new ShareMirror({ root: b, send: async () => ({}), names: plainNames, accounts: { read: async () => [], write: async (l) => void written.push(l) }, log: (_l, m) => log.push(m) });
  let down = false;
  let role = true;
  const sent: string[] = [];
  const active = new ShareMirror({
    root: a,
    send: async (p) => {
      if (down) throw new Error('the standby is away');
      // A standby without the files role answers as HaService does.
      if (!role) return { absent: true };
      sent.push((p as { kind: string }).kind);
      if ((p as { kind: string }).kind === 'put') await o.beforePut?.();
      // As over the wire: what arrives is what JSON carries.
      return standby.receive(JSON.parse(JSON.stringify(p)));
    },
    names: plainNames,
    accounts: { read: async () => o.accounts ?? [], write: async () => undefined },
    log: (_l, m) => log.push(m),
    settleMs: 40,
    reconcileMs: o.reconcileMs,
  });
  mirrors.push(active, standby);
  return { a, b, active, standby, written, sent, log, setDown: (v: boolean) => void (down = v), setRole: (v: boolean) => void (role = v) };
}

const read = (p: string) => readFileSync(p, 'utf8');
const until = async (f: () => boolean, ms = 8000) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 25))) if (f()) return;
  throw new Error('timed out');
};

// FBRX Server is Linux: the shares keep Unix permissions, owners and links, which Windows does not.
describe.skipIf(process.platform === 'win32')('High availability: the file shares on the standby', () => {
  it('copies everything on becoming active, then each save about a second behind', async () => {
    const { a, b, active } = pair();
    mkdirSync(join(a, 'Office', 'Invoices'), { recursive: true });
    writeFileSync(join(a, 'Office', 'Invoices', 'march.txt'), 'paid');
    chmodSync(join(a, 'Office', 'Invoices', 'march.txt'), 0o640);
    // Something only the standby has (from before it was away) goes.
    mkdirSync(join(b, 'Old'), { recursive: true });
    writeFileSync(join(b, 'Old', 'stale.txt'), 'gone');
    active.setActive(true);
    expect(await active.flush(5000)).toBe(true);
    expect(read(join(b, 'Office', 'Invoices', 'march.txt'))).toBe('paid');
    expect(statSync(join(b, 'Office', 'Invoices', 'march.txt')).mode & 0o777).toBe(0o640);
    expect(Math.floor(statSync(join(b, 'Office', 'Invoices', 'march.txt')).mtimeMs)).toBe(Math.floor(statSync(join(a, 'Office', 'Invoices', 'march.txt')).mtimeMs));
    expect(existsSync(join(b, 'Old'))).toBe(false);
    expect(active.view()).toMatchObject({ name: 'shares', state: 'caught-up', behind: 0 });

    // A save, a change, a delete and a folder moved whole: the standby follows within about a second.
    writeFileSync(join(a, 'Office', 'notes.txt'), 'first');
    await until(() => existsSync(join(b, 'Office', 'notes.txt')) && read(join(b, 'Office', 'notes.txt')) === 'first', 3000);
    writeFileSync(join(a, 'Office', 'notes.txt'), 'second, longer');
    unlinkSync(join(a, 'Office', 'Invoices', 'march.txt'));
    renameSync(join(a, 'Office', 'Invoices'), join(a, 'Office', 'Paid'));
    await until(() => existsSync(join(b, 'Office', 'notes.txt')) && read(join(b, 'Office', 'notes.txt')) === 'second, longer' && existsSync(join(b, 'Office', 'Paid')) && !existsSync(join(b, 'Office', 'Invoices')), 3000);
    expect(await active.flush(3000)).toBe(true);
  }, 20_000);

  it('sends a big file in parts and puts it in place only whole', async () => {
    const { a, b, active } = pair();
    mkdirSync(join(a, 'Media'));
    const big = Buffer.alloc(SHARE_CHUNK * 2 + 12345);
    for (let i = 0; i < big.length; i += 4096) big[i] = i % 251;
    writeFileSync(join(a, 'Media', 'video.bin'), big);
    active.setActive(true);
    expect(await active.flush(10_000)).toBe(true);
    expect(readFileSync(join(b, 'Media', 'video.bin')).equals(big)).toBe(true);
    // No part left behind.
    expect(readdirSync(join(b, 'Media'))).toEqual(['video.bin']);
  }, 20_000);

  it('never calls the standby caught up while a file is still on its way (before a switchover)', async () => {
    let held = false;
    let release: (() => void) | null = null;
    const { a, b, active } = pair({ beforePut: () => (held ? new Promise<void>((r) => (release = r)) : Promise.resolve()) });
    mkdirSync(join(a, 'Docs'));
    active.setActive(true);
    expect(await active.flush(5000)).toBe(true);
    held = true;
    writeFileSync(join(a, 'Docs', 'late.txt'), 'on its way');
    // The copy's own round has taken it and is sending it.
    await until(() => release !== null);
    expect(active.caughtUp()).toBe(false);
    expect(await active.flush(300)).toBe(false);
    held = false;
    release!();
    expect(await active.flush(5000)).toBe(true);
    expect(read(join(b, 'Docs', 'late.txt'))).toBe('on its way');
  }, 20_000);

  it('waits for the standby when it is away, says how far behind it is, and catches up', async () => {
    const { a, b, active, setDown } = pair();
    mkdirSync(join(a, 'Office'));
    active.setActive(true);
    expect(await active.flush(5000)).toBe(true);
    setDown(true);
    writeFileSync(join(a, 'Office', 'while-away.txt'), 'kept');
    await until(() => active.view().state !== 'caught-up', 3000);
    expect(active.caughtUp()).toBe(false);
    expect(active.view().behind).toBeGreaterThan(0);
    setDown(false);
    expect(await active.flush(15_000)).toBe(true);
    expect(read(join(b, 'Office', 'while-away.txt'))).toBe('kept');
  }, 30_000);

  it('gives the standby the share accounts (their hashes), and again when they change', async () => {
    const accounts: ShareAccount[] = [{ name: 'riley', ntHash: 'A'.repeat(32), enabled: true }];
    const { active, written } = pair({ accounts });
    active.setActive(true);
    expect(await active.flush(5000)).toBe(true);
    expect(written.at(-1)).toEqual(accounts);
    accounts.push({ name: 'sam2', ntHash: 'B'.repeat(32), enabled: false });
    active.accountsChanged();
    expect(await active.flush(5000)).toBe(true);
    expect(written.at(-1)!.map((x) => x.name)).toEqual(['riley', 'sam2']);
    // pdbedit -L -w, as Samba writes it.
    expect(parseSmbpasswd('riley:1001:XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX:8846F7EAEE8FB117AD06BDD830B7586C:[U          ]:LCT-6560D2F1:\nold:1002:XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX:8846F7EAEE8FB117AD06BDD830B7586C:[DU         ]:LCT-6560D2F1:\n')).toEqual([
      { name: 'riley', ntHash: '8846F7EAEE8FB117AD06BDD830B7586C', enabled: true },
      { name: 'old', ntHash: '8846F7EAEE8FB117AD06BDD830B7586C', enabled: false },
    ]);
  });

  it('writes nothing outside the shares, nor through a link, nor a half-sent file', async () => {
    const { b, standby } = pair();
    const outside = tmp();
    await expect(standby.receive({ kind: 'del', p: '../escape' })).rejects.toThrow();
    await expect(standby.receive({ kind: 'dir', p: '/etc/x', mode: 0o755, u: '0', g: '0' })).rejects.toThrow();
    await expect(standby.receive({ kind: 'dir', p: `Office/${SHARE_TMP}x`, mode: 0o755, u: '0', g: '0' })).rejects.toThrow();
    symlinkSync(outside, join(b, 'Sneaky'));
    await expect(standby.receive({ kind: 'put', p: 'Sneaky/x.txt', id: 'abcdefgh1', offset: 0, data: Buffer.from('no').toString('base64'), done: { size: 2, sha256: createHash('sha256').update('no').digest('hex'), mtime: Date.now(), mode: 0o644, u: '0', g: '0' } })).rejects.toThrow(/link/);
    expect(existsSync(join(outside, 'x.txt'))).toBe(false);
    // A file whose parts do not add up is not put in place.
    mkdirSync(join(b, 'Office'));
    await expect(standby.receive({ kind: 'put', p: 'Office/a.txt', id: 'abcdefgh2', offset: 0, data: Buffer.from('hello').toString('base64'), done: { size: 5, sha256: '0'.repeat(64), mtime: Date.now(), mode: 0o644, u: '0', g: '0' } })).rejects.toThrow(/whole/);
    expect(existsSync(join(b, 'Office', 'a.txt'))).toBe(false);
  });

  it('shows the shares as not copied while the standby has no file server role, and copies them once it has', async () => {
    const { a, b, active, setRole } = pair({ reconcileMs: 400 });
    mkdirSync(join(a, 'Office'));
    writeFileSync(join(a, 'Office', 'x.txt'), 'x');
    setRole(false);
    active.setActive(true);
    await until(() => active.view().state === 'absent', 3000);
    // Nothing waits on it: a switchover goes ahead, and no alert says it falls behind.
    expect(active.caughtUp()).toBe(true);
    expect(await active.flush(500)).toBe(true);
    setRole(true);
    await until(() => existsSync(join(b, 'Office', 'x.txt')), 5000);
    expect(await active.flush(3000)).toBe(true);
    // The pump that copied it may still be finishing; the state follows within a moment.
    await until(() => active.view().state === 'caught-up', 5000);
  }, 20_000);

  it('does nothing when this server is not the active one', async () => {
    const { a, b, active, sent } = pair();
    mkdirSync(join(a, 'Office'));
    writeFileSync(join(a, 'Office', 'x.txt'), 'x');
    await new Promise((r) => setTimeout(r, 300));
    expect(sent).toEqual([]);
    expect(existsSync(join(b, 'Office'))).toBe(false);
    expect(active.caughtUp()).toBe(true);
  });
});
