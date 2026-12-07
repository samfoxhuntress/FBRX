import { z } from 'zod';
import type { AgentEvent, AgentRunSpec, ApprovalRequest, MeshDevice } from '@fbrx/shared';
import { CoreError } from '../errors';

/**
 * FBRX Endpoint's chat on an FBRX Server: the whole agent runs on the server (its model, tools, memory and policy),
 * and what it does streams back over FBRX Mesh to the computer the person chats on, which shows it in its own chat
 * and asks the server's questions there. Only an FBRX Server offers it, to the computers it lets ask its agent (the
 * Ask permission); answering its questions from there takes the Approve permission too.
 *
 * Like a lent model's answer, a run streams by long polling: the computer reads what happened since its last read,
 * and each read waits until there is something new.
 */

/** The longest message a chat on the server takes (requests over FBRX Mesh are limited to 1 MiB). */
export const SERVER_CHAT_MESSAGE_MAX = 32_000;
/** How long one read waits for something new. */
const READ_WAIT_MS = 1500;
/** A run nobody reads any more (the computer went away) is stopped after this long. */
const ABANDONED_MS = 90_000;
/** A finished run is kept this long for its last read. */
const KEEP_DONE_MS = 60_000;
/** Runs one computer may have going here at once. */
const PER_PEER = 2;
/** Said when no agent on the server's Agents tab is given to the person on that computer. */
const NO_AGENT = 'No agent on this server is given to you. Its administrators can give you one under AI → Agents.';

export type ServerChatStatus = 'running' | 'completed' | 'failed' | 'cancelled';

/** What a read gives the computer: the run's events since `from`, and the questions it waits on. */
export interface ServerChatRead {
  events: AgentEvent[];
  next: number;
  done: boolean;
  status: ServerChatStatus;
  error: string | null;
  /** The server's questions in this run, waiting for an answer (approve or deny). */
  approvals: ApprovalRequest[];
}

export interface ServerChatStarted {
  runId: string;
  conversationId: string;
  /** Whether that computer may answer the server's questions (its Approve permission here). */
  canApprove: boolean;
}

export interface ServerChatHostDeps {
  agentName: () => string;
  /** Why the agent here cannot take a chat now (no model, emergency stop), or null. */
  unavailable: () => string | null;
  start: (p: { message: string; conversationId: string | null; offline: boolean; actor: string; agent?: AgentRunSpec }) => {
    runId: string;
    conversationId: string;
    done: Promise<{ status: 'completed' | 'failed' | 'cancelled'; error?: string }>;
  };
  exists: (conversationId: string) => boolean;
  setOffline: (conversationId: string, offline: boolean) => void;
  /** The computer a chat here belongs to (the one that started it), kept across restarts. */
  owner: (conversationId: string) => string | null;
  setOwner: (conversationId: string, peerId: string) => void;
  onAgentEvent: (cb: (e: AgentEvent) => void) => () => void;
  approvals: () => ApprovalRequest[];
  resolveApproval: (id: string, decision: 'approve' | 'deny', by: string) => boolean;
  cancel: (runId: string) => void;
  /** Whether the computer may answer this server's questions (its Approve permission). */
  mayApprove: (peer: MeshDevice) => boolean;
  /**
   * The agent that answers this person's chats from that computer (what the server's console says on its Agents tab,
   * by its people and groups; the person is the computer's account, when the computer is in the server's directory).
   * null: no agent is given to them; undefined: the console has not said (the server's own agent answers).
   */
  agentFor: (peer: MeshDevice, person: string | null) => AgentRunSpec | null | undefined;
  /** The agents behind this server's chats, in order. */
  agents: () => Array<'hermes' | 'fbrx'>;
  audit: (action: string, actor: string, outcome: 'success' | 'failure' | 'denied' | 'info', details?: Record<string, unknown>) => void;
}

/** The computer's account chatting there, when the computer is in a directory (a directory account name). */
const Person = z.string().regex(/^[a-z][a-z0-9_-]{0,19}$/).optional().catch(undefined);

const StartParams = z.object({
  message: z.string().trim().min(1).max(SERVER_CHAT_MESSAGE_MAX),
  conversationId: z.string().max(64).optional(),
  offline: z.boolean().default(true),
  person: Person,
});

interface Run {
  id: string;
  peerId: string;
  conversationId: string;
  events: AgentEvent[];
  /** The index of events[0] in the run (events already read are let go of). */
  base: number;
  status: ServerChatStatus;
  error: string | null;
  readAt: number;
  doneAt: number;
  wake: (() => void) | null;
  off: () => void;
}

/** This FBRX Server's side: its agent, for the chats its paired computers run here. */
export class ServerChatHost {
  private readonly runs = new Map<string, Run>();
  private sweeper: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly d: ServerChatHostDeps) {}

  async handle(peer: MeshDevice, method: string, p: any): Promise<unknown> {
    if (peer.kind !== 'desktop') throw new CoreError('FORBIDDEN', 'Only computers may run their chats on this server');
    switch (method) {
      case 'server.chat.offer': {
        // Who answers that computer's chats here (for its person): the agent the console gives them (AI → Agents).
        const agent = this.d.agentFor(peer, Person.parse(p?.person) ?? null);
        const answers: Array<'hermes' | 'fbrx'> = agent?.hermes ? ['hermes', 'fbrx'] : ['fbrx'];
        return {
          name: agent?.name ?? this.d.agentName(),
          unavailable: agent === null ? NO_AGENT : this.d.unavailable(),
          canApprove: this.d.mayApprove(peer),
          answers,
          hermesThere: this.d.agents().includes('hermes') || !!agent?.hermes,
          agent: agent ? { id: agent.id, name: agent.name, purpose: agent.purpose ?? '' } : null,
        };
      }
      case 'server.chat.start':
        return this.start(peer, StartParams.parse(p ?? {}));
      case 'server.chat.read':
        return this.read(this.mine(peer, p?.runId), Math.max(0, Math.floor(Number(p?.from ?? 0)) || 0));
      case 'server.chat.approve': {
        const run = this.mine(peer, p?.runId);
        if (!this.d.mayApprove(peer)) throw new CoreError('FORBIDDEN', `${peer.name} may not answer this server's questions (Approve)`);
        const id = String(p?.id ?? '');
        if (!this.d.approvals().some((a) => a.id === id && a.runId === run.id)) throw new CoreError('NOT_FOUND', 'That question was already answered');
        return { resolved: this.d.resolveApproval(id, p?.decision === 'approve' ? 'approve' : 'deny', `mesh:${peer.name}`) };
      }
      case 'server.chat.cancel': {
        const run = this.mine(peer, p?.runId);
        if (run.status === 'running') this.d.cancel(run.id);
        return { ok: true };
      }
      default:
        throw new CoreError('NOT_FOUND', `Unknown method ${method}`);
    }
  }

  private start(peer: MeshDevice, p: z.infer<typeof StartParams>): ServerChatStarted {
    const why = this.d.unavailable();
    if (why) throw new CoreError('UNAVAILABLE', why);
    // A computer carries on only in its own chats here.
    if (p.conversationId && (!this.d.exists(p.conversationId) || this.d.owner(p.conversationId) !== peer.id)) throw new CoreError('NOT_FOUND', 'That chat is not on this server any more');
    if ([...this.runs.values()].filter((r) => r.peerId === peer.id && r.status === 'running').length >= PER_PEER) throw new CoreError('CONFLICT', 'This server is already answering two chats from this computer');
    if (p.conversationId) this.d.setOffline(p.conversationId, p.offline);
    // The run's first events come as it starts, before its id is known: they wait here until it is.
    const early: AgentEvent[] = [];
    let run: Run | null = null;
    const off = this.d.onAgentEvent((e) => {
      if (!run) early.push(e);
      else if (e.runId === run.id) this.push(run, e);
    });
    let h: ReturnType<ServerChatHostDeps['start']>;
    try {
      const agent = this.d.agentFor(peer, p.person ?? null);
      if (agent === null) throw new CoreError('FORBIDDEN', NO_AGENT);
      h = this.d.start({ message: p.message, conversationId: p.conversationId ?? null, offline: p.offline, actor: `mesh:${peer.name}`, ...(agent ? { agent } : {}) });
    } catch (err) {
      off();
      throw err;
    }
    const r: Run = { id: h.runId, peerId: peer.id, conversationId: h.conversationId, events: [], base: 0, status: 'running', error: null, readAt: Date.now(), doneAt: 0, wake: null, off };
    run = r;
    for (const e of early) if (e.runId === r.id) this.push(r, e);
    this.runs.set(r.id, r);
    this.d.setOwner(h.conversationId, peer.id);
    this.d.audit('server.chat.started', `mesh:${peer.name}`, 'info', { runId: r.id, conversationId: h.conversationId, followUp: !!p.conversationId, ...(p.person ? { reportedPerson: p.person } : {}) });
    void h.done.then(
      (x) => this.finish(r, x.status, x.error ?? null),
      (err: Error) => this.finish(r, 'failed', err.message),
    );
    this.sweep();
    return { runId: r.id, conversationId: h.conversationId, canApprove: this.d.mayApprove(peer) };
  }

  private push(run: Run, e: AgentEvent) {
    const { seq: _seq, ...event } = e;
    run.events.push(event as AgentEvent);
    run.wake?.();
  }

  private mine(peer: MeshDevice, id: unknown): Run {
    const run = this.runs.get(String(id ?? ''));
    if (!run || run.peerId !== peer.id) throw new CoreError('NOT_FOUND', 'That chat run is no longer on this server');
    return run;
  }

  /** What happened from `from` on, waiting a moment for something new; pieces of the same reply are joined up. */
  private async read(run: Run, from: number): Promise<ServerChatRead> {
    run.readAt = Date.now();
    // What the computer has read is let go of.
    if (from > run.base) {
      const drop = Math.min(from - run.base, run.events.length);
      run.events.splice(0, drop);
      run.base += drop;
    }
    const pending = () => run.base + run.events.length <= from;
    if (pending() && run.status === 'running') {
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, READ_WAIT_MS);
        run.wake = () => (clearTimeout(t), resolve());
      });
      run.wake = null;
      // Let a few more pieces arrive, so one read carries more than one word.
      if (run.status === 'running') await new Promise((r) => setTimeout(r, 40));
    }
    const start = Math.max(0, from - run.base);
    const next = run.base + run.events.length;
    const events: AgentEvent[] = [];
    for (const e of run.events.slice(start)) {
      const last = events.at(-1);
      if (last && (e.type === 'message.delta' || e.type === 'thinking.delta') && last.type === e.type && last.messageId === e.messageId) last.delta += e.delta;
      else events.push(e.type === 'message.delta' || e.type === 'thinking.delta' ? { ...e } : e);
    }
    return { events, next, done: run.status !== 'running', status: run.status, error: run.error, approvals: run.status === 'running' ? this.d.approvals().filter((a) => a.runId === run.id) : [] };
  }

  private finish(run: Run, status: Exclude<ServerChatStatus, 'running'>, error: string | null) {
    if (run.status !== 'running') return;
    run.status = status;
    run.error = error;
    run.doneAt = Date.now();
    run.off();
    run.wake?.();
  }

  /** Runs nobody reads any more are stopped, and finished ones let go of, while there are any. */
  private sweep() {
    if (this.sweeper) return;
    this.sweeper = setInterval(() => {
      const now = Date.now();
      for (const run of this.runs.values()) {
        if (run.status === 'running' && now - run.readAt > ABANDONED_MS) this.d.cancel(run.id);
        if (run.status !== 'running' && now - Math.max(run.doneAt, run.readAt) > KEEP_DONE_MS) this.runs.delete(run.id);
      }
      if (!this.runs.size) {
        clearInterval(this.sweeper!);
        this.sweeper = null;
      }
    }, 5000);
    this.sweeper.unref?.();
  }

  /** Stops every run (FBRX is closing). */
  close() {
    for (const run of this.runs.values()) {
      if (run.status === 'running') this.d.cancel(run.id);
      run.off();
    }
    if (this.sweeper) clearInterval(this.sweeper);
    this.sweeper = null;
  }
}
