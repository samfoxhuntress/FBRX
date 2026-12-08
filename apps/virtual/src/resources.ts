import { serverReserveMb, type ResourceHolder, type ServerResources, type VmState } from '@fbrx/shared';
import { hostInfo } from './host';
import type { VirtualContext } from './context';

/** A machine in these states holds its cores and memory; stopped, suspended to disk or crashed, it holds nothing. */
const HOLDING: VmState[] = ['running', 'paused', 'shutting-down'];

/**
 * What this server has and what its machines hold (2.8.0): the virtual machines, and the agents set to run in an AI
 * Node (none runs yet: nodes come later in 2.8.0, so they hold nothing until then). One count for the Overview, the
 * agent editor and, with the hives, the caps.
 */
export async function serverResources(ctx: VirtualContext): Promise<ServerResources> {
  const [host, vms, pools] = await Promise.all([hostInfo(ctx.hv, ctx.version, ctx.config.sysRoot), ctx.hv.listVms(), ctx.hv.pools().catch(() => [])]);
  const images = pools.find((p) => p.role === 'images');
  const holders: ResourceHolder[] = [
    ...vms.map((v): ResourceHolder => ({ id: v.id, name: v.name, kind: 'vm', running: HOLDING.includes(v.state), cores: v.cpus, memoryMb: v.memoryMb, diskGb: v.diskGb })),
    ...ctx.agents
      .list()
      .filter((a) => a.node)
      .map((a): ResourceHolder => ({ id: `agent:${a.id}`, name: a.name, kind: 'node', running: false, cores: a.node!.cores, memoryMb: a.node!.memoryGb * 1024, diskGb: a.node!.diskGb })),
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
