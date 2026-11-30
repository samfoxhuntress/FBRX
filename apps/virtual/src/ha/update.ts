import { spawn } from 'node:child_process';
import type { HaStep } from '@fbrx/shared';
import { checkForUpdate, DEFAULT_UPDATE_PATHS, installedVersion } from '../server-update';

/**
 * Updating a pair with no downtime (chunk 7 of the 2.7.0 work): the standby is updated first and comes back as the
 * standby, then the work is switched over to it, then the other server is updated in turn (and, with "hand back by
 * itself" on, gets the work back once it has been the standby for a while). At no moment does nothing serve but the
 * switchover itself.
 */

/** This server's own updates. */
export interface ServerUpdater {
  installed(): string;
  /** Gets the newest FBRX Server ready (downloaded and checked): its version, or null when this one is current. */
  check(): Promise<string | null>;
  /** Installs what is ready, in the background: the console restarts with it. */
  commit(): Promise<void>;
}

/** What the update needs of the pair. */
export interface PairOps {
  name(): string;
  partnerName(): string | null;
  state(): string;
  /** The partner's state and version, asked now. */
  partnerHello(): Promise<{ state: string; version: string }>;
  partnerUpdate(step: 'check' | 'commit'): Promise<{ version: string | null }>;
  switchover(by: string): Promise<unknown>;
  event(text: string, steps: HaStep[]): void;
}

export interface PairUpdateStatus {
  state: 'idle' | 'running' | 'done' | 'failed';
  target: string | null;
  steps: HaStep[];
}

const KEY = 'ha.update';

export class PairUpdate {
  private st: PairUpdateStatus = { state: 'idle', target: null, steps: [] };

  constructor(
    private readonly o: {
      pair: PairOps;
      updater: ServerUpdater;
      store: { get<T>(k: string): T | null; put(k: string, v: unknown): void };
      log: (level: 'info' | 'warn' | 'error', msg: string) => void;
      /** How long the partner has to come back updated, and how often it is asked. */
      waitMs?: number;
      pollMs?: number;
    },
  ) {
    // This server was updated last, by a pair update before it restarted: say how it went.
    const left = o.store.get<{ target: string; steps: HaStep[] }>(KEY);
    if (left) {
      const now = o.updater.installed();
      const steps = [...left.steps, { at: new Date().toISOString(), text: now === left.target ? `${o.pair.name()} runs FBRX Server ${now}: both servers are updated` : `${o.pair.name()} still runs FBRX Server ${now}: its update to ${left.target} did not go in (sudo fbrx-server update status says why)` }];
      this.st = { state: now === left.target ? 'done' : 'failed', target: left.target, steps };
      o.pair.event(now === left.target ? `The pair runs FBRX Server ${now}` : `${o.pair.name()} was not updated to ${left.target}`, steps);
      o.store.put(KEY, null);
    }
  }

  status(): PairUpdateStatus {
    return this.st;
  }

  /** Starts the update of both servers (on the active server); it goes on in the background. */
  start(by: string): PairUpdateStatus {
    if (this.st.state === 'running') throw new Error('The pair is being updated already');
    if (this.o.pair.state() !== 'active') throw new Error('Update the pair from the server that serves');
    if (!this.o.pair.partnerName()) throw new Error('This server is not paired');
    this.st = { state: 'running', target: null, steps: [] };
    void this.run(by);
    return this.st;
  }

  private at(text: string) {
    this.st.steps.push({ at: new Date().toISOString(), text });
    this.o.log('info', `Updating the pair: ${text}`);
  }

  private async run(by: string): Promise<void> {
    const me = this.o.pair.name();
    const partner = this.o.pair.partnerName()!;
    try {
      this.at(`${by} started updating the pair`);
      // 1. The newest version, ready on both.
      const [mine, theirs] = await Promise.all([this.o.updater.check(), this.o.pair.partnerUpdate('check').then((r) => r.version)]);
      const hello = await this.o.pair.partnerHello();
      const target = [mine, theirs, this.o.updater.installed(), hello.version].filter((v): v is string => !!v).sort(compare).at(-1)!;
      this.st.target = target;
      const partnerDone = hello.version === target;
      const meDone = this.o.updater.installed() === target;
      if (partnerDone && meDone) {
        this.at(`Both servers run FBRX Server ${target}, the newest`);
        this.st.state = 'done';
        return;
      }
      if (!partnerDone && theirs !== target) throw new Error(`${partner} could not get FBRX Server ${target} ready`);
      if (!meDone && mine !== target) throw new Error(`${me} could not get FBRX Server ${target} ready`);
      this.at(`FBRX Server ${target} is ready on ${[!partnerDone && partner, !meDone && me].filter(Boolean).join(' and ')}`);

      // 2. The standby first: it restarts and comes back as the standby.
      if (!partnerDone) {
        this.at(`Updating ${partner}, the standby`);
        await this.o.pair.partnerUpdate('commit');
        const until = Date.now() + (this.o.waitMs ?? 20 * 60_000);
        for (;;) {
          await new Promise((r) => setTimeout(r, this.o.pollMs ?? 5000));
          const h = await this.o.pair.partnerHello().catch(() => null);
          if (h && h.version === target && h.state === 'standby') break;
          if (Date.now() > until) throw new Error(`${partner} did not come back with FBRX Server ${target} in time (on it, sudo fbrx-server update status says why)`);
        }
        this.at(`${partner} runs FBRX Server ${target}, and is the standby again`);
      }
      if (meDone) {
        this.at(`Both servers run FBRX Server ${target}`);
        this.st.state = 'done';
        this.o.pair.event(`The pair runs FBRX Server ${target}`, this.st.steps);
        return;
      }

      // 3. The work moves to it, then this server is updated (and restarts).
      this.at(`Switching over to ${partner}`);
      await this.o.pair.switchover(`${by} (updating the pair)`);
      this.at(`Updating ${me}: its console restarts`);
      this.o.store.put(KEY, { target, steps: this.st.steps });
      await this.o.updater.commit();
    } catch (e) {
      this.at(`Stopped: ${(e as Error).message}`);
      this.st.state = 'failed';
      this.o.store.put(KEY, null);
      this.o.pair.event('The pair was not updated', this.st.steps);
    }
  }
}

/** Version order (1.5.10 after 1.5.9). */
function compare(a: string, b: string): number {
  const x = a.split(/[.-]/).map((p) => Number.parseInt(p, 10) || 0);
  const y = b.split(/[.-]/).map((p) => Number.parseInt(p, 10) || 0);
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
  return 0;
}

/** FBRX Server's own updater (fbrx-server update): the check in this process, the install in the background. */
export class LinuxUpdater implements ServerUpdater {
  installed(): string {
    return installedVersion(DEFAULT_UPDATE_PATHS);
  }

  async check(): Promise<string | null> {
    const r = await checkForUpdate({ log: () => undefined });
    return r.state === 'current' ? null : r.staged.version;
  }

  /** Outside this service (it stops it): a unit of its own that systemd keeps. */
  commit(): Promise<void> {
    return new Promise((resolve, reject) => {
      const p = spawn('systemd-run', ['--unit', `fbrx-pair-update-${Date.now()}`, '--collect', '--no-block', '/usr/local/sbin/fbrx-server', 'update', 'commit', '--yes'], { stdio: 'ignore' });
      p.on('error', reject);
      p.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`systemd-run ended with ${code}`))));
    });
  }
}
