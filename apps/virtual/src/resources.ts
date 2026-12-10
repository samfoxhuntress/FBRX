import { SERVER_NODE_SYSTEM_GB, serverReserveMb, type ResourceHolder, type ServerResources, type VmState } from '@fbrx/shared';
import { hostInfo } from './host';
import type { VirtualContext } from './context';

/** A machine in these states holds its cores and memory; stopped, suspended to disk or crashed, it holds nothing. */
const HOLDING: VmState[] = ['running', 'paused', 'shutting-down'];

/**
 * What this server has and what its machines hold (2.8.0): the virtual machines and the AI Nodes, and the agents set
 * to run in a node not made yet (holding nothing until it starts). One count for the Overview, the agent editor, the
 * nodes' starts and, with the hives, the caps.
 */
export async function serverResources(ctx: VirtualContext): Promise<ServerResources> {
  const [host, vms, pools] = await Promise.all([hostInfo(ctx.hv, ctx.version, ctx.config.sysRoot), ctx.hv.listVms(), ctx.hv.pools().catch(() => [])]);
  const images = pools.find((p) => p.role === 'images');
  // A node's machine counts as the node; an agent whose node is not made yet counts too, holding nothing.
  const agents = ctx.agents.list();
  const made = new Set(vms.map((v) => v.aiNode).filter(Boolean));
  const holders: ResourceHolder[] = [
    ...vms.map((v): ResourceHolder => ({ id: v.id, name: v.aiNode ? (agents.find((a) => a.id === v.aiNode)?.name ?? v.name) : v.name, kind: v.aiNode ? 'node' : 'vm', running: HOLDING.includes(v.state), cores: v.cpus, memoryMb: v.memoryMb, diskGb: v.diskGb })),
    ...agents
      .filter((a) => a.node && !made.has(a.id))
      .map((a): ResourceHolder => ({ id: `agent:${a.id}`, name: a.name, kind: 'node', running: false, cores: a.node!.cores, memoryMb: a.node!.memoryGb * 1024, diskGb: SERVER_NODE_SYSTEM_GB + a.node!.diskGb })),
  ];
  const holding = holders.filter((h) => h.running);
  const held = { cores: holding.reduce((n, h) => n + h.cores, 0), memoryMb: holding.reduce((n, h) => n + h.memoryMb, 0) };
  const reserveMb = serverReserveMb(host.memory.totalMb);
  return {
    host: { threads: host.cpu.threads, memoryMb: host.memory.totalMb, diskGb: images?.capacityGb ?? null, diskFreeGb: images?.availableGb ?? null },
    reserveMb,
    held,
    free: { cores: Math.max(0, host.cpu.threads - held.cores), memoryMb: Math.max(0, host.memory.totalMb - reserveMb - held.memoryMb) },
    holders,
  };
}
