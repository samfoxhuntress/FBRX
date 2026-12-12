import { z } from 'zod';

/**
 * FBRX Server high availability: two FBRX Servers (virtual machines or hosts) as one pair. The active one serves; the
 * standby keeps a copy and takes over when the active one stops answering. They hear each other on up to two paths (a
 * dedicated link between them, and the network) and a third vote (FBRX Command, or another FBRX Server) makes sure
 * the two are never active at once.
 */

/** The UDP port the pair's heartbeat uses. */
export const HA_HEARTBEAT_PORT = 9454;
/** How often each server says it is there. */
export const HA_HEARTBEAT_MS = 200;
/** How long without a word before the standby takes over (adjustable). */
export const HA_TAKEOVER_MS = 1000;
/** The longest takeover time: an hour, to ride out the active server's restart without moving the work. */
export const HA_TAKEOVER_MAX_MS = 3_600_000;

/** Which one the pair prefers to serve: the primary, unless it is down. */
export type HaPreference = 'primary' | 'standby';

/**
 * What a server does in its pair: single (not paired), starting (listening before it decides), active (serving),
 * standby (keeping its copy, ready), stopped (it lost its partner and the third vote, so it stopped serving rather
 * than risk two active servers).
 */
export type HaState = 'single' | 'starting' | 'active' | 'standby' | 'stopped';

export const HA_STATE_NAMES: Record<HaState, string> = {
  single: 'Not paired',
  starting: 'Starting',
  active: 'Active',
  standby: 'Standby',
  stopped: 'Stopped (no partner, no third vote)',
};

/** A way the two hear each other: the dedicated link, or the network. */
export interface HaPath {
  name: 'link' | 'network';
  /** The partner's address on it (host:port of its heartbeat). */
  address: string;
  up: boolean;
  lastHeardAt: string | null;
}

export interface HaPartner {
  name: string;
  url: string;
  fingerprint: string;
  version: string;
  preference: HaPreference;
  /** What it last said it was doing (null: not heard since this server started). */
  state: HaState | null;
  term: number;
  heard: boolean;
  lastHeardAt: string | null;
}

export interface HaWitnessView {
  url: string;
  fingerprint: string | null;
  ok: boolean;
  lastAt: string | null;
  /** Who holds the pair's lease, as the third vote last said. */
  holder: 'me' | 'partner' | null;
  error: string | null;
}

export type HaEventKind = 'paired' | 'unpaired' | 'takeover' | 'switchover' | 'handback' | 'stopped' | 'resumed' | 'partner-lost' | 'partner-back' | 'both-active' | 'third-vote' | 'update';

export interface HaStep {
  at: string;
  text: string;
}

export interface HaEvent {
  id: number;
  at: string;
  kind: HaEventKind;
  text: string;
  steps: HaStep[];
}

/** What happened to the pair, in a word or two (consoles' history and the availability report). */
export const HA_EVENT_WORDS: Record<HaEventKind, string> = {
  paired: 'Paired',
  unpaired: 'Pair ended',
  takeover: 'Takeover',
  switchover: 'Switchover',
  handback: 'Hand-back',
  stopped: 'Stopped',
  resumed: 'Serving again',
  'partner-lost': 'Partner silent',
  'partner-back': 'Partner back',
  'both-active': 'Both served',
  'third-vote': 'Third vote',
  update: 'Update',
};
export const HA_EVENT_TONE: Partial<Record<HaEventKind, 'good' | 'warning' | 'critical' | 'neutral'>> = { takeover: 'critical', stopped: 'critical', 'both-active': 'warning', 'partner-lost': 'warning', 'partner-back': 'good', resumed: 'good', handback: 'good' };

/**
 * When the running virtual machines' disks are copied to the standby: continuously (a few seconds behind, the
 * default), every so many minutes, or at set times on set days (the server's own clock). A takeover starts each machine
 * from its last copy; a switchover sends everything first, whatever the schedule. A machine that is off goes once as
 * it was left.
 */
export const VmCopyScheduleSchema = z
  .object({
    mode: z.enum(['continuous', 'every', 'times']),
    /** For every: how many minutes apart. */
    everyMin: z.number().int().min(1).max(1440),
    /** For times: the times of day (HH:MM, 24-hour). */
    times: z.array(z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'a time like 02:00')).max(24),
    /** For times: the days of the week (0 Sunday to 6 Saturday). */
    days: z.array(z.number().int().min(0).max(6)).max(7),
  })
  .refine((v) => v.mode !== 'times' || (v.times.length > 0 && v.days.length > 0), { message: 'Copying at set times needs at least one time and one day' });
export type VmCopySchedule = z.infer<typeof VmCopyScheduleSchema>;
export const VM_COPY_CONTINUOUS: VmCopySchedule = { mode: 'continuous', everyMin: 15, times: ['02:00'], days: [0, 1, 2, 3, 4, 5, 6] };

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** The schedule in words ("every 15 minutes", "at 02:00 and 13:00 on weekdays"). */
export function vmCopyScheduleText(s: VmCopySchedule): string {
  if (s.mode === 'continuous') return 'continuously, a few seconds behind';
  if (s.mode === 'every') return s.everyMin % 60 === 0 ? `every ${s.everyMin === 60 ? 'hour' : `${s.everyMin / 60} hours`}` : `every ${s.everyMin} minute${s.everyMin === 1 ? '' : 's'}`;
  const times = [...s.times].sort();
  const at = times.length === 1 ? times[0] : `${times.slice(0, -1).join(', ')} and ${times.at(-1)}`;
  const d = [...new Set(s.days)].sort();
  const days = d.length === 7 ? 'every day' : d.join() === '1,2,3,4,5' ? 'on weekdays' : d.join() === '0,6' ? 'at weekends' : `on ${d.map((x) => DAY_NAMES[x]).join(', ')}`;
  return `at ${at} ${days}`;
}

export const HaSettingsSchema = z.object({
  /** How long without a word before the standby takes over, in milliseconds (up to an hour). */
  takeoverMs: z.number().int().min(600).max(HA_TAKEOVER_MAX_MS),
  /** Hand the work back to the primary by itself once it is back and has caught up. */
  autoHandBack: z.boolean(),
  /** This server's address on a dedicated link to its partner (a cable between the two), when there is one. */
  linkAddress: z.string().trim().max(64).nullable(),
  /**
   * The pair's own address with its size (192.168.1.20/24), the same on both servers: it is on the active server, so
   * computers reach the file shares (and FBRX Command) there whichever server serves. Null: none.
   */
  address: z.string().trim().max(64).nullable().default(null),
  /** When the running virtual machines are copied (continuously unless set otherwise). */
  vmCopy: VmCopyScheduleSchema.default(VM_COPY_CONTINUOUS),
  /** Find a cable straight between the two by itself (auto), or not (off). */
  cable: z.enum(['auto', 'off']).default('auto'),
  /**
   * What the copies go over: the cable when there is one, else the network (cable-first); the cable only, copying
   * waiting while it is down (cable-only); or the network.
   */
  copyPath: z.enum(['cable-first', 'cable-only', 'network']).default('cable-first'),
});
export type HaSettings = z.infer<typeof HaSettingsSchema>;

/**
 * A change to some of the settings: only what it names (HaSettingsSchema.partial() would fill in the defaults of the
 * others, and saving the takeover time would take the pair's address away).
 */
export const HaSettingsPatchSchema = z.object({
  takeoverMs: HaSettingsSchema.shape.takeoverMs.optional(),
  autoHandBack: z.boolean().optional(),
  linkAddress: HaSettingsSchema.shape.linkAddress.optional(),
  address: z.string().trim().max(64).nullable().optional(),
  vmCopy: VmCopyScheduleSchema.optional(),
  cable: z.enum(['auto', 'off']).optional(),
  copyPath: z.enum(['cable-first', 'cable-only', 'network']).optional(),
});

export const HA_DEFAULT_SETTINGS: HaSettings = { takeoverMs: HA_TAKEOVER_MS, autoHandBack: false, linkAddress: null, address: null, vmCopy: VM_COPY_CONTINUOUS, cable: 'auto', copyPath: 'cable-first' };

/** How a role's copy stands: on the active server how far behind the standby is, on the standby how current it is. */
export interface HaCopyView {
  name: string;
  label: string;
  /**
   * waiting: not heard from the other yet; full-copy: everything is being copied again; copying: changes on the way;
   * absent: the standby does not have this role (nothing is copied, and a takeover leaves it out).
   */
  state: 'caught-up' | 'copying' | 'full-copy' | 'waiting' | 'absent';
  /** Changes the standby does not have yet, and for how long the oldest has waited (ms). */
  behind: number;
  behindMs: number | null;
  /** On the standby: its copy is current as of then. */
  currentAt: string | null;
  /** What keeps parts of it from being copied (a virtual machine and why), for the page. */
  problems?: string[];
  /** How it is copied, when that is worth saying (the virtual machines on a schedule, and the next round). */
  note?: string;
}

export interface HaStatus {
  /** Whether this server can be paired (it needs HTTPS). */
  available: boolean;
  reason: string | null;
  me: { name: string; preference: HaPreference | null; state: HaState; term: number; since: string };
  partner: HaPartner | null;
  paths: HaPath[];
  witness: HaWitnessView | null;
  /** The roles' data: how it is copied, role by role. */
  copy: HaCopyView[];
  /**
   * FBRX Gate on this server (when it has the gate role): its networks with their gateway address (which moves to the
   * active server) and this server's own address in each, what keeps it from moving in a second, and where the open
   * connections go.
   */
  gate?: { networks: Array<{ name: string; gateway: string; own: string | null }>; problem: string | null; sync: string | null } | null;
  /**
   * The pair's address (settings.address) on this server: whether it is here now, the port it sits on, and what keeps
   * it from moving (null: nothing).
   */
  address?: { address: string; here: boolean; port: string | null; problem: string | null } | null;
  settings: HaSettings;
  /** A pairing code this server made, while it is open. */
  code: { expiresAt: string } | null;
  /** The keys this server hands out as a third vote for other pairs. */
  witnessKeys: Array<{ id: string; label: string; createdAt: string; lastUsedAt: string | null }>;
  events: HaEvent[];
  lastDrill: HaEvent | null;
  /** On the standby while the active server is silent and the takeover time has not run out: how long is left (ms). */
  takeoverIn?: number | null;
  /** A cable straight between the two: found (and on which ports), being looked for, none, off, or set by hand. */
  cable?: HaCableView | null;
  /** What could go wrong with this setup, in words. */
  warnings: string[];
}

export interface HaCableView {
  state: 'found' | 'looking' | 'none' | 'off' | 'manual';
  /** This server's port with the cable, and the other server's. */
  port: string | null;
  partnerPort: string | null;
  speedMbps: number | null;
  /** This server's address on it. */
  address: string | null;
  /** Heard over it just now. */
  up: boolean;
  /** Where the copies go now: over the cable, over the network, or waiting for the cable. */
  copies: 'cable' | 'network' | 'waiting';
  problem: string | null;
}

/** What a heartbeat carries (signed with the pair's secret). */
export interface HaBeat {
  /** The pair. */
  p: string;
  /** The sender. */
  n: string;
  /** The sender's run (a new one each start), and its count within the run. */
  b: string;
  s: number;
  /** Its term (raised at each takeover), state and preference. */
  t: number;
  st: HaState;
  pr: HaPreference;
  /** Whether it hears the receiver. */
  h: boolean;
  /** When it was sent (ms since 1970). */
  ts: number;
}

/** A pairing code, as people type it: no letters that read like others. */
export const HA_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const haNormalCode = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '');

/** A third-vote key: what a pair needs to ask a third vote (its id and secret, in one string to paste). */
export const HA_WITNESS_KEY = /^fbrxw1\.([A-Za-z0-9_-]{8,40})\.([A-Za-z0-9_-]{32,64})$/;

/** What a pair asks its third vote: hold (or keep) the pair's lease for a while, or give it up. */
export const HaLeaseRequestSchema = z.object({
  /** The third-vote key's id. */
  id: z.string().min(8).max(40),
  /** The server asking (its node id in the pair). */
  node: z.string().min(8).max(64),
  term: z.number().int().min(0),
  leaseMs: z.number().int().min(500).max(30_000),
  release: z.boolean().optional(),
});
export type HaLeaseRequest = z.infer<typeof HaLeaseRequestSchema>;

export interface HaLeaseAnswer {
  granted: boolean;
  /** Who holds it now, and its term. */
  holder: string | null;
  term: number;
  /** For how long more the holder has it (when someone else holds it). */
  remainingMs: number;
}
