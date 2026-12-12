import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
// @ts-expect-error: a plain .mjs script, with no types of its own
import { ON_DATA, appEnv, readSettings, rollback, setup, withEnv, withMounts } from '../../../scripts/server/fbrx-server-node-setup.mjs';

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const good = { agent: 'coder', token: `fbrx_node_${'a'.repeat(43)}`, serverToken: `fbrx_nodesrv_${'b'.repeat(43)}`, server: 'http://10.88.0.1:9445', preset: 'supervised', providers: 'http://10.88.0.1:9446', proxy: 'http://10.88.0.1:9447' };

describe('The FBRX Server Node’s first-start setup', () => {
  it('takes only settings the server could have written', () => {
    expect(readSettings(JSON.stringify(good))).toEqual(good);
    expect(readSettings(JSON.stringify({ ...good, server: 'http://10.88.0.1:9445/n/x/' })).server).toBe('http://10.88.0.1:9445');
    expect(() => readSettings('nope')).toThrow('node.json is not JSON');
    expect(() => readSettings(JSON.stringify({ ...good, agent: '../root' }))).toThrow('names no agent');
    expect(() => readSettings(JSON.stringify({ ...good, token: 'x' }))).toThrow('no token for the server to call this node with');
    expect(() => readSettings(JSON.stringify({ ...good, serverToken: good.token }))).toThrow('no token for this node to call its server with');
    expect(() => readSettings(JSON.stringify({ ...good, server: 'file:///etc/passwd' }))).toThrow('no server address');
    expect(() => readSettings(JSON.stringify({ ...good, preset: 'open' }))).toThrow('no preset');
    expect(() => readSettings(JSON.stringify({ ...good, proxy: 'socks5://10.88.0.1:1080' }))).toThrow("node.json's proxy is not an address");
    // An earlier server told its nodes no provider or proxy.
    const { providers: _p, proxy: _x, ...older } = good;
    expect(readSettings(JSON.stringify(older))).toEqual(older);
  });

  it('asks its server to go back to the version before (sudo fbrx-server update rollback)', async () => {
    const root = mkdtempSync(join(tmpdir(), 'fbrx-node-rollback-'));
    dirs.push(root);
    const settings = join(root, 'node.json');
    writeFileSync(settings, JSON.stringify(good));
    const asked: Array<{ url: string; method: string; key: string }> = [];
    const fetchImpl = async (url: string, init: { method: string; headers: Record<string, string> }) => {
      asked.push({ url, method: init.method, key: init.headers['x-api-key']! });
      return asked.length === 1 ? new Response(JSON.stringify({ from: '2.8.1', to: '2.8.0' }), { status: 202 }) : new Response(JSON.stringify({ error: { message: 'This server keeps no FBRX Server Node before 2.8.0' } }), { status: 409 });
    };
    expect(await rollback({ paths: { settings }, fetchImpl })).toEqual({ from: '2.8.1', to: '2.8.0' });
    expect(asked[0]).toEqual({ url: 'http://10.88.0.1:9446/a/coder/rollback', method: 'POST', key: good.serverToken });
    await expect(rollback({ paths: { settings }, fetchImpl })).rejects.toThrow('This server keeps no FBRX Server Node before 2.8.0');
  });

  it('keeps the agent’s folders and the node’s terminal recordings on the data disk', () => {
    expect(ON_DATA.map((d: { dir: string }) => d.dir)).toEqual(['/var/lib/fbrx-core', '/var/lib/fbrx-hermes', '/var/lib/fbrx-virtual/terminal']);
  });

  it('points every app at its server for its AI provider, with the node’s token in the key’s place, and the web through the proxy', () => {
    const env = appEnv(readSettings(JSON.stringify(good)));
    const base = 'http://10.88.0.1:9446/p/coder';
    const proxy = `http://coder:${good.serverToken}@10.88.0.1:9447`;
    expect(env).toEqual({
      ANTHROPIC_BASE_URL: base,
      ANTHROPIC_API_KEY: good.serverToken,
      OPENAI_BASE_URL: base,
      OPENAI_API_KEY: good.serverToken,
      CODEX_API_KEY: good.serverToken,
      GOOGLE_GEMINI_BASE_URL: base,
      GEMINI_API_KEY: good.serverToken,
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      NO_PROXY: '10.88.0.1,localhost,127.0.0.1,::1',
      no_proxy: '10.88.0.1,localhost,127.0.0.1,::1',
      HTTPS_PROXY: proxy,
      HTTP_PROXY: proxy,
      https_proxy: proxy,
      http_proxy: proxy,
    });
    // No key of any provider, ever: only the token the node calls its server with.
    expect(Object.values(env).join(' ')).not.toMatch(/sk-|AIza/);
    const { providers: _p, proxy: _x, ...older } = good;
    expect(appEnv(readSettings(JSON.stringify(older)))).toEqual({});
  });

  it('mounts the data disk and the agent’s folders on it, in place of earlier lines', () => {
    const before = '# /etc/fstab\nUUID=root / ext4 errors=remount-ro 0 1\nUUID=old /var/lib/fbrx-node ext4 defaults 0 2\n';
    const after = withMounts(before, 'new-uuid');
    expect(after).toBe(
      [
        '# /etc/fstab',
        'UUID=root / ext4 errors=remount-ro 0 1',
        'UUID=new-uuid /var/lib/fbrx-node ext4 defaults,nofail 0 2',
        '/var/lib/fbrx-node/core /var/lib/fbrx-core none bind,nofail,x-systemd.requires-mounts-for=/var/lib/fbrx-node 0 0',
        '/var/lib/fbrx-node/hermes /var/lib/fbrx-hermes none bind,nofail,x-systemd.requires-mounts-for=/var/lib/fbrx-node 0 0',
        '/var/lib/fbrx-node/terminal /var/lib/fbrx-virtual/terminal none bind,nofail,x-systemd.requires-mounts-for=/var/lib/fbrx-node 0 0',
        '',
      ].join('\n'),
    );
    expect(withMounts(after, 'new-uuid')).toBe(after);
    expect(withEnv('A=1\nFBRX_V_ROLES=virtual,ai\n', { FBRX_V_ROLES: 'node,ai', FBRX_V_NODE_SETTINGS: '/etc/x.json' })).toBe('A=1\nFBRX_V_ROLES=node,ai\nFBRX_V_NODE_SETTINGS=/etc/x.json\n');
  });

  it('formats a new data disk, finds the agent’s data on a kept one, locks the node down and starts FBRX', () => {
    const root = mkdtempSync(join(tmpdir(), 'fbrx-node-setup-'));
    dirs.push(root);
    const at = (p: string) => join(root, p);
    for (const d of ['etc/fbrx-server-node', 'etc/fbrx-virtual', 'etc/fbrx-core', 'dev', 'var/lib/fbrx-core', 'var/lib/fbrx-hermes']) mkdirSync(at(d), { recursive: true });
    writeFileSync(at('etc/fbrx-core/fbrx-core.env'), 'FBRX_SERVER_ROLES=node,ai\n');
    writeFileSync(at('etc/fbrx-server-node/node.json'), JSON.stringify(good));
    writeFileSync(at('etc/fbrx-virtual/fbrx-virtual.env'), 'FBRX_V_PORT=9443\nFBRX_V_ROLES=node,ai\n');
    writeFileSync(at('etc/fstab'), 'UUID=root / ext4 errors=remount-ro 0 1\n');
    writeFileSync(at('etc/fbrx-server-release'), 'NAME="FBRX Server"\nVERSION="2.8.0"\n');
    writeFileSync(at('dev/data'), '');
    writeFileSync(at('var/lib/fbrx-core/settings.json'), '{"first":true}');
    const paths = { settings: at('etc/fbrx-server-node/node.json'), dataDisk: at('dev/data'), data: at('var/lib/fbrx-node'), fstab: at('etc/fstab'), virtualEnv: at('etc/fbrx-virtual/fbrx-virtual.env'), coreEnv: at('etc/fbrx-core/fbrx-core.env'), release: at('etc/fbrx-server-release') };
    const onData = [
      { dir: at('var/lib/fbrx-core'), sub: 'core', owner: 'fbrx-core', mode: '0700' },
      { dir: at('var/lib/fbrx-hermes'), sub: 'hermes', owner: 'fbrx-hermes', mode: '0700' },
    ];
    let fs = '';
    const calls: string[] = [];
    const run = (cmd: string, args: string[]) => {
      calls.push([cmd, ...args.map((a) => a.replace(root, '').replace(/\\/g, '/'))].join(' '));
      if (cmd === 'blkid') return args.includes('TYPE') ? fs : 'data-uuid\n';
      if (cmd === 'mkfs.ext4') fs = 'ext4\n';
      if (cmd === 'cp') cpSync(args[1]!.replace(/\/\.$/, ''), args[2]!, { recursive: true });
      return '';
    };
    const first = setup({ run, paths, onData });
    expect(first).toMatchObject({ agent: 'coder', preset: 'supervised', version: '2.8.0', freshData: true });
    expect(calls).toEqual([
      'blkid -o value -s TYPE /dev/data',
      'mkfs.ext4 -q -L fbrx-data /dev/data',
      'blkid -o value -s UUID /dev/data',
      'umount /var/lib/fbrx-node',
      'mount /var/lib/fbrx-node',
      'cp -a /var/lib/fbrx-core/. /var/lib/fbrx-node/core',
      'umount /var/lib/fbrx-core',
      'mount /var/lib/fbrx-core',
      'chown -R fbrx-core:fbrx-core /var/lib/fbrx-node/core',
      'chmod 0700 /var/lib/fbrx-node/core',
      'cp -a /var/lib/fbrx-hermes/. /var/lib/fbrx-node/hermes',
      'umount /var/lib/fbrx-hermes',
      'mount /var/lib/fbrx-hermes',
      'chown -R fbrx-hermes:fbrx-hermes /var/lib/fbrx-node/hermes',
      'chmod 0700 /var/lib/fbrx-node/hermes',
      'systemctl mask --now ssh.service ssh.socket',
      'passwd -l root',
      'systemctl daemon-reload',
      'systemctl restart fbrx-core.service',
      'systemctl restart fbrx-virtual.service',
    ]);
    expect(readFileSync(at('etc/fstab'), 'utf8')).toContain(`UUID=data-uuid ${at('var/lib/fbrx-node')} ext4 defaults,nofail 0 2`);
    expect(readFileSync(at('var/lib/fbrx-node/core/settings.json'), 'utf8')).toBe('{"first":true}');
    expect(readFileSync(at('etc/fbrx-virtual/fbrx-virtual.env'), 'utf8')).toBe(`FBRX_V_PORT=9443\nFBRX_V_ROLES=node,ai\nFBRX_V_NODE_SETTINGS=${at('etc/fbrx-server-node/node.json')}\n`);
    const coreEnv = readFileSync(at('etc/fbrx-core/fbrx-core.env'), 'utf8');
    expect(coreEnv.startsWith('FBRX_SERVER_ROLES=node,ai\nFBRX_NODE=1\nANTHROPIC_BASE_URL=http://10.88.0.1:9446/p/coder\n')).toBe(true);
    expect(coreEnv).toContain(`\nHTTPS_PROXY=http://coder:${good.serverToken}@10.88.0.1:9447\n`);
    // The node's token is in it: root only (Windows has no such modes).
    if (process.platform !== 'win32') expect(statSync(at('etc/fbrx-core/fbrx-core.env')).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(at('var/lib/fbrx-node/setup.json'), 'utf8'))).toMatchObject({ agent: 'coder', freshData: true });

    // Rebuilt: a new system with the image's first settings, the agent's data disk as it was. Nothing is formatted or
    // copied over the agent's data.
    writeFileSync(at('var/lib/fbrx-node/core/memory.json'), '{"remembers":true}');
    writeFileSync(at('var/lib/fbrx-core/settings.json'), '{"first":true,"image":"newer"}');
    calls.length = 0;
    expect(setup({ run, paths, onData })).toMatchObject({ freshData: false });
    expect(calls.some((c) => c.startsWith('mkfs') || c.startsWith('cp '))).toBe(false);
    expect(readFileSync(at('var/lib/fbrx-node/core/memory.json'), 'utf8')).toBe('{"remembers":true}');
    expect(readFileSync(at('var/lib/fbrx-node/core/settings.json'), 'utf8')).toBe('{"first":true}');

    // A disk with something else on it is left alone.
    fs = 'xfs\n';
    expect(() => setup({ run, paths, onData })).toThrow("The data disk holds xfs, not FBRX's ext4: left as it is");

    // No data disk (an older server): the agent's data stays on the system disk, and the node still starts.
    rmSync(at('dev/data'));
    calls.length = 0;
    const logs: string[] = [];
    setup({ run, paths, onData, log: (m: string) => logs.push(m) });
    expect(calls.filter((c) => c.startsWith('mount') || c.startsWith('blkid'))).toEqual([]);
    expect(calls).toContain('systemctl restart fbrx-core.service');
    expect(logs).toContain('No data disk: the agent’s data stays on the system disk (a Rebuild loses it)');
    expect(existsSync(at('var/lib/fbrx-node/setup.json'))).toBe(true);

    // Not made by a server: nothing is done.
    calls.length = 0;
    expect(() => setup({ run, paths: { ...paths, settings: at('etc/none.json') }, onData })).toThrow(/^No .*none\.json: an FBRX Server writes it when it makes a node/);
    expect(calls).toEqual([]);
  });
});
