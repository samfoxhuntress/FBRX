import { existsSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, normalize, resolve, sep } from 'node:path';
import type { SpecialDirs } from '../platform';
import { globToRegExp } from '../util/misc';

const CASE_INSENSITIVE = process.platform === 'win32' || process.platform === 'darwin';

export function expandPathVars(p: string, dirs: SpecialDirs & { workspace: string; data: string }): string {
  let out = p.trim();
  if (out === '~' || out.startsWith('~/') || out.startsWith('~\\')) out = dirs.home + out.slice(1);
  out = out
    .replace(/\$\{HOME\}/g, dirs.home)
    .replace(/\$\{DOCUMENTS\}/g, dirs.documents)
    .replace(/\$\{DESKTOP\}/g, dirs.desktop)
    .replace(/\$\{DOWNLOADS\}/g, dirs.downloads)
    .replace(/\$\{PICTURES\}/g, dirs.pictures)
    .replace(/\$\{WORKSPACE\}/g, dirs.workspace)
    .replace(/\$\{DATA\}/g, dirs.data);
  return normalize(out);
}

/** Resolves symlinks for the longest existing prefix so `allowed/link -> /etc` cannot escape a root. */
export function canonicalPath(p: string): string {
  let cur = resolve(p);
  const tail: string[] = [];
  while (!existsSync(cur)) {
    const parent = dirname(cur);
    if (parent === cur) break;
    tail.unshift(cur.slice(parent.length).replace(/^[\\/]/, ''));
    cur = parent;
  }
  let real = cur;
  try {
    real = realpathSync.native(cur);
  } catch {
    /* keep lexical */
  }
  return tail.length ? resolve(real, ...tail) : real;
}

function toCmp(p: string) {
  const n = p.replace(/[\\/]+/g, '/');
  return CASE_INSENSITIVE ? n.toLowerCase() : n;
}

export function isWithin(child: string, root: string): boolean {
  const c = toCmp(child);
  const r = toCmp(root).replace(/\/$/, '');
  return c === r || c.startsWith(`${r}/`);
}

/**
 * Files that hold other apps' keys, tokens and sign-ins, and the browsers' saved passwords and cookies: never reachable
 * through tools, whatever the policy's own list says (a policy saved before 2.7.1 does not have these). Fabrix has no
 * need for them, and a page it reads could ask it to send them somewhere (the red-team review, 2.7.1).
 */
export const SECRET_FILES: readonly string[] = [
  // Keys and tokens of tools and AI apps.
  '**/.env',
  '**/.env.*',
  '**/.git-credentials',
  '**/.netrc',
  '**/_netrc',
  '**/.npmrc',
  '**/.pypirc',
  '**/.docker/config.json',
  '**/.config/gh/hosts.yml',
  '**/.config/gcloud/**',
  '**/.azure/**',
  '**/.hermes/.env',
  '**/.hermes/auth.json',
  '**/AppData/Local/hermes/.env',
  '**/AppData/Local/hermes/auth.json',
  '**/.password-store/**',
  '**/*.kdbx',
  // The browsers' profiles: saved passwords, cookies and sessions.
  '**/AppData/Local/Google/Chrome/User Data/**',
  '**/AppData/Local/Microsoft/Edge/User Data/**',
  '**/AppData/Local/BraveSoftware/**',
  '**/AppData/Roaming/Mozilla/Firefox/Profiles/**',
  '**/Library/Application Support/Google/Chrome/**',
  '**/Library/Application Support/Microsoft Edge/**',
  '**/Library/Application Support/BraveSoftware/**',
  '**/Library/Application Support/Firefox/Profiles/**',
  '**/Library/Cookies/**',
  '**/.config/google-chrome/**',
  '**/.config/chromium/**',
  '**/.config/microsoft-edge/**',
  '**/.config/BraveSoftware/**',
  '**/.mozilla/firefox/**',
];
const SECRET_RES = SECRET_FILES.map((pat) => globToRegExp(pat, true));

export interface PathCheck {
  ok: boolean;
  resolved: string;
  reason?: string;
}

export function checkPath(
  path: string,
  access: 'read' | 'write',
  opts: { roots: string[]; denyPatterns: string[]; readOnly: boolean; dataDir: string; appDataDirs?: string[] },
): PathCheck {
  if (!isAbsolute(path)) return { ok: false, resolved: path, reason: `Path must be absolute: ${path}` };
  const resolved = canonicalPath(path);
  if (access === 'write' && opts.readOnly) {
    return { ok: false, resolved, reason: 'Filesystem is read-only by policy' };
  }
  // The FBRX data directory (vault database, keys, plugins) is never reachable through tools.
  if (isWithin(resolved, canonicalPath(opts.dataDir)) && !isWithin(resolved, canonicalPath(`${opts.dataDir}${sep}workspace`))) {
    return { ok: false, resolved, reason: 'FBRX OS internal data is not accessible to tools' };
  }
  // Nor are the other FBRX apps' data folders beside it (what each app says about itself, the license Endpoint shares).
  const workspace = canonicalPath(`${opts.dataDir}${sep}workspace`);
  if (!isWithin(resolved, workspace) && (opts.appDataDirs ?? []).some((d) => isWithin(resolved, canonicalPath(d)))) {
    return { ok: false, resolved, reason: 'The FBRX apps\' own data is not accessible to tools' };
  }
  const roots = opts.roots.map((r) => canonicalPath(r));
  if (!roots.some((r) => isWithin(resolved, r))) {
    return { ok: false, resolved, reason: `Path is outside the allowed folders: ${resolved}` };
  }
  const cmp = resolved.replace(/\\/g, '/');
  if (SECRET_RES.some((re) => re.test(cmp))) return { ok: false, resolved, reason: 'Other apps\' keys, tokens and saved passwords are not accessible to tools' };
  for (const pat of opts.denyPatterns) {
    if (globToRegExp(pat.replace(/\\/g, '/'), CASE_INSENSITIVE).test(cmp)) {
      return { ok: false, resolved, reason: `Path matches protected pattern "${pat}"` };
    }
  }
  return { ok: true, resolved };
}
