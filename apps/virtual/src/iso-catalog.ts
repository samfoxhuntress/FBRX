import { RELEASE_MANIFEST_URL } from '@fbrx/shared';
import { VirtualError, notFound } from './errors';
import { readServerRelease } from './server-update';

/**
 * Quick downloads for the ISO library: FBRX Server itself and the major operating systems' installers, one click each.
 * The server reads the publisher's SHA256SUMS each time, so it takes the newest point release (26.04.1, then 26.04.2…)
 * without a FBRX update, and checks the image it downloaded against the checksum listed there. FBRX Server's own ISO
 * is the newest server release in FBRX's release list (as `fbrx-server update check` finds it), checked against the
 * checksum published beside it: a VM that runs FBRX Server (a file server, a gate, the other server of a pair) starts
 * on the current version.
 */
interface IsoCatalogBase {
  id: string;
  name: string;
  note: string;
  arch: 'amd64' | 'arm64';
}

export type IsoCatalogEntry =
  | (IsoCatalogBase & {
      /** The publisher's SHA256SUMS; the image is in the same folder. */
      sums: string;
      /** The image's file name in SHA256SUMS; the first group is the point release (none: the first release). */
      file: RegExp;
    })
  | (IsoCatalogBase & { fbrxServer: true });

const UBUNTU = 'https://releases.ubuntu.com/26.04/SHA256SUMS';
// Ubuntu's ARM images are on its cdimage server.
const UBUNTU_ARM = 'https://cdimage.ubuntu.com/ubuntu/releases/26.04/release/SHA256SUMS';

export const ISO_CATALOG: IsoCatalogEntry[] = [
  { id: 'fbrx-server', name: 'FBRX Server (newest)', note: 'For a VM that runs FBRX Server: a file server, a gate, or the other server of a pair', arch: 'amd64', fbrxServer: true },
  { id: 'ubuntu-26.04-desktop', name: 'Ubuntu 26.04 LTS Desktop', note: 'Ubuntu with its desktop, for a VM you use on screen', arch: 'amd64', sums: UBUNTU, file: /^ubuntu-26\.04(?:\.(\d+))?-desktop-amd64\.iso$/ },
  { id: 'ubuntu-26.04-server', name: 'Ubuntu 26.04 LTS Server', note: 'Ubuntu without a desktop, for servers and services', arch: 'amd64', sums: UBUNTU, file: /^ubuntu-26\.04(?:\.(\d+))?-live-server-amd64\.iso$/ },
  { id: 'ubuntu-26.04-desktop', name: 'Ubuntu 26.04 LTS Desktop', note: 'Ubuntu with its desktop, for a VM you use on screen', arch: 'arm64', sums: UBUNTU_ARM, file: /^ubuntu-26\.04(?:\.(\d+))?-desktop-arm64\.iso$/ },
  { id: 'ubuntu-26.04-server', name: 'Ubuntu 26.04 LTS Server', note: 'Ubuntu without a desktop, for servers and services', arch: 'arm64', sums: UBUNTU_ARM, file: /^ubuntu-26\.04(?:\.(\d+))?-live-server-arm64\.iso$/ },
];

/** The quick downloads for this server's processor (a VM runs the same kind). */
export function isoCatalog(arch: string = process.arch): IsoCatalogEntry[] {
  const a = arch === 'arm64' ? 'arm64' : 'amd64';
  return ISO_CATALOG.filter((e) => e.arch === a);
}

/** Where FBRX Server's newest ISO is: named in the release list, or beside the server bundle there. */
export function serverIsoUrl(r: { version: string; bundle: string; iso?: string }): string {
  if (r.iso) return r.iso;
  const url = new URL(r.bundle);
  url.pathname = url.pathname.replace(/[^/]*$/, `fbrx-server-${r.version}-amd64.iso`);
  return url.toString();
}

/** Where the newest image of an entry is, and its checksum (the publisher's SHA256SUMS, or FBRX's release list). */
export async function resolveIso(e: IsoCatalogEntry, fetcher: typeof fetch = fetch, manifest: string = process.env.FBRX_SERVER_UPDATE_URL || RELEASE_MANIFEST_URL): Promise<{ url: string; name: string; sha256: string }> {
  if ('fbrxServer' in e) {
    const r = await readServerRelease(manifest, fetcher).catch((err: Error) => {
      throw new VirtualError(502, `Could not find the newest FBRX Server: ${err.message}`);
    });
    const url = serverIsoUrl(r);
    if (!/^https:\/\//.test(url)) throw new VirtualError(502, 'The release list names no download address for the FBRX Server ISO');
    const sums = await fetcher(`${url}.sha256`, { signal: AbortSignal.timeout(20_000), redirect: 'follow' }).catch(() => null);
    const sha256 = sums?.ok ? /\b([a-f0-9]{64})\b/i.exec((await sums.text()).slice(0, 4096))?.[1]?.toLowerCase() : undefined;
    // Never an ISO that cannot be checked.
    if (!sha256) throw new VirtualError(502, `FBRX Server ${r.version}'s ISO has no published checksum to check it against`);
    return { url, name: decodeURIComponent(url.split('/').pop()!), sha256 };
  }
  const res = await fetcher(e.sums, { signal: AbortSignal.timeout(20_000), redirect: 'follow' }).catch(() => null);
  if (!res?.ok) throw new VirtualError(502, `Could not reach ${new URL(e.sums).host} to find the newest ${e.name}`);
  const text = (await res.text()).slice(0, 256 * 1024);
  let best: { name: string; sha256: string; point: number } | null = null;
  for (const line of text.split('\n')) {
    const m = /^([0-9a-f]{64}) [ *](\S+)\s*$/i.exec(line.trim());
    const f = m ? e.file.exec(m[2]) : null;
    if (!m || !f) continue;
    const point = Number(f[1] ?? 0);
    if (!best || point > best.point) best = { name: m[2], sha256: m[1].toLowerCase(), point };
  }
  if (!best) throw notFound(`${e.name} is not listed at ${new URL(e.sums).host} right now`);
  return { url: new URL(best.name, e.sums).toString(), name: best.name, sha256: best.sha256 };
}
