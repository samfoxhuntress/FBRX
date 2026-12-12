import type { GuardianFinding } from '@fbrx/shared';
import type { ToolResources } from '../tools/types';

/**
 * What leaves this computer through a tool, checked before it goes (the red-team review, 2.7.1). A page the agent
 * reads can tell it to read a file and send it somewhere, and both steps were allowed without asking: reading is, and
 * so is the network. Now a request that sends data (anything but GET or HEAD) asks first, and so does one that carries
 * words the same run read from this computer, wherever in the request they are (its address, its body, its headers,
 * plainly, encoded for an address, or as base64 or hex).
 *
 * A run's reads are kept as fingerprints, not text: anchored 24-character pieces, hashed (winnowing), so a piece of a
 * file is found in a request whatever comes before it, without keeping the file.
 */

/** Characters in a fingerprinted piece: long enough that ordinary words do not match by chance. */
const K = 24;
/** One piece in sixteen is kept, chosen by its content, so the same text is kept wherever it appears. */
const ANCHOR = 15;
const MAX_PIECES_PER_RUN = 400_000;
const MAX_RUNS = 32;
/** How much of a request is looked at. */
const MAX_CHECKED = 256 * 1024;

const normalize = (s: string) => s.toLowerCase().replace(/\s+/g, ' ');

/** Calls fn with the hash of every K-character piece of the text (a rolling polynomial hash). */
function eachPiece(text: string, fn: (h: number) => boolean | void): void {
  if (text.length < K) return;
  const B = 0x01000193;
  let pow = 1;
  for (let i = 0; i < K - 1; i++) pow = Math.imul(pow, B);
  let h = 0;
  for (let i = 0; i < K; i++) h = (Math.imul(h, B) + text.charCodeAt(i)) | 0;
  if (fn(h >>> 0)) return;
  for (let i = K; i < text.length; i++) {
    h = (Math.imul(h - Math.imul(text.charCodeAt(i - K), pow), B) + text.charCodeAt(i)) | 0;
    if (fn(h >>> 0)) return;
  }
}

/** What each recent run read from this computer, as fingerprints. */
export class RunReads {
  private readonly runs = new Map<string, Set<number>>();

  record(runId: string, text: string): void {
    if (!text) return;
    let set = this.runs.get(runId);
    if (!set) {
      set = new Set();
      this.runs.set(runId, set);
      // The oldest runs are forgotten first.
      while (this.runs.size > MAX_RUNS) this.runs.delete(this.runs.keys().next().value!);
    }
    const s = set;
    eachPiece(normalize(text), (h) => {
      if ((h & ANCHOR) === 0) s.add(h);
      return s.size >= MAX_PIECES_PER_RUN;
    });
  }

  /** Whether the text holds a piece of what this run read. */
  carries(runId: string, text: string): boolean {
    const set = this.runs.get(runId);
    if (!set?.size) return false;
    let found = false;
    eachPiece(normalize(text.slice(0, MAX_CHECKED)), (h) => (found = (h & ANCHOR) === 0 && set.has(h)));
    return found;
  }

  forget(runId: string): void {
    this.runs.delete(runId);
  }
}

const str = (v: unknown) => (typeof v === 'string' ? v : v == null ? '' : JSON.stringify(v));

function decodeUri(s: string): string {
  try {
    return decodeURIComponent(s.replace(/\+/g, ' '));
  } catch {
    return s;
  }
}

/** Base64 or hex that decodes to text, as text. */
function decodedText(s: string): string | null {
  const t = s.trim();
  let buf: Buffer | null = null;
  if (/^[0-9a-f]{48,}$/i.test(t) && t.length % 2 === 0) buf = Buffer.from(t, 'hex');
  else if (/^[A-Za-z0-9+/_-]{32,}={0,2}$/.test(t)) buf = Buffer.from(t.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
  if (!buf?.length) return null;
  const text = buf.toString('utf8');
  // Mostly printable: text, not an image or a key.
  const printable = text.replace(/[^\x20-\x7e -￿\s]/g, '').length;
  return printable / text.length > 0.9 ? text : null;
}

/** The parts of a call that would carry data out: each address's path and query, and the input's own text. */
export function outboundText(input: unknown, resources: ToolResources): string {
  const parts: string[] = [];
  const addresses = [...(resources.urls ?? [])];
  const i = input && typeof input === 'object' ? (input as Record<string, unknown>) : {};
  if (typeof i.url === 'string') addresses.push(i.url);
  for (const a of addresses) {
    try {
      const u = new URL(a);
      parts.push(decodeUri(u.pathname));
      for (const [k, v] of u.searchParams) parts.push(k, v);
      if (u.hash) parts.push(decodeUri(u.hash.slice(1)));
    } catch {
      parts.push(a);
    }
  }
  for (const [k, v] of Object.entries(i)) if (k !== 'url') parts.push(str(v));
  // Each piece also as what it decodes to.
  const words = parts.join('\n').split(/[\s"'&=?/:;,{}[\]]+/);
  for (const w of words) {
    const d = decodedText(w);
    if (d) parts.push(d);
  }
  return parts.join('\n');
}

/** A request that sends data, not only asks for some: any method but GET and HEAD, or a body. */
export function sendsData(input: unknown): string | null {
  const i = input && typeof input === 'object' ? (input as Record<string, unknown>) : {};
  const method = typeof i.method === 'string' ? i.method.toUpperCase() : 'GET';
  if (method !== 'GET' && method !== 'HEAD') return `a ${method} request`;
  if (typeof i.body === 'string' ? i.body.length > 0 : i.body != null) return 'a request with a body';
  return null;
}

const hostOf = (input: unknown, resources: ToolResources): string => {
  const a = resources.urls?.[0] ?? (input && typeof input === 'object' ? (input as { url?: unknown }).url : undefined);
  try {
    return typeof a === 'string' ? new URL(a).host : 'the internet';
  } catch {
    return 'the internet';
  }
};

/** What the guardian says about a call that goes onto the network, given what its run read here. */
export function outboundFindings(input: unknown, resources: ToolResources, reads: RunReads, runId: string | null): GuardianFinding[] {
  const out: GuardianFinding[] = [];
  const host = hostOf(input, resources);
  const data = sendsData(input);
  if (data) out.push({ severity: 'warning', code: 'sends-data', message: `It would send data to ${host} (${data})` });
  if (runId && reads.carries(runId, outboundText(input, resources))) {
    out.push({ severity: 'warning', code: 'sends-what-it-read', message: `It would send what it read on this computer to ${host}` });
  }
  return out;
}
