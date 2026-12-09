import { createServer, type Server } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { AI_NODE_NETWORK, AI_NODE_SETUP_PORT, type NodePreset } from '@fbrx/shared';

/**
 * An AI Node's first-start setup (2.8.0). The node image (FBRX with the AI role only) carries cloud-init; a node's
 * serial number names where to fetch its setup (NoCloud: "ds=nocloud;s=<address>"), on its own network's gateway, and
 * only with its own secret in the address. The setup tells the node which agent it is for, the token this server calls
 * its FBRX core with, where the server is, and its preset; the image's fbrx-ai-node-setup applies it. Nobody signs in
 * to a node: no password, no SSH key, and the console opens its screen.
 */

export interface NodeSetup {
  agentId: string;
  /** In the setup's address: only this node's serial number has it. */
  secret: string;
  /** What this server calls the node's FBRX core with (its console token). */
  token: string;
  preset: NodePreset;
}

/** The address a node's serial number names: its setup, on the gateway, with its secret. */
export const nodeSetupAddress = (n: Pick<NodeSetup, 'agentId' | 'secret'>, base = `http://${AI_NODE_NETWORK.gateway}:${AI_NODE_SETUP_PORT}`) => `${base}/n/${n.agentId}/${n.secret}/`;
/** The node's serial number: cloud-init's NoCloud seed, from the network. */
export const nodeSerial = (n: Pick<NodeSetup, 'agentId' | 'secret'>, base?: string) => `ds=nocloud;s=${nodeSetupAddress(n, base)}`;

export function nodeMetaData(n: Pick<NodeSetup, 'agentId'>): string {
  return `instance-id: fbrx-ai-node-${n.agentId}\nlocal-hostname: ai-node-${n.agentId}\n`;
}

/** The node's cloud-config: its settings in one root-only file, no way to sign in, and FBRX's setup run once. */
export function nodeUserData(n: NodeSetup, server = `http://${AI_NODE_NETWORK.gateway}:${AI_NODE_SETUP_PORT}`): string {
  const settings = JSON.stringify({ agent: n.agentId, token: n.token, server, preset: n.preset });
  return [
    '#cloud-config',
    `hostname: ai-node-${n.agentId}`,
    'ssh_pwauth: false',
    'disable_root: true',
    'users: []',
    'write_files:',
    '  - path: /etc/fbrx-ai-node/node.json',
    "    permissions: '0600'",
    '    owner: root:root',
    '    content: |',
    `      ${settings}`,
    'runcmd:',
    '  - [ /usr/local/sbin/fbrx-ai-node-setup ]',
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
