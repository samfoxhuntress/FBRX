import type { FastifyBaseLogger, FastifyReply, FastifyRequest } from 'fastify';
import type { AvailabilityLog, AvailabilityPart } from './availability';
import type { ServerAlerts } from './alerts/service';
import type { VirtualRole, VirtualUser } from '@fbrx/shared';
import type { Db } from '@fbrx/shared/node';
import type { VirtualConfig } from './config';
import type { Hypervisor } from './drivers/types';
import type { Audit } from './audit';
import type { Auth } from './auth';
import type { IsoLibrary } from './isos';
import type { HardwareService } from './hardware/service';
import type { BmcService } from './bmc/service';
import type { ConsoleTickets } from './console-proxy';
import type { CoreLink } from './core-link';
import type { HostMeshMark } from './mesh-mark';
import type { GateEngine, GateApplier } from '@fbrx/gate/node';
import type { DomeEngine } from '@fbrx/dome/node';
import type { TimeService } from './time/service';
import type { FilesService } from './files/service';
import type { DirectoryService } from './directory/service';
import type { HaService } from './ha/service';
import type { VmMirror } from './ha/vms';
import type { PairUpdate } from './ha/update';
import type { FabrixWeb } from './fabrix-web/service';
import type { HermesAccess } from './hermes';
import type { AiNodes } from './ai-nodes';
import type { NodeAppInstaller } from './node-app-install';
import type { ServerAgents } from './agents';
import { allows } from './auth';
import { forbidden, unauthorized } from './errors';

export interface VirtualContext {
  config: VirtualConfig;
  version: string;
  db: Db;
  hv: Hypervisor;
  auth: Auth;
  audit: Audit;
  isos: IsoLibrary;
  hardware: HardwareService;
  bmc: BmcService;
  tickets: ConsoleTickets;
  /** The FBRX core on this server (the AI role), when installed. */
  core: CoreLink;
  /** Prefer Mesh: the server's own mesh traffic marking (root). */
  meshMark: HostMeshMark;
  /** FBRX Gate (the gate role), when this server is one. */
  gate: { engine: GateEngine; applier: GateApplier } | null;
  /** FBRX MiniDome (the minidome role, on a gate). */
  dome: DomeEngine | null;
  /** FBRX Time (the time role): image backups and boot checks. */
  time: TimeService | null;
  /** The file server (the files role): shares, priority for its traffic, backups to another device. */
  files: FilesService | null;
  /** In a pair: the virtual machines' disks copied to the standby (with libvirt). */
  vmCopy?: VmMirror | null;
  /** The server's alerts (FBRX Alert v1): e-mail, a signed webhook and syslog. */
  alerts: ServerAlerts;
  /** The FBRX directory: everyone's one account on this server, and the same accounts on every computer that joins. */
  directory: DirectoryService;
  /** High availability: this server and its partner as one pair (not paired: it serves on its own). */
  ha: HaService;
  /** Updating both servers of a pair, one after the other (on an installed FBRX Server). */
  pairUpdate?: PairUpdate | null;
  /** Each role's state as it changes (the availability report), and this server's half of a month's report. */
  availability: { log: AvailabilityLog; part: (month: string) => AvailabilityPart; push: () => Promise<void> };
  /** Fabrix on your network: the server's Fabrix page for phones and tablets, on a port of its own. */
  fabrixWeb: FabrixWeb;
  /** Hermes Agent on this server: who may have it answer their chats (the agents themselves are the core's settings). */
  hermes: HermesAccess;
  /** The Agents tab (2.8.0): this server's named agents, who each is given to and where. */
  agents: ServerAgents;
  /** The AI Nodes the agents run in (2.8.0). */
  aiNodes: AiNodes;
  /** On a node (the FBRX Server Node): its agent's app, got from its server. */
  nodeApp: NodeAppInstaller | null;
  /** The command line's token (fbrx-gate, run as root on the server; accepted from this computer only). */
  cliToken: string;
  log: FastifyBaseLogger;
  tls: { fingerprint: string; selfSigned: boolean; notAfter: string } | null;
}

declare module 'fastify' {
  interface FastifyRequest {
    user: VirtualUser | null;
    token: string | null;
  }
}

export function bearer(req: FastifyRequest): string | null {
  const h = req.headers.authorization;
  return h?.startsWith('Bearer ') ? h.slice(7).trim() : null;
}

/** The signed-in person, who must have at least this role. */
export function need(req: FastifyRequest, role: VirtualRole): VirtualUser {
  if (!req.user) throw unauthorized();
  if (!allows(req.user.role, role)) throw forbidden(role === 'admin' ? 'Only administrators can do this' : 'Viewers can look but not change things');
  return req.user;
}

/** Runs a change and writes it to the audit log, failures included. */
export async function audited<T>(ctx: VirtualContext, req: FastifyRequest, action: string, target: string | null, fn: () => Promise<T> | T, details?: unknown): Promise<T> {
  const actor = req.user?.username ?? 'anonymous';
  try {
    const out = await fn();
    ctx.audit.record(actor, action, target, 'success', details ?? null);
    return out;
  } catch (e) {
    ctx.audit.record(actor, action, target, 'failure', { error: e instanceof Error ? e.message : String(e), ...(details && typeof details === 'object' ? details : {}) });
    throw e;
  }
}

export type Reply = FastifyReply;
