import { z } from 'zod';

/**
 * The services a license key carries (see EDITION_FEATURES). These ids are from before the editions had their names
 * and stay inside keys only: people see the edition a key goes up to (tierFor), never these. A `pro` key goes up to
 * Ultra; every key FBRX Command issues is `enterprise` (every service), its tier saying how far it goes.
 */
export const EDITIONS = ['community', 'pro', 'enterprise'] as const;
export type Edition = (typeof EDITIONS)[number];

/** Feature flags that a license can unlock. */
export const FEATURES = {
  'agent.local': 'Built-in local AI agent',
  'agent.cloud': 'Cloud AI providers (Anthropic, OpenAI, …)',
  plugins: 'Third-party plugins',
  connectors: 'REST / webhook connectors',
  'connectors.mcp': 'Model Context Protocol connectors',
  'backup.scheduled': 'Scheduled encrypted backups',
  fleet: 'Fleet management via control plane',
  localapi: 'Local automation API',
  'guardian.model': 'Model-assisted guardian review',
} as const;
export type Feature = keyof typeof FEATURES;
export const ALL_FEATURES = Object.keys(FEATURES) as Feature[];

export const EDITION_FEATURES: Record<Edition, Feature[]> = {
  community: ['agent.local', 'agent.cloud', 'connectors', 'localapi'],
  pro: ['agent.local', 'agent.cloud', 'plugins', 'connectors', 'connectors.mcp', 'backup.scheduled', 'localapi'],
  enterprise: ALL_FEATURES,
};

/**
 * The four FBRX Endpoint editions, lightest first (prices in plans.ts).
 * - **Essentials** (free): where every new computer starts. The AI on its own: the chat, the AI models and Settings
 *   (how much the AI does on a task among them: Quick, Everyday or Thorough), and a walkthrough. It joins an
 *   organization's FBRX Command for free.
 * - **Pro** (`basic`, its id from when it was called Basic, then Standard): the everyday tools, and the AI's work budget part by
 *   part (steps, answer length, how much of a conversation it keeps in mind). Each computer may try it free, once
 *   (STANDARD_TRIAL_DAYS).
 * - **Ultra**: expert tool sets, Mesh and AI coordination, connections and plugins, and the theme studio. Bought on
 *   its own (an FBRX account) or through an organization's FBRX Command.
 * - **Black Hole Edition** (`blackhole`): everything, for the people who run an organization's FBRX Command or an FBRX
 *   Server: the whole Library, network environments (UniFi) in Network Center, the FBRX Server page. Only as an add-on in an
 *   FBRX Command tenant.
 * The easter eggs come with every edition, once 418 unlocks them.
 */
export const TIERS = ['essentials', 'basic', 'ultra', 'blackhole'] as const;
export type Tier = (typeof TIERS)[number];
export const TIER_NAMES: Record<Tier, string> = { essentials: 'FBRX Endpoint Essentials', basic: 'FBRX Endpoint Pro', ultra: 'FBRX Endpoint Ultra', blackhole: 'FBRX Endpoint Black Hole Edition' };
/** "Essentials", "Pro", "Ultra", "Black Hole Edition" (badges, buttons). */
/**
 * FBRX Endpoint Essentials keeps its AI on this computer (Sam, 2026-12-07): chats on an FBRX Server (and its agents),
 * another computer's AI and Mesh Assist come with Pro and up.
 */
export const ESSENTIALS_LOCAL_AI = 'FBRX Endpoint Essentials keeps its AI on this computer: chats on an FBRX Server, another computer’s AI and Mesh Assist come with FBRX Endpoint Pro.';
export const TIER_SHORT: Record<Tier, string> = { essentials: 'Essentials', basic: 'Pro', ultra: 'Ultra', blackhole: 'Black Hole Edition' };
/** What a license key can grant (a license never asks for Essentials: that is the person's choice). */
export const LICENSE_TIERS = ['basic', 'ultra', 'blackhole'] as const;

export const tierRank = (t: Tier): number => TIERS.indexOf(t);
/** The lighter of two editions. */
export const minTier = (a: Tier, b: Tier): Tier => (tierRank(a) <= tierRank(b) ? a : b);
/** The fuller of two editions. */
export const maxTier = (a: Tier, b: Tier): Tier => (tierRank(a) >= tierRank(b) ? a : b);
/** Whether an edition includes what `min` has (Black Hole Edition has everything Ultra has, and so on). */
export const atLeast = (t: Tier | null | undefined, min: Tier): boolean => !!t && tierRank(t) >= tierRank(min);
/**
 * Accepts an edition's id or name, old names too (essentials, pro, standard, basic, ultra, black hole edition), e.g.
 * from FBRX_EDITION.
 */
export function parseTier(raw: string | null | undefined): Tier | null {
  const v = String(raw ?? '').trim().toLowerCase().replace(/[\s_-]+/g, '').replace(/^fbrxendpoint/, '');
  if (v === 'essentials' || v === 'essential') return 'essentials';
  if (v === 'pro' || v === 'standard' || v === 'basic') return 'basic';
  if (v === 'ultra') return 'ultra';
  if (v === 'blackhole' || v === 'blackholeedition') return 'blackhole';
  return null;
}

/** Without a `tier` claim, a `community` key goes up to Pro, a `pro` or `enterprise` one up to Ultra. */
export function tierFor(edition: Edition, claim?: Tier | null): Tier {
  return claim ?? (edition === 'community' ? 'basic' : 'ultra');
}

/**
 * The services a key for an edition carries: `community` for Pro, `pro` for Ultra, `enterprise`
 * for Black Hole Edition (tierFor the other way round).
 */
export function licenseEditionFor(tier: Tier): Edition {
  return tier === 'blackhole' ? 'enterprise' : tier === 'ultra' ? 'pro' : 'community';
}

/** The FBRX Command tenant a license belongs to: the device joins it on its own when the key is activated. */
export const LicenseCommandSchema = z.object({
  /** The tenant's FBRX Command address (https://…). */
  url: z.string().url(),
  /** An enrollment token for that tenant. */
  enrollmentToken: z.string().min(8),
  /** FBRX Command's own certificate fingerprint, when it has no publicly trusted certificate (pinned on join). */
  fingerprint: z.string().optional(),
});
export type LicenseCommand = z.infer<typeof LicenseCommandSchema>;

export const LicensePayloadSchema = z.object({
  v: z.literal(1),
  /** License id. */
  lid: z.string(),
  tenantId: z.string(),
  customer: z.string(),
  edition: z.enum(EDITIONS),
  seats: z.number().int().min(0),
  /** Extra features on top of the edition defaults. */
  features: z.array(z.string()),
  issuedAt: z.string(),
  expiresAt: z.string().nullable(),
  /** Optional: the newest app major version this license covers (`null` = all). */
  maxMajorVersion: z.number().int().nullable(),
  /** Optional: Pro or Ultra, when the tenant decides (otherwise it follows the edition, see tierFor). */
  tier: z.enum(LICENSE_TIERS).optional(),
  /** Optional: the FBRX Command tenant to join on activation. */
  command: LicenseCommandSchema.optional(),
  /** Optional: an Education (or Home) license; staff computers start in classroom mode (see editions.ts). */
  vertical: z.enum(['business', 'education', 'home']).optional(),
  /** Optional: the one FBRX install this key works on (an FBRX account's key is for one of its computers). */
  installId: z.string().max(128).optional(),
});
export type LicensePayload = z.infer<typeof LicensePayloadSchema>;

export const LICENSE_PREFIX = 'FBRX1';

/** Why a computer may run no more than it does (see LicenseStatus.ceiling). */
export type CeilingReason = 'standalone' | 'trial' | 'organization' | 'license' | 'learner' | 'development' | 'support';

export interface LicenseStatus {
  state: 'unlicensed' | 'valid' | 'expired' | 'invalid' | 'development';
  edition: Edition;
  /** The edition this computer runs: what the person chose, under what it may run (see TIERS). */
  tier: Tier;
  /** The edition the person chose in Settings → Edition (Essentials on a new computer). */
  chosen?: Tier;
  /**
   * The most this computer may run, and why: on its own, Essentials (`standalone`), Pro during its free trial
   * (`trial`) or what was bought (`license`, up to Ultra); in an organization, what its license allows (`license`) held
   * lower by FBRX Command (`organization`).
   */
  ceiling?: Tier;
  ceilingReason?: CeilingReason;
  /** Until when this computer's Pro trial runs (`trial`). */
  trialUntil?: string | null;
  /** This computer may still start its Pro trial (on its own, nothing bought, never tried). */
  trialAvailable?: boolean;
  /**
   * Why the organization's or the FBRX account's license does not count here, in a sentence for Settings → Edition
   * (built to trust another signing key, expired, another computer's); null when nothing is wrong.
   */
  problem?: string | null;
  customer: string | null;
  tenantId: string | null;
  licenseId: string | null;
  seats: number | null;
  expiresAt: string | null;
  features: string[];
  message: string | null;
  /** Where the license came from: typed in (local), the organization's FBRX Command (managed) or the FBRX account. */
  source: 'none' | 'local' | 'managed' | 'account' | 'development' | 'support';
  /** A support engineer's pass is running this computer at full access (see support.ts); ends on its own. */
  support?: boolean;
  /** The FBRX Command address this license joins, if it names one. */
  commandUrl: string | null;
  /** Education or Home licenses (null = business). */
  vertical: 'business' | 'education' | 'home' | null;
}

export function featuresFor(payload: Pick<LicensePayload, 'edition' | 'features'> & { command?: LicenseCommand }): string[] {
  // A license that names an FBRX Command tenant always lets the device join it.
  return [...new Set([...EDITION_FEATURES[payload.edition], ...payload.features, ...(payload.command ? ['fleet'] : [])])].sort();
}

export function base64UrlEncode(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function base64UrlDecode(s: string): Uint8Array {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Splits a license key without verifying it. Use the node `verifyLicense` for trust decisions. */
export function decodeLicenseUnverified(key: string): LicensePayload | null {
  const parts = key.trim().split('.');
  if (parts.length !== 3 || parts[0] !== LICENSE_PREFIX) return null;
  try {
    const json = new TextDecoder().decode(base64UrlDecode(parts[1]));
    const parsed = LicensePayloadSchema.safeParse(JSON.parse(json));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
