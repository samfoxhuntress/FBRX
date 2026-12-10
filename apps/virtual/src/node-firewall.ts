import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AI_NODE_NETWORK, AI_NODE_PROVIDER_PORT, AI_NODE_PROXY_PORT, AI_NODE_SETUP_PORT } from '@fbrx/shared';
import type { NftRunner } from './mesh-mark';

/**
 * What the AI Nodes reach of this server (2.8.0): their setup, the gateway to their AI providers and the web proxy, on
 * the gateway's address, and nothing else (no SSH, no console, no DNS). Their network has no route out and keeps the
 * nodes from one another; this table closes the server itself to them, after every restart of FBRX Virtual.
 */
export function nodeFirewallScript(bridge: string = AI_NODE_NETWORK.bridge, gateway: string = AI_NODE_NETWORK.gateway): string {
  const from = `iifname "${bridge}"`;
  return [
    // Made first, so the delete below finds it the first time too: the table is replaced as a whole, at once.
    'table inet fbrx_ai_nodes {}',
    'delete table inet fbrx_ai_nodes',
    'table inet fbrx_ai_nodes {',
    '  chain input {',
    '    type filter hook input priority filter - 5; policy accept;',
    `    ${from} ct state established,related accept`,
    // An address from the network's DHCP.
    `    ${from} udp dport 67 accept`,
    `    ${from} ip daddr ${gateway} tcp dport { ${AI_NODE_SETUP_PORT}, ${AI_NODE_PROVIDER_PORT}, ${AI_NODE_PROXY_PORT} } accept`,
    `    ${from} drop`,
    '  }',
    '  chain forward {',
    '    type filter hook forward priority filter - 5; policy accept;',
    `    ${from} drop`,
    `    oifname "${bridge}" drop`,
    '  }',
    '}',
    '',
  ].join('\n');
}

/** Puts the table in place (it does not outlive a restart of the server, so FBRX Virtual puts it back each time). */
export async function applyNodeFirewall(nft: NftRunner): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'fbrx-ai-nodes-'));
  try {
    const file = join(dir, 'ai-nodes.nft');
    writeFileSync(file, nodeFirewallScript(), { mode: 0o600 });
    const r = await nft(['-f', file]);
    if (r.code !== 0) throw new Error(`nft: ${(r.err || r.out).trim().slice(0, 300) || 'failed'}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
