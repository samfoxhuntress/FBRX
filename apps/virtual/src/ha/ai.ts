import { z } from 'zod';
import { AgentConnectionSchema, type EffectiveSettings, type HaCopyView } from '@fbrx/shared';
import type { HaStream } from './service';

/**
 * The AI in a pair (chunk 7 of the 2.7.0 work): the standby keeps the same local model as the active server, downloaded
 * and loaded, so after a takeover Fabrix answers at once instead of after a download of many gigabytes and a minute of
 * loading. Only the model in use goes (the others stay where they are). Its chats are copied with the console's own
 * data. The agents behind the chats (Hermes Agent, and whether it answers computers) go too, and the page says when
 * the standby does not have Hermes; each server's other AI settings stay its own.
 */

/** The FBRX core on this server (its runtime calls). */
export interface AiCore {
  call<T = unknown>(method: string, params: object, actor: string, timeoutMs?: number): Promise<T>;
}

interface RuntimeView {
  state: string;
  modelId: string | null;
}

interface Installed {
  id: string;
  name: string;
  source: 'catalog' | 'imported';
}

interface Download {
  modelId: string;
  receivedBytes: number;
  totalBytes: number;
  state: 'downloading' | 'verifying' | 'completed' | 'failed' | 'cancelled';
}

const AiOpSchema = z.object({
  kind: z.literal('ai'),
  model: z.string().max(200).nullable(),
  name: z.string().max(200).nullable(),
  imported: z.boolean(),
  running: z.boolean(),
  /** The agents behind the chats, and whether Hermes answers computers (from 2.7.0). */
  agents: z.array(AgentConnectionSchema).min(1).max(3).optional(),
  computers: z.boolean().optional(),
});

/** What the standby answers: how far it is from having the active server's model loaded. */
interface AiReply {
  using: string | null;
  state: string;
  downloading: number | null;
  problem: string | null;
  /** Hermes Agent is among the agents and this server does not have it (or it does not start). */
  hermes?: string | null;
}

const ACTOR = 'high-availability';

export class AiMirror implements HaStream {
  readonly name = 'ai';
  readonly label = 'AI';
  private active = false;
  private timer: NodeJS.Timeout | null = null;
  private last: { want: string | null; reply: AiReply | null; at: number } | null = null;
  private absent = false;
  private running: Promise<void> | null = null;
  /** On the standby: when it last heard what to have. */
  private heardAt: string | null = null;

  constructor(
    private readonly o: {
      core: AiCore;
      send: (payload: object, timeoutMs?: number) => Promise<unknown>;
      log: (level: 'info' | 'warn' | 'error', msg: string) => void;
      everyMs?: number;
    },
  ) {}

  setActive(on: boolean): void {
    if (on === this.active) return;
    this.active = on;
    this.last = null;
    this.absent = false;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (!on) return;
    this.timer = setInterval(() => void this.tick(), this.o.everyMs ?? 30_000);
    this.timer.unref?.();
    void this.tick();
  }

  stop(): void {
    this.setActive(false);
  }

  private tick(): Promise<void> {
    if (!this.active) return Promise.resolve();
    this.running ??= this.round().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async round(): Promise<void> {
    try {
      const st = await this.o.core.call<RuntimeView>('runtime.status', {}, ACTOR, 10_000);
      const model = st.modelId ? ((await this.o.core.call<Installed[]>('runtime.installed', {}, ACTOR, 10_000)).find((m) => m.id === st.modelId) ?? null) : null;
      const ai = await this.o.core.call<EffectiveSettings>('settings.get', {}, ACTOR, 10_000).then((e) => e.settings.ai, () => null);
      const op = { kind: 'ai', model: st.modelId, name: model?.name ?? null, imported: model?.source === 'imported', running: st.state === 'running' || st.state === 'starting', ...(ai ? { agents: ai.agents, computers: ai.hermesForComputers } : {}) };
      const reply = (await this.o.send(op, 30_000)) as (AiReply & { absent?: boolean }) | null;
      if (reply?.absent) {
        this.absent = true;
        return;
      }
      this.absent = false;
      this.last = { want: st.modelId, reply: reply ?? null, at: Date.now() };
    } catch (e) {
      this.last = { want: this.last?.want ?? null, reply: null, at: Date.now() };
      this.o.log('warn', `High availability: the AI's state did not reach the standby (${(e as Error).message})`);
    }
  }

  view(): HaCopyView {
    const base = { name: this.name, label: this.label, behindMs: null };
    if (!this.active) return { ...base, state: 'caught-up', behind: 0, currentAt: this.heardAt };
    if (this.absent) return { ...base, state: 'absent', behind: 0, currentAt: null };
    const l = this.last;
    if (!l || !l.reply) return { ...base, state: 'waiting', behind: 0, currentAt: null };
    const r = l.reply;
    const hermes = r.hermes ? [r.hermes] : [];
    if (!l.want || r.using === l.want) return { ...base, state: 'caught-up', behind: 0, currentAt: null, ...(hermes.length ? { problems: hermes } : {}) };
    // A model of many gigabytes takes a while: it is shown, but it is not "falling behind" (no alert, no wait).
    return { ...base, state: 'copying', behind: 1, currentAt: null, problems: [r.problem ?? (r.downloading !== null ? `Downloading the model on the standby (${r.downloading}%)` : 'Loading the model on the standby'), ...hermes] };
  }

  /** The AI does not hold up a switchover: the other server answers once its model is loaded. */
  caughtUp(): boolean {
    return true;
  }

  async flush(): Promise<boolean> {
    if (this.running) await this.running;
    await this.tick();
    return true;
  }

  /** On the standby: have the active server's model, downloaded and loaded. */
  async receive(raw: unknown): Promise<unknown> {
    const m = AiOpSchema.parse(raw);
    this.heardAt = new Date().toISOString();
    const c = this.o.core;
    const status = () => c.call<RuntimeView>('runtime.status', {}, ACTOR, 10_000);
    let st = await status();
    const hermes = m.agents ? await this.agents(m.agents, m.computers ?? false) : null;
    const reply = (problem: string | null = null, downloading: number | null = null): AiReply => ({ using: st.modelId, state: st.state, downloading, problem, hermes });
    if (!m.model) return reply();
    const installed = await c.call<Installed[]>('runtime.installed', {}, ACTOR, 10_000);
    if (!installed.some((x) => x.id === m.model)) {
      if (m.imported) return reply(`${m.name ?? m.model} was added by hand on the other server: add it on this one too (AI, Models)`);
      const downloads = await c.call<Download[]>('runtime.downloads', {}, ACTOR, 10_000).catch(() => [] as Download[]);
      const d = downloads.find((x) => x.modelId === m.model);
      if (d && (d.state === 'downloading' || d.state === 'verifying')) return reply(null, d.totalBytes ? Math.floor((d.receivedBytes / d.totalBytes) * 100) : 0);
      try {
        await c.call('runtime.download', { modelId: m.model }, ACTOR, 30_000);
        this.o.log('info', `High availability: downloading ${m.name ?? m.model}, the model the other server uses`);
        return reply(null, 0);
      } catch (e) {
        return reply(`${m.name ?? m.model} could not be downloaded here (${(e as Error).message})`);
      }
    }
    if (st.modelId !== m.model) {
      await c.call('runtime.useModel', { modelId: m.model }, ACTOR, 120_000).catch((e) => this.o.log('warn', `High availability: ${m.model} was not loaded (${(e as Error).message})`));
      st = await status();
    } else if (m.running && st.state !== 'running' && st.state !== 'starting') {
      await c.call('runtime.start', {}, ACTOR, 120_000).catch(() => undefined);
      st = await status();
    }
    return reply(st.state === 'failed' ? 'The model did not start on this server: open AI on its console for why' : null);
  }

  /** On the standby: the same agents behind the chats; what keeps Hermes from answering here, if anything. */
  private async agents(agents: z.infer<typeof AgentConnectionSchema>[], computers: boolean): Promise<string | null> {
    const c = this.o.core;
    try {
      const ai = (await c.call<EffectiveSettings>('settings.get', {}, ACTOR, 10_000)).settings.ai;
      if (JSON.stringify(ai.agents) !== JSON.stringify(agents) || ai.hermesForComputers !== computers) {
        await c.call('settings.update', { patch: { ai: { agents, hermesForComputers: computers } } }, ACTOR, 10_000);
        this.o.log('info', 'High availability: the agents behind the chats are now as on the other server');
      }
    } catch (e) {
      return `The agents behind the chats did not change on the standby (${(e as Error).message})`;
    }
    if (!agents.some((a) => a.kind === 'hermes')) return null;
    const h = await c.call<{ found: boolean; error: string | null }>('ai.hermes.status', {}, ACTOR, 20_000).catch(() => null);
    if (!h) return null;
    if (!h.found) return 'Hermes Agent is not installed on the standby: install it there too (AI, Hermes Agent), or Fabrix’s own agent answers after a takeover';
    return h.error ? `Hermes Agent does not start on the standby (${h.error})` : null;
  }
}
