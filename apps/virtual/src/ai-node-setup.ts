import { createServer, type Server } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { AI_NODE_NETWORK, AI_NODE_PROVIDER_PORT, AI_NODE_PROXY_PORT, AI_NODE_SETUP_PORT, type NodePreset } from '@fbrx/shared';

/**
 * An AI Node's first-start setup (2.8.0). The FBRX Server Node image carries cloud-init; a node's serial number names
 * where to fetch its setup (NoCloud: "ds=nocloud;s=<address>"), on its own network's gateway, and only with its own
 * secret in the address. The setup tells the node which agent it is for, the token this server calls it with, the token
 * it calls this server with, where the server is, and its preset; the image's fbrx-server-node-setup applies it. A node
 * has no local passwords and no SSH: people sign in to it with their accounts in this server's directory, checked by
 * the server.
 */

export interface NodeSetup {
  agentId: string;
  /** In the setup's address: only this node's serial number has it. */
  secret: string;
  /** What this server calls the node's FBRX with (its console token). */
  token: string;
  /** What the node calls this server with: for its updates, its alerts and its people's sign-ins. */
  serverToken: string;
  /** The node console's certificate and key, made by this server: it trusts that certificate alone for this node. */
  tls: { cert: string; key: string };
  preset: NodePreset;
}

/** The address a node's serial number names: its setup, on the gateway, with its secret. */
export const nodeSetupAddress = (n: Pick<NodeSetup, 'agentId' | 'secret'>, base = `http://${AI_NODE_NETWORK.gateway}:${AI_NODE_SETUP_PORT}`) => `${base}/n/${n.agentId}/${n.secret}/`;
/** The node's serial number: cloud-init's NoCloud seed, from the network. */
export const nodeSerial = (n: Pick<NodeSetup, 'agentId' | 'secret'>, base?: string) => `ds=nocloud;s=${nodeSetupAddress(n, base)}`;

export function nodeMetaData(n: Pick<NodeSetup, 'agentId'>): string {
  return `instance-id: fbrx-server-node-${n.agentId}\nlocal-hostname: ai-node-${n.agentId}\n`;
}

/** A file's lines under cloud-config's "content: |". */
const indented = (text: string) => text.trim().split('\n').map((l) => `      ${l}`);

/**
 * The node's cloud-config: its settings in one root-only file, its console's certificate (made by this server), no
 * local accounts, and FBRX's setup run once.
 */
export function nodeUserData(n: NodeSetup, server = `http://${AI_NODE_NETWORK.gateway}:${AI_NODE_SETUP_PORT}`): string {
  // Its apps' provider and the web proxy, on the same address as its setup.
  const host = new URL(server).host.replace(/:\d+$/, '');
  const settings = JSON.stringify({ agent: n.agentId, token: n.token, serverToken: n.serverToken, server, preset: n.preset, providers: `http://${host}:${AI_NODE_PROVIDER_PORT}`, proxy: `http://${host}:${AI_NODE_PROXY_PORT}` });
  return [
    '#cloud-config',
    `hostname: ai-node-${n.agentId}`,
    'ssh_pwauth: false',
    'disable_root: true',
    'users: []',
    'write_files:',
    '  - path: /etc/fbrx-server-node/node.json',
    "    permissions: '0600'",
    '    owner: root:root',
    '    content: |',
    `      ${settings}`,
    '  - path: /var/lib/fbrx-virtual/tls/virtual.crt',
    "    permissions: '0644'",
    '    owner: root:root',
    '    content: |',
    ...indented(n.tls.cert),
    '  - path: /var/lib/fbrx-virtual/tls/virtual.key',
    "    permissions: '0600'",
    '    owner: root:root',
    '    content: |',
    ...indented(n.tls.key),
    'runcmd:',
    '  - [ /usr/local/sbin/fbrx-server-node-setup ]',
    '',
  ].join('\n');
}

const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/**
 * Serves each node its setup, on the nodes' gateway only (plain HTTP: the network is the server's and the node's
 * alone). A wrong secret, an unknown node or anything else is a plain 404, and nothing is logged with the secret.
 */
export class NodeSetupServer {
  private server: Server | null = null;

  constructor(private readonly o: { setup: (agentId: string) => NodeSetup | null; host?: string; port?: number; log?: (msg: string) => void }) {}

  /** Listens on the gateway (once the nodes' network is up); a second call does nothing. */
  async listen(): Promise<number> {
    if (this.server) return (this.server.address() as { port: number }).port;
    const server = createServer((req, res) => {
      const m = /^\/n\/([a-z0-9-]{1,40})\/([A-Za-z0-9_-]{16,128})\/(meta-data|user-data|vendor-data|network-config)$/.exec(req.url ?? '');
      const n = m && req.method === 'GET' ? this.o.setup(m[1]!) : null;
      if (!m || !n || !same(n.secret, m[2]!)) {
        res.writeHead(404).end();
        return;
      }
      const body = m[3] === 'meta-data' ? nodeMetaData(n) : m[3] === 'user-data' ? nodeUserData(n) : '';
      if (m[3] === 'network-config') {
        // DHCP on its one network card (the image's own default): nothing to say.
        res.writeHead(404).end();
        return;
      }
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' }).end(body);
      this.o.log?.(`AI Node ${n.agentId} read its ${m[3]}`);
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(this.o.port ?? AI_NODE_SETUP_PORT, this.o.host ?? AI_NODE_NETWORK.gateway, () => resolve());
    });
    this.server = server;
    return (server.address() as { port: number }).port;
  }

  close(): Promise<void> {
    const s = this.server;
    this.server = null;
    return s ? new Promise((r) => s.close(() => r())) : Promise.resolve();
  }
}
