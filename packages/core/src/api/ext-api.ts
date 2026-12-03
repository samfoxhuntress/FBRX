import { readFile } from 'node:fs/promises';
import { userInfo } from 'node:os';
import { basename, join } from 'node:path';
import { openRemote, remoteViewers } from '../network/remote-desktop';
import { systemInventory } from '../system/inventory';
import { deviceReport, ejectDrive, systemSources, testDriveSpeed } from '../system/devices';
import { monitorControls, setMonitor } from '../system/monitor-control';
import { setXrdp, xrdpStatus } from '../system/xrdp';
import { z } from 'zod';
import {
  ALERT_CHANNELS,
  atLeast,
  CALENDAR_LINKS,
  CALENDAR_REPEATS,
  CALENDAR_SHOW_AS,
  EVENT_LEVELS,
  VOICE_DOWNLOAD_IDS,
  LAB_FEATURES,
  MESH_ACTIONS,
  MESSAGE_MAX_CHARS,
  ASSIST_ACTIONS,
  ASSIST_PRIORITIES,
  ASSIST_TOOLS,
  isIP,
  NETENV_DEVICE_ACTIONS,
  NETENV_KINDS,
  HELPDESK_SCOPES,
  TICKET_CATEGORIES,
  TICKET_PRIORITIES,
  TICKET_STATUSES,
  MIGRATE_ENGINES,
  MIGRATE_MODES,
  PRINTER_ACTIONS,
  MONITOR_FEATURES,
  STORAGE_ACTIONS,
  TASK_STATUSES,
  VM_ACTIONS,
  type ExtMethods,
  type SpotlightItem,
  TIERS,
  remoteInputProblem,
} from '@fbrx/shared';
import { newId, type ConsoleBookmark, type ViewSnippet } from '@fbrx/shared';
import { CoreError, errorMessage } from '../errors';
import { parseConnectionFile } from '../view/imports';
import type { Kernel } from '../kernel';
import { checkLink } from '../security/linkcheck';
import { eventLogs, queryEvents } from '../system/events';
import { expandPath } from '../system/files';
import * as lab from '../windows/lab';
import * as sec from '../windows/security';
import * as space from '../system/space';
import * as storage from '../windows/storage';
import * as fixes from '../windows/troubleshoot';
import * as updates from '../windows/updates';

const MigrateRequestSchema = z.object({
  engine: z.enum(MIGRATE_ENGINES),
  mode: z.enum(MIGRATE_MODES),
  source: z.string().min(1).max(1024),
  dest: z.string().min(1).max(1024),
  subfolders: z.boolean().optional(),
  permissions: z.boolean().optional(),
  skipJunk: z.boolean().optional(),
  retries: z.number().int().min(0).max(10).optional(),
  threads: z.number().int().min(1).max(64).optional(),
  excludeFiles: z.array(z.string().max(200)).max(50).optional(),
  excludeDirs: z.array(z.string().max(200)).max(50).optional(),
  dryRun: z.boolean().optional(),
});
import type { CallContext } from './core-api';

type Handler = (params: any, ctx: CallContext) => unknown | Promise<unknown>;

const Id = z.object({ id: z.string().min(1) });
const Path = z.object({ path: z.string().min(1).max(4096) });
const ReqId = z.string().min(1).max(64);
const CodeName = z.object({ name: z.string().min(1).max(100) });
const VIRUSTOTAL_SECRET = 'VIRUSTOTAL_API_KEY';

const SpotlightItemSchema = z.object({
  id: z.string().max(4200),
  kind: z.string().max(20),
  title: z.string().max(500),
  subtitle: z.string().max(5000).optional(),
  score: z.number(),
  action: z.discriminatedUnion('type', [
    z.object({ type: z.literal('nav'), route: z.string().max(200) }),
    z.object({ type: z.literal('copy'), text: z.string().max(200_000) }),
    z.object({ type: z.literal('open'), path: z.string().max(4096) }),
    z.object({ type: z.literal('app'), appId: z.string().max(500) }),
    z.object({ type: z.literal('url'), url: z.string().max(4096) }),
    z.object({ type: z.literal('system'), name: z.string().max(20), confirm: z.boolean() }),
    z.object({ type: z.literal('ask'), prompt: z.string().max(10_000) }),
  ]),
});

/**
 * Handlers for the command-center modules. Requests that do not come from the person at the workstation (Local API,
 * remote commands) may only read files inside the folders governance allows.
 */
/** An event as the person enters it (the FBRX calendar takes all of it; an Outlook calendar, up to the notes). */
const CalendarEventInput = z.object({
  title: z.string().trim().min(1).max(255),
  start: z.string().min(1).max(40),
  end: z.string().max(40).optional(),
  durationMinutes: z.number().int().min(5).max(1440).optional(),
  allDay: z.boolean().optional(),
  location: z.string().max(255).optional(),
  notes: z.string().max(4000).optional(),
  repeat: z.enum(CALENDAR_REPEATS).optional(),
  repeatUntil: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  link: z.object({ kind: z.enum(CALENDAR_LINKS), id: z.string().min(1).max(100) }).nullable().optional(),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).nullable().optional(),
  showAs: z.enum(CALENDAR_SHOW_AS).optional(),
});

/** Refuses a Terminal call when there is a reason (the organization turned it off, or the edition lacks it). */
function refuseTerminal(why: string | null): undefined {
  if (why) throw new CoreError(why.startsWith('Your organization') ? 'FORBIDDEN' : 'FEATURE_UNAVAILABLE', why);
  return undefined;
}

export function buildExtApi(k: Kernel): Record<keyof ExtMethods, Handler> {
  const vt = () => (k.vault.isUnlocked ? k.vault.get(VIRUSTOTAL_SECRET) : undefined);
  const guardPath = (p: string, ctx: CallContext) => {
    const full = expandPath(p);
    if (ctx.origin !== 'user' && !k.policy.allowedRoots().some((r) => full === r || full.startsWith(r.endsWith('\\') || r.endsWith('/') ? r : `${r}${process.platform === 'win32' ? '\\' : '/'}`))) {
      throw new CoreError('FORBIDDEN', 'That folder is outside the folders automation may read');
    }
    return full;
  };

  return {
    // ------------------------------------------------------------------------------------- workspace
    'notes.list': (p) => k.workspace.listNotes(z.object({ projectId: z.string().optional(), query: z.string().max(200).optional() }).parse(p ?? {})),
    'notes.save': (p) => k.workspace.saveNote(p),
    'notes.delete': (p) => ({ deleted: k.workspace.deleteNote(Id.parse(p).id) }),
    'tasks.list': (p) => k.workspace.listTasks(z.object({ projectId: z.string().optional(), status: z.enum(TASK_STATUSES).optional() }).parse(p ?? {})),
    'tasks.save': (p) => k.workspace.saveTask(p),
    'tasks.delete': (p) => ({ deleted: k.workspace.deleteTask(Id.parse(p).id) }),
    'projects.list': () => k.workspace.listProjects(),
    'projects.save': (p) => k.workspace.saveProject(p),
    'projects.delete': (p) => {
      const q = z.object({ id: z.string(), cascade: z.boolean().optional() }).parse(p);
      return { deleted: k.workspace.deleteProject(q.id, q.cascade) };
    },
    'snippets.list': (p) => k.workspace.listSnippets(z.object({ projectId: z.string().optional(), query: z.string().max(200).optional() }).parse(p ?? {})),
    'snippets.save': (p) => k.workspace.saveSnippet(p),
    'snippets.delete': (p) => ({ deleted: k.workspace.deleteSnippet(Id.parse(p).id) }),

    // ------------------------------------------------------------------------------- system & files
    'sysinfo.static': () => k.monitor.static(),
    'sysinfo.live': () => k.monitor.live(),
    'processes.list': (p) => k.monitor.processes(z.object({ sort: z.enum(['cpu', 'memory']).optional(), filter: z.string().max(100).optional(), limit: z.number().int().min(1).max(1000).optional() }).parse(p ?? {})),
    'processes.kill': async (p) => {
      const { pid } = z.object({ pid: z.number().int() }).parse(p);
      const name = (await k.monitor.processes({ filter: String(pid), limit: 5 })).list.find((x) => x.pid === pid)?.name;
      return { killed: k.monitor.kill(pid, name) };
    },
    'files.home': () => k.files.home(),
    'files.list': (p, ctx) => {
      const q = z.object({ path: z.string().min(1), hidden: z.boolean().optional() }).parse(p);
      return k.files.list(guardPath(q.path, ctx), q.hidden);
    },
    'files.read': (p, ctx) => k.files.read(guardPath(Path.parse(p).path, ctx)),
    'files.write': async (p) => {
      const q = z.object({ path: z.string().min(1), content: z.string() }).parse(p);
      await k.files.write(q.path, q.content);
      return { ok: true };
    },
    'files.open': (p) => {
      k.files.open(Path.parse(p).path);
      return { ok: true };
    },
    'files.search': async (p, ctx) => {
      const q = z.object({ root: z.string().min(1), pattern: z.string().min(1).max(200) }).parse(p);
      return { results: await k.files.search(guardPath(q.root, ctx), q.pattern) };
    },
    'terminal.run': (p) => {
      refuseTerminal(k.terminalOff());
      const q = z.object({ command: z.string().min(1).max(10_000), cwd: z.string().optional(), shell: z.enum(['pwsh', 'powershell', 'cmd', 'sh']).optional() }).parse(p);
      k.audit.append({ category: 'terminal', action: 'run', actor: 'user', outcome: 'info', details: { command: q.command.slice(0, 500), shell: q.shell ?? 'default' } });
      return k.terminal.run(q.command, q.cwd, q.shell);
    },
    'terminal.kill': (p) => ({ killed: k.terminal.kill(z.object({ sessionId: z.string() }).parse(p).sessionId) }),
    'terminal.shells': () => k.terminal.shells(),

    // -------------------------------------------------------------------------------------- spotlight
    'spotlight.query': (p) => k.spotlight.query(z.object({ q: z.string().max(500) }).parse(p).q),
    'spotlight.files': (p) => k.spotlight.files(z.object({ q: z.string().max(500) }).parse(p).q),
    'spotlight.run': async (p) => {
      const q = z.object({ item: SpotlightItemSchema, modifier: z.enum(['reveal', 'copy']).optional() }).parse(p);
      const item = q.item as SpotlightItem;
      k.spotlight.remember(item);
      const a = item.action;
      if (a.type === 'nav') return { ok: true, navigate: a.route };
      if (a.type === 'ask') return { ok: true, ask: a.prompt };
      if (a.type === 'copy') return { ok: true };
      if (q.modifier === 'reveal' && a.type === 'open') {
        k.files.open(join(a.path, '..'));
        return { ok: true };
      }
      const message = await k.spotlight.launch(a);
      return { ok: true, message };
    },
    'spotlight.ask': async (p, ctx) => {
      const { q } = z.object({ q: z.string().min(1).max(4000) }).parse(p);
      const r = await k.agent.runToCompletion({ message: `${q}\n\n(Answer briefly: this question came from the Spotlight search bar.)`, origin: ctx.origin, actor: ctx.actor });
      return { answer: r.answer || r.error || 'No answer' };
    },

    // ----------------------------------------------------------------------------------------- alerts
    'alerts.rules': () => k.alerts.rules(),
    'alerts.inbox': (p) => k.alerts.inbox(z.object({ limit: z.number().int().optional(), unreadOnly: z.boolean().optional() }).parse(p ?? {})),
    // An organization alert: FBRX Command hears it at once (its escalation stops), and so do the other computers.
    'alerts.acknowledge': (p, ctx) => {
      const q = z.object({ id: z.string(), note: z.string().max(500).optional() }).parse(p);
      const item = k.alerts.inbox({ limit: 1000 }).find((a) => a.id === q.id);
      if (!item?.org) throw new CoreError('NOT_FOUND', 'That is not an alert from your organization');
      const by = k.settings.get().profile.name.trim() || userInfo().username || 'someone';
      if (!k.fleet.acknowledgeAlert(item.org.alertId, by, q.note)) throw new CoreError('UNAVAILABLE', 'FBRX Command cannot be reached right now. Try again in a moment.');
      k.audit.append({ category: 'alerts', action: 'org.acknowledged', actor: ctx.actor, outcome: 'success', details: { alertId: item.org.alertId } });
      return k.alerts.acknowledgedHere(q.id, by);
    },
    'alerts.markRead': (p) => {
      k.alerts.markRead(Id.parse(p).id);
      return { ok: true };
    },
    'alerts.delete': (p) => {
      k.alerts.remove(Id.parse(p).id);
      return { ok: true };
    },
    'alerts.test': (p) => k.alerts.test(z.object({ channel: z.enum(ALERT_CHANNELS) }).parse(p).channel),
    'alerts.counts': () => k.alerts.counts(),

    // ---------------------------------------------------------------------------------------- storage
    'storage.drives': () => storage.drives(),
    'storage.disks': () => storage.physicalDisks(),
    'storage.cleanupInfo': () => storage.cleanupInfo(),
    'storage.cleanTemp': () => storage.cleanTemp(),
    'storage.emptyRecycleBin': async () => {
      await storage.emptyRecycleBin();
      return { ok: true };
    },
    'storage.analyze': (p, ctx) => storage.analyzeFolder(guardPath(Path.parse(p).path, ctx)),
    // The space map; Endpoint Ultra scans deeper and shows what grew or shrank since the folder was last mapped.
    'storage.space': async (p, ctx) => {
      const path = guardPath(Path.parse(p).path, ctx);
      const ultra = !k.ultraOnly('Deep scans');
      const map = await space.spaceMap(path, { deep: ultra });
      const saved = k.meta.get<Record<string, { at: string; total: number; children: Record<string, number> }>>('storage.spaceMaps') ?? {};
      const before = ultra ? saved[path] : undefined;
      if (ultra && !map.partial) {
        const kept = Object.entries({ ...saved, [path]: { at: new Date().toISOString(), ...space.spaceSummary(map) } })
          .sort((a, b) => b[1].at.localeCompare(a[1].at))
          .slice(0, 30);
        k.meta.set('storage.spaceMaps', Object.fromEntries(kept));
      }
      return { ...map, ultra, changes: before ? space.spaceChanges(before, map) : null, since: before?.at ?? null };
    },
    'storage.hogs': () => space.spaceHogs(),
    'storage.clearHog': async (p) => {
      const q = z.object({ id: z.string().max(40), path: z.string().max(4096).optional() }).parse(p);
      const r = await space.clearHog(q.id, q.path ? expandPath(q.path) : undefined);
      k.audit.append({ category: 'system', action: 'storage.clear', actor: 'user', target: q.path ?? q.id, outcome: 'success', details: { freed: r.freed, skipped: r.skipped } });
      return r;
    },
    'storage.duplicates': async (p, ctx) => {
      const why = k.ultraOnly('Duplicate files');
      if (why) throw new CoreError('FORBIDDEN', why);
      return space.duplicates(guardPath(Path.parse(p).path, ctx));
    },
    'files.trash': async (p) => {
      const q = z.object({ paths: z.array(z.string().min(1).max(4096)).min(1).max(200) }).parse(p);
      if (!k.platform.trash) throw new CoreError('UNAVAILABLE', 'Moving to the Trash needs the FBRX desktop app');
      const failed: string[] = [];
      // FBRX's own data folder never goes to the Trash this way.
      const own = (path: string) => path === k.paths.root || path.startsWith(join(k.paths.root, ''));
      for (const path of q.paths.map((x) => expandPath(x))) {
        if (own(path)) failed.push(path);
        else await k.platform.trash(path).catch(() => failed.push(path));
      }
      k.audit.append({ category: 'system', action: 'files.trash', actor: 'user', target: q.paths.length === 1 ? q.paths[0] : `${q.paths.length} items`, outcome: failed.length ? 'failure' : 'success', details: { failed: failed.length } });
      return { trashed: q.paths.length - failed.length, failed };
    },
    'storage.maintenance': (p) =>
      storage.maintenance(z.object({ action: z.enum(STORAGE_ACTIONS), letter: z.string().max(3).optional(), value: z.string().max(64).optional(), disk: z.number().int().optional(), partition: z.number().int().optional() }).parse(p)),

    // --------------------------------------------------------------------------------------- security
    'security.defender': () => sec.defenderStatus(),
    'security.defenderPrefs': () => sec.defenderPrefs(),
    'security.setDefenderPref': (p) => {
      const q = z.object({ name: z.string(), value: z.union([z.boolean(), z.number(), z.string().max(100)]) }).parse(p);
      return sec.setDefenderPref(q.name, q.value);
    },
    'security.exclusion': (p) => {
      const q = z.object({ kind: z.enum(['path', 'ext', 'process']), value: z.string().min(1).max(1024), remove: z.boolean().optional() }).parse(p);
      return sec.exclusion(q.kind, q.value, q.remove);
    },
    'security.threats': () => sec.threats(),
    'security.scan': (p) => {
      const q = z.object({ type: z.enum(['quick', 'full', 'custom']), path: z.string().optional() }).parse(p);
      return sec.scan(q.type, q.path);
    },
    'security.updateSignatures': () => sec.updateSignatures(),
    'security.removeThreats': () => sec.removeThreats(),
    'security.firewall': () => sec.firewall(),
    'security.setFirewall': (p) => {
      const q = z.object({ profile: z.enum(['Domain', 'Private', 'Public']), enabled: z.boolean() }).parse(p);
      return sec.setFirewall(q.profile, q.enabled);
    },
    'security.ports': () => sec.listeningPorts(),
    'security.processAudit': () => sec.processAudit(),
    'security.startup': () => sec.startupAudit(),
    'security.fileReport': async (p, ctx) => {
      const file = guardPath(Path.parse(p).path, ctx);
      const report = await sec.fileReport(file, vt());
      return { ...report, shield: (await k.shield.check(file).catch(() => null))?.verdict ?? null };
    },
    'security.linkCheck': (p) => {
      if (!k.internetAllowed()) throw new CoreError('POLICY_DENIED', 'Your organization blocks internet access from FBRX OS');
      return checkLink(z.object({ url: z.string().min(1).max(4096) }).parse(p).url, { virustotalKey: vt() });
    },
    'security.sandbox': async (p) => {
      await sec.openSandbox(z.object({ url: z.string().max(4096).optional(), folder: z.string().optional(), networking: z.boolean().optional() }).parse(p ?? {}), k.paths.tmp);
      return { ok: true };
    },
    'security.open': (p) => {
      sec.openSecurityPage(z.object({ page: z.string() }).parse(p).page);
      return { ok: true };
    },

    // ---------------------------------------------------------------------------------- troubleshoot
    'bugs.scan': (p) => fixes.bugScan(z.object({ days: z.number().int().min(1).max(30).optional() }).parse(p ?? {}).days),
    'bugs.fixes': () => fixes.fixes(),
    'bugs.events': (p) => {
      const q = z.object({ log: z.enum(['System', 'Application', 'Setup']), days: z.number().int().min(1).max(30).optional(), minLevel: z.enum(['error', 'warning', 'information']).optional(), limit: z.number().int().min(1).max(2000).optional() }).parse(p);
      return fixes.eventLog(q.log, q.days, q.minLevel, q.limit);
    },
    'bugs.fix': (p) => {
      const q = z.object({ id: z.string().max(40), target: z.string().max(512).optional() }).parse(p);
      return fixes.runFix(q.id, q.target);
    },

    // --------------------------------------------------------------------------------------- updates
    'winupdates.apps': () => updates.appUpgrades(),
    'winupdates.upgradeApp': (p) => {
      const q = z.object({ id: z.string().min(1).max(130), reqId: ReqId }).parse(p);
      return updates.upgradeApp(q.id, (line) => k.events.emit('winupdates.event', { reqId: q.reqId, line }));
    },
    'winupdates.windows': () => updates.windowsUpdates(),
    'winupdates.drivers': () => updates.drivers(),
    'winupdates.hotfixes': () => updates.hotfixes(),
    'winupdates.open': (p) => {
      updates.openUpdatePage(z.object({ page: z.enum(['check', 'history', 'advanced', 'optional', 'store']) }).parse(p).page);
      return { ok: true };
    },

    // ------------------------------------------------------------------------------------------- lab
    'lab.status': () => lab.labStatus(),
    'lab.enableFeature': (p) => lab.enableFeature(z.object({ feature: z.enum(LAB_FEATURES) }).parse(p).feature),
    'lab.vms': (p) => lab.vmList(!!z.object({ elevated: z.boolean().optional() }).parse(p ?? {}).elevated),
    'lab.createVm': (p) =>
      lab.createVm(
        z
          .object({
            name: z.string().min(1).max(60),
            os: z.enum(['windows', 'linux']),
            cpus: z.number().int().min(1).max(32),
            memoryGB: z.number().min(1).max(64),
            diskGB: z.number().int().min(10).max(2000),
            network: z.enum(['none', 'isolated', 'internet']),
            iso: z.string().max(1024).optional(),
            hardened: z.boolean().optional(),
          })
          .parse(p),
      ),
    'lab.vmAction': (p) => {
      const q = z.object({ name: z.string().min(1).max(100), action: z.enum(VM_ACTIONS), arg: z.string().max(100).optional() }).parse(p);
      return lab.vmAction(q.name, q.action, q.arg);
    },
    'lab.openManager': () => {
      lab.openManager();
      return { ok: true };
    },
    'lab.openConsole': (p) => {
      lab.openConsole(z.object({ name: z.string().min(1).max(100) }).parse(p).name);
      return { ok: true };
    },

    // ------------------------------------------------------------------------------------------- vpn
    'vpn.status': () => k.vpn.status(),
    'vpn.add': async (p) => {
      const q = z.object({ name: z.string().max(60), settings: z.string().min(20).max(4000).optional(), path: z.string().min(1).max(1000).optional() }).parse(p);
      if (!q.settings && !q.path) throw new CoreError('INVALID_ARGUMENT', 'Paste the settings, or pick the file the gate gave');
      const settings = q.settings ?? (await readFile(expandPath(q.path!), 'utf8')).slice(0, 4000);
      return k.vpn.add({ name: q.name, settings });
    },
    'vpn.remove': async (p) => ({ removed: await k.vpn.remove(z.object({ id: z.string().min(1).max(80) }).parse(p).id) }),
    'vpn.connect': (p) => k.vpn.connect(z.object({ id: z.string().min(1).max(80) }).parse(p).id),
    'vpn.disconnect': () => k.vpn.disconnect(),
    'vpn.install': () => k.vpn.install(),
    'vpn.check': () => k.vpn.check(),

    // --------------------------------------------------------------------------------------- network
    'net.context': () => k.net.context(),
    'net.publicIp': () => k.net.publicIp(),
    'net.ping': (p) => {
      const q = z.object({ host: z.string().min(1).max(253), count: z.number().int().min(1).max(50).optional() }).parse(p);
      return k.net.ping(q.host, q.count);
    },
    'net.traceroute': (p) => {
      const q = z.object({ host: z.string().min(1).max(253), reqId: ReqId }).parse(p);
      return k.net.traceroute(q.host, q.reqId);
    },
    'net.scan': async (p) => {
      const q = z.object({ reqId: ReqId, subnet: z.string().max(20).optional(), label: z.string().max(80).optional() }).parse(p);
      const scan = await k.net.scan(q.reqId, q.subnet, q.label);
      const known = k.net.knownMacs(scan.id);
      if (known.size) {
        for (const d of scan.devices) {
          if (d.mac && !d.isSelf && !known.has(d.mac.toLowerCase())) {
            void k.alerts.fire('new_device', 'New device on your network', `${d.name ?? 'Unknown device'} (${d.vendor ?? 'unknown maker'}) at ${d.ip}, MAC ${d.mac}.`, { key: d.mac });
          }
        }
      }
      return scan;
    },
    'net.scans': () => k.net.scans(),
    'net.scanGet': (p) => k.net.getScan(Id.parse(p).id),
    'net.scanDelete': (p) => ({ deleted: k.net.deleteScan(Id.parse(p).id) }),
    'net.compare': (p) => {
      const q = z.object({ a: z.string(), b: z.string() }).parse(p);
      return k.net.compare(q.a, q.b);
    },
    'net.exportCsv': (p) => {
      const q = z.object({ id: z.string(), path: z.string().min(1) }).parse(p);
      return k.net.exportCsv(q.id, expandPath(q.path));
    },
    'net.speedTest': (p) => k.net.speedTest(z.object({ reqId: ReqId }).parse(p).reqId),
    'net.speedHistory': () => k.net.speedHistory(),
    'net.wifi': () => k.net.wifi(),
    'net.wifiChannels': () => k.net.wifiChannels({ ultra: k.networkTools() }),
    'net.bluetooth': () => k.net.bluetooth(),
    'net.printers': () => k.net.printers(),
    'net.printerAction': async (p) => {
      const q = z.object({ name: z.string().max(256), action: z.enum(PRINTER_ACTIONS) }).parse(p);
      await k.net.printerAction(q.name, q.action);
      return { ok: true };
    },
    'net.dns': (p) => k.net.dnsTest(z.object({ name: z.string().min(1).max(253) }).parse(p).name),
    'pc.inventory': (p) => systemInventory(!!(p as { fresh?: boolean } | undefined)?.fresh),
    // This PC → Devices (2.5.0): looking and ejecting both come with Pro.
    'pc.deviceReport': () => {
      if (!atLeast(k.license.status().tier, 'basic')) throw new CoreError('FEATURE_UNAVAILABLE', 'Devices come with FBRX Endpoint Pro');
      // Windows keeps a printer's address on its port: Network Center's printer list has it, for the ink levels.
      return deviceReport(systemSources(process.platform === 'win32' ? { printerHosts: () => k.net.printers().then((l) => l.map((p) => ({ name: p.name, ip: p.ip }))) } : {}));
    },
    'pc.driveSpeed': (p) => {
      if (!atLeast(k.license.status().tier, 'basic')) throw new CoreError('FEATURE_UNAVAILABLE', 'Devices come with FBRX Endpoint Pro');
      const device = z.object({ device: z.string().min(1).max(200) }).parse(p).device;
      k.audit.append({ category: 'devices', action: 'drive.speedTest', actor: 'user', outcome: 'info', details: { device } });
      return testDriveSpeed(device);
    },
    'pc.monitorControls': () => {
      if (!atLeast(k.license.status().tier, 'basic')) throw new CoreError('FEATURE_UNAVAILABLE', 'Devices come with FBRX Endpoint Pro');
      return monitorControls();
    },
    'pc.setMonitor': (p) => {
      if (!atLeast(k.license.status().tier, 'basic')) throw new CoreError('FEATURE_UNAVAILABLE', 'Devices come with FBRX Endpoint Pro');
      const q = z.object({ id: z.string().min(1).max(40), feature: z.enum(MONITOR_FEATURES), value: z.number().int().min(0).max(255) }).parse(p);
      return setMonitor(q.id, q.feature, q.value);
    },
    // Remote desktop on Linux (xrdp): Pro and up, like remote screen.
    'pc.xrdpStatus': () => xrdpStatus(),
    'pc.setXrdp': async (p) => {
      if (!atLeast(k.license.status().tier, 'basic')) throw new CoreError('FEATURE_UNAVAILABLE', 'Remote desktop comes with FBRX Endpoint Pro');
      const on = z.object({ on: z.boolean() }).parse(p).on;
      try {
        const s = await setXrdp(on);
        k.audit.append({ category: 'remote', action: on ? 'xrdp.setUp' : 'xrdp.turnedOff', actor: 'user', outcome: 'success', details: { port: s.port, running: s.running } });
        return s;
      } catch (e) {
        k.audit.append({ category: 'remote', action: on ? 'xrdp.setUp' : 'xrdp.turnedOff', actor: 'user', outcome: 'failure', details: { error: errorMessage(e).slice(0, 300) } });
        throw e;
      }
    },
    'pc.ejectDrive': (p) => {
      if (!atLeast(k.license.status().tier, 'basic')) throw new CoreError('FEATURE_UNAVAILABLE', 'Devices come with FBRX Endpoint Pro');
      return ejectDrive(z.object({ device: z.string().min(1).max(200) }).parse(p).device);
    },
    'net.diagnose': (p) => k.net.diagnose({ target: z.object({ target: z.string().max(253).optional() }).parse(p ?? {}).target || undefined, online: true, has: (t) => k.registry.get(t) != null }),
    'net.port': (p) => {
      const q = z.object({ host: z.string().min(1).max(253), port: z.number().int() }).parse(p);
      return k.net.port(q.host, q.port);
    },
    'net.adapters': () => k.net.adapters(),
    'net.setIp': (p) =>
      k.net.setIp(
        z
          .object({
            alias: z.string().min(1).max(256),
            mode: z.enum(['dhcp', 'static', 'secondary', 'removeSecondary']),
            ip: z.string().max(15).optional(),
            prefix: z.union([z.number(), z.string().max(15)]).optional(),
            gateway: z.string().max(15).optional(),
            dns: z.array(z.string().max(15)).max(4).optional(),
          })
          .parse(p),
      ),
    'net.ssh': (p) => {
      const q = z.object({ host: z.string().min(1).max(253), user: z.string().max(64).optional(), port: z.number().int().optional() }).parse(p);
      k.net.ssh(q.host, q.user, q.port);
      return { ok: true };
    },
    'net.vendorInfo': () => k.vendors.info(),
    'net.vendorUpdate': () => k.vendors.update(),
    'net.macLookup': (p) => k.vendors.lookup(z.object({ mac: z.string().min(1).max(64) }).parse(p).mac),
    'helpdesk.status': () => k.helpdesk.status(),
    'helpdesk.tickets': (p) => {
      const x = z.object({ scope: z.enum(HELPDESK_SCOPES), state: z.enum(['open', 'closed', 'all']).default('open') }).parse(p);
      return k.helpdesk.list(x.scope, x.state);
    },
    'helpdesk.ticket': (p) => k.helpdesk.get(Id.parse(p).id),
    'helpdesk.create': (p) =>
      k.helpdesk.create(
        z
          .object({
            subject: z.string().trim().min(3).max(200),
            body: z.string().trim().min(1).max(10_000),
            category: z.enum(TICKET_CATEGORIES).optional(),
            priority: z.enum(TICKET_PRIORITIES).optional(),
            attachDiagnostics: z.boolean().optional(),
          })
          .parse(p),
      ),
    'helpdesk.reply': (p) => {
      const x = z.object({ id: z.string().min(1), body: z.string().trim().min(1).max(10_000) }).parse(p);
      return k.helpdesk.reply(x.id, x.body);
    },
    'helpdesk.update': (p) => {
      const { id, ...change } = z.object({ id: z.string().min(1), status: z.enum(TICKET_STATUSES).optional(), priority: z.enum(TICKET_PRIORITIES).optional(), assignToMe: z.boolean().optional() }).parse(p);
      return k.helpdesk.update(id, change);
    },
    'helpdesk.assist': (p) => {
      const x = z.object({ ticketId: z.string().min(1).max(80), action: z.enum(ASSIST_ACTIONS), text: z.string().max(8000).optional() }).parse(p);
      return k.helpdesk.assist(x.ticketId, x.action, x.text ?? '');
    },
    'helpdesk.assistJobs': (p) => k.helpdesk.assistJobs(z.object({ ticketId: z.string().min(1).max(80) }).parse(p).ticketId),
    'edition.status': () => k.edition(),
    'edition.choose': (p, ctx) => k.chooseEdition(z.object({ tier: z.enum(TIERS) }).parse(p).tier, ctx.actor),
    'edition.startTrial': (_p, ctx) => k.startTrial(ctx.actor),
    'edition.tourDone': (p) => k.setTourDone(z.object({ done: z.boolean() }).parse(p).done),
    'presenter.status': () => k.presenterStatus(),
    'presenter.set': (p, ctx) => k.setPresenting(z.object({ on: z.boolean() }).parse(p).on, ctx.actor),
    'netenv.list': () => k.netenv.list(),
    'netenv.probe': (p) => k.netenv.probe(z.object({ url: z.string().min(1).max(300), apiKey: z.string().max(400).optional(), id: z.string().max(80).optional(), fingerprint: z.string().max(200).nullable().optional() }).parse(p)),
    'netenv.save': (p) =>
      k.netenv.save(
        z
          .object({
            id: z.string().max(80).optional(),
            kind: z.enum(NETENV_KINDS),
            name: z.string().min(1).max(80),
            url: z.string().min(1).max(300),
            apiKey: z.string().max(400).optional(),
            fingerprint: z.string().max(200).nullable().optional(),
            defaultSiteId: z.string().max(120).nullable().optional(),
          })
          .parse(p),
      ),
    'netenv.remove': (p) => k.netenv.remove(Id.parse(p).id),
    'netenv.overview': (p) => {
      const x = z.object({ id: z.string().min(1), siteId: z.string().max(120).optional() }).parse(p);
      return k.netenv.overview(x.id, x.siteId);
    },
    'netenv.deviceStats': (p) => {
      const x = z.object({ id: z.string().min(1), deviceId: z.string().min(1).max(120), siteId: z.string().max(120).optional() }).parse(p);
      return k.netenv.deviceStats(x.id, x.deviceId, x.siteId);
    },
    'netenv.deviceAction': (p) => {
      const x = z.object({ id: z.string().min(1), deviceId: z.string().min(1).max(120), action: z.enum(NETENV_DEVICE_ACTIONS), siteId: z.string().max(120).optional() }).parse(p);
      return k.netenv.deviceAction(x.id, x.deviceId, x.action, x.siteId);
    },
    'netenv.vouchers': (p) => {
      const x = z.object({ id: z.string().min(1), siteId: z.string().max(120).optional() }).parse(p);
      return k.netenv.vouchers(x.id, x.siteId);
    },
    'netenv.createVouchers': (p) => {
      const x = z.object({ id: z.string().min(1), name: z.string().max(60), count: z.number().int().min(1).max(50).optional(), timeLimitMinutes: z.number().int().min(10).max(525600), guestLimit: z.number().int().min(1).max(20).optional(), siteId: z.string().max(120).optional() }).parse(p);
      return k.netenv.createVouchers(x.id, x);
    },

    // ---------------------------------------------------------------------------------------- FBRX Time
    'imageBackup.status': () => k.imageBackup.status(),
    'imageBackup.configure': (p) => {
      const x = z
        .object({
          target: z.string().min(2).max(400),
          user: z.string().max(200).default(''),
          password: z.string().max(500).nullable().optional(),
          schedule: z.enum(['off', 'daily', 'weekly']),
          time: z.string().max(5),
          day: z.number().int().min(0).max(6),
        })
        .parse(p);
      return k.imageBackup.configure({ target: x.target, user: x.user, schedule: x.schedule, time: x.time, day: x.day }, x.password);
    },
    'imageBackup.run': (_p, ctx) => k.imageBackup.run(ctx.actor),
    'imageBackup.remove': () => k.imageBackup.remove(),

    // ---------------------------------------------------------------------------------------- antivirus
    'protection.status': (p) => k.protection.status(z.object({ refresh: z.boolean().optional() }).optional().parse(p)?.refresh ?? false),
    'protection.setProvider': (p) => k.protection.setProvider(z.object({ provider: z.string().min(1).max(80) }).parse(p).provider),
    'protection.scan': async (p, ctx) => {
      const x = z.object({ type: z.enum(['quick', 'full', 'custom']), path: z.string().max(4096).optional(), engine: z.enum(['active', 'shield']).optional() }).parse(p);
      await k.protection.status();
      return k.protection.scan({ type: x.type, engine: x.engine, path: x.path ? guardPath(x.path, ctx) : undefined });
    },
    'protection.cancelScan': () => k.protection.cancel(),
    'protection.job': () => k.protection.job(),
    'shield.detections': (p) => k.shield.detections(z.object({ limit: z.number().int().min(1).max(2000).optional() }).optional().parse(p)?.limit),
    'shield.act': async (p) => {
      const x = z.object({ id: z.string().min(1).max(80), action: z.enum(['quarantine', 'restore', 'delete', 'allow']) }).parse(p);
      const d = x.action === 'quarantine' ? await k.shield.quarantine(x.id) : x.action === 'restore' ? await k.shield.restore(x.id) : x.action === 'delete' ? await k.shield.remove(x.id) : k.shield.allow(x.id);
      // Decided: its alert has nothing left to say (the detection stays in FBRX Shield's history).
      if (x.action !== 'restore') k.alerts.resolve('shield_threat', x.id);
      void k.protection.status(true).catch(() => undefined);
      return d;
    },
    'shield.allowMany': (p) => {
      const x = z.object({ ids: z.array(z.string().min(1).max(80)).max(5000).optional(), folder: z.string().max(4096).optional() }).parse(p ?? {});
      const r = k.shield.allowMany(x);
      for (const id of r.ids) k.alerts.resolve('shield_threat', id);
      void k.protection.status(true).catch(() => undefined);
      k.events.emit('protection.changed', { state: k.protection.summary()?.state ?? 'unknown' });
      return { allowed: r.allowed };
    },
    'shield.recheck': () => k.protection.recheck(),
    'shield.updateSignatures': async () => {
      const r = await k.shield.updateSignatures();
      void k.protection.status(true).catch(() => undefined);
      return r;
    },
    'shield.importSignatures': async (p, ctx) => {
      const file = guardPath(Path.parse(p).path, ctx);
      const r = k.shield.importSignatures(await readFile(file, 'utf8'), basename(file));
      void k.protection.status(true).catch(() => undefined);
      return r;
    },
    'shield.check': (p, ctx) => k.shield.check(guardPath(Path.parse(p).path, ctx)),

    // ---------------------------------------------------------------------------------------- calendar
    'calendar.status': () => k.calendar.status(),
    'calendar.events': (p) => {
      const x = z.object({ from: z.string().min(1).max(40), to: z.string().min(1).max(40), accountId: z.string().max(80).optional() }).parse(p);
      const from = new Date(x.from);
      const to = new Date(x.to);
      if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || to <= from) throw new CoreError('INVALID_ARGUMENT', 'from and to must be times, with to after from');
      if (to.getTime() - from.getTime() > 400 * 86_400_000) throw new CoreError('INVALID_ARGUMENT', 'Ask for at most 400 days at a time');
      return k.calendar.events(from, to, x.accountId);
    },
    'calendar.addLink': (p) => k.calendar.addLink(z.object({ name: z.string().max(80), url: z.string().min(1).max(2000), color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional() }).parse(p)),
    'calendar.signIn': () => k.calendar.signIn(),
    'calendar.cancelSignIn': () => k.calendar.cancelSignIn(),
    'calendar.update': (p) => {
      const { id, ...patch } = z
        .object({
          id: z.string().min(1).max(80),
          name: z.string().max(80).optional(),
          color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
          enabled: z.boolean().optional(),
          calendars: z.array(z.object({ id: z.string().min(1).max(400), enabled: z.boolean() })).max(200).optional(),
        })
        .parse(p);
      return k.calendar.update(id, patch);
    },
    'calendar.remove': (p) => k.calendar.remove(Id.parse(p).id),
    'calendar.sync': async (p) => {
      const x = z.object({ id: z.string().max(80).optional() }).optional().parse(p);
      if (x?.id) await k.calendar.sync(x.id);
      else await k.calendar.syncAll();
      return k.calendar.status();
    },
    'calendar.create': (p) => k.calendar.create(CalendarEventInput.extend({ accountId: z.string().max(80).optional(), calendarId: z.string().max(400).optional() }).parse(p)),
    'calendar.edit': (p) => k.calendar.edit(CalendarEventInput.partial().extend({ id: z.string().min(1).max(200) }).parse(p)),
    'calendar.delete': (p) => {
      const x = z.object({ accountId: z.string().min(1).max(80), id: z.string().min(1).max(400) }).parse(p);
      return k.calendar.delete(x.accountId, x.id);
    },

    // ------------------------------------------------------------------------------- fun and safety
    'fun.trophies': () => k.trophies.state(),

    // ------------------------------------------------------------------------------------- migration
    'migrate.engines': () => k.migrator.engines(),
    'migrate.plan': (p) => k.migrator.plan(MigrateRequestSchema.parse(p)),
    'migrate.start': (p) => k.migrator.start(MigrateRequestSchema.parse(p)),
    'migrate.cancel': (p) => {
      k.migrator.cancel(z.object({ jobId: z.string().max(100) }).parse(p).jobId);
      return { ok: true };
    },
    'migrate.jobs': () => k.migrator.list(),
    'fun.unlock': (p) => k.trophies.unlock(z.object({ id: z.string().max(40) }).parse(p).id),
    'ai.quick': (p) =>
      k.quick(
        z
          .object({
            reqId: ReqId,
            prompt: z.string().min(1).max(20_000),
            context: z.string().max(60_000).optional(),
            history: z.array(z.object({ role: z.enum(['user', 'assistant']), content: z.string().max(20_000) })).max(20).optional(),
          })
          .parse(p),
      ),
    'ai.quickCancel': (p) => {
      k.cancelQuick(z.object({ reqId: ReqId }).parse(p).reqId);
      return { ok: true };
    },

    // ---------------------------------------------------------------------------------- event viewer
    'events.logs': () => eventLogs(),
    'events.query': (p) =>
      queryEvents(
        z
          .object({
            log: z.string().min(1).max(200),
            levels: z.array(z.enum(EVENT_LEVELS)).max(4),
            hours: z.number().int().min(1).max(720),
            source: z.string().max(200).optional(),
            eventId: z.number().int().min(0).max(65535).optional(),
            limit: z.number().int().min(1).max(2000).optional(),
          })
          .parse(p),
      ),

    // -------------------------------------------------------------------------------------- code lab
    'codelab.list': () => k.codelab.list(),
    'codelab.read': (p) => k.codelab.read(CodeName.parse(p).name),
    'codelab.save': (p) => {
      const q = z.object({ name: z.string().min(1).max(100), content: z.string().max(600_000) }).parse(p);
      return k.codelab.save(q.name, q.content);
    },
    'codelab.delete': (p) => {
      k.codelab.remove(CodeName.parse(p).name);
      return { ok: true };
    },
    'codelab.folder': () => ({ path: k.codelab.folder() }),
    'codelab.editors': () => k.codelab.editors(),
    'codelab.open': (p) => {
      const q = z.object({ name: z.string().min(1).max(100), app: z.enum(['vscode', 'ise', 'notepad', 'folder']) }).parse(p);
      k.codelab.open(q.name, q.app);
      return { ok: true };
    },
    'codelab.sandbox': async (p) => {
      await k.codelab.sandbox(CodeName.parse(p).name, k.paths.tmp);
      k.audit.append({ category: 'security', action: 'codelab.sandbox', actor: 'user', outcome: 'success', details: { name: CodeName.parse(p).name } });
      return { ok: true };
    },

    // ------------------------------------------------------------------------------------------ voice
    'voice.models': () => k.voice.list(),
    'voice.install': (p) => {
      k.voice.install(z.object({ model: z.enum(VOICE_DOWNLOAD_IDS) }).parse(p).model);
      return { ok: true };
    },
    'voice.remove': (p) => {
      k.voice.remove(z.object({ model: z.enum(VOICE_DOWNLOAD_IDS) }).parse(p).model);
      return { ok: true };
    },
    'voice.cancel': () => {
      k.voice.cancel();
      return { ok: true };
    },

    'ai.hardStop': (_p, ctx) => k.hardStop(ctx.actor),
    'ai.resume': async (_p, ctx) => {
      await k.resumeAi(ctx.actor);
      return { ok: true };
    },

    'cli.exec': (p) => {
      refuseTerminal(k.terminalOff());
      const q = z.object({ session: z.string().min(1).max(64), line: z.string().max(4000) }).parse(p);
      return k.cli.exec(q.session, q.line);
    },
    'cli.complete': (p) => {
      const q = z.object({ session: z.string().min(1).max(64), line: z.string().max(4000) }).parse(p);
      return { completions: k.cli.complete(q.session, q.line) };
    },

    // -------------------------------------------------------------------------------- device console
    'console.connect': (p) =>
      refuseTerminal(k.consolesOff()) ??
      k.consoles.connect(
        z
          .object({
            host: z.string().min(1).max(253),
            port: z.number().int().min(1).max(65535).optional(),
            protocol: z.enum(['ssh', 'telnet']),
            username: z.string().max(64).optional(),
            password: z.string().max(1024).optional(),
            useSaved: z.boolean().optional(),
            remember: z.boolean().optional(),
            legacy: z.boolean().optional(),
            trustFingerprint: z.string().max(200).optional(),
            cols: z.number().int().min(20).max(500).optional(),
            rows: z.number().int().min(5).max(200).optional(),
            profileId: z.string().max(40).optional(),
            vendor: z.string().max(200).optional(),
            label: z.string().max(200).optional(),
            save: z.boolean().optional(),
          })
          .parse(p),
      ),
    'console.write': (p) => {
      refuseTerminal(k.terminalOff());
      const q = z.object({ id: z.string(), data: z.string().max(100_000) }).parse(p);
      k.consoles.write(q.id, q.data);
      return { ok: true };
    },
    'console.resize': (p) => {
      const q = z.object({ id: z.string(), cols: z.number().int(), rows: z.number().int() }).parse(p);
      k.consoles.resize(q.id, q.cols, q.rows);
      return { ok: true };
    },
    'console.close': (p) => {
      k.consoles.close(Id.parse(p).id);
      return { ok: true };
    },
    'console.list': () => k.consoles.list(),
    'console.transcript': (p) => ({ text: k.consoles.transcript(Id.parse(p).id) }),
    'console.logins': () => k.consoles.logins(),
    'console.bookmarks': () => k.consoles.bookmarks(),
    'console.saveBookmark': (p) =>
      k.consoles.saveBookmark(
        z
          .object({
            id: z.string().max(64).optional(),
            label: z.string().max(200).optional(),
            host: z.string().min(1).max(253),
            port: z.number().int().min(1).max(65535).optional(),
            protocol: z.enum(['ssh', 'telnet', 'rdp', 'vnc']),
            username: z.string().max(64).nullable().optional(),
            profileId: z.string().max(40).nullable().optional(),
            notes: z.string().max(2000).optional(),
          })
          .parse(p),
      ),
    'remote.viewers': () => remoteViewers(),
    'remote.open': async (p) => {
      const q = z
        .object({ protocol: z.enum(['rdp', 'vnc']), host: z.string().min(1).max(253), port: z.number().int().min(1).max(65535).optional(), username: z.string().max(64).optional(), label: z.string().max(200).optional() })
        .parse(p);
      const r = await openRemote(q, join(k.paths.root, 'tmp', 'remote'));
      const bookmark = k.consoles.saveBookmark({ host: q.host, port: q.port, protocol: q.protocol, username: q.username ?? null, label: q.label, connected: true });
      k.audit.append({ category: 'network', action: 'remote.open', actor: 'user', target: `${q.protocol}://${q.host}${q.port ? `:${q.port}` : ''}`, outcome: 'success', details: { viewer: r.viewer } });
      return { viewer: r.viewer, bookmark };
    },
    'view.open': async (p) => {
      if (!k.view) throw new CoreError('FORBIDDEN', 'Remote desktops drawn in the app are FBRX View’s');
      const q = z
        .object({
          protocol: z.enum(['rdp', 'vnc']),
          host: z.string().trim().min(1).max(253).regex(/^[A-Za-z0-9.:_-]+$/, 'Enter an IP address or host name'),
          port: z.number().int().min(1).max(65535).optional(),
          username: z.string().trim().max(128).optional(),
          password: z.string().max(512).optional(),
          label: z.string().max(200).optional(),
        })
        .parse(p);
      const port = q.port ?? (q.protocol === 'rdp' ? 3389 : 5900);
      const username = q.username ?? '';
      const saved = q.password ? null : k.consoles.remotePassword(q.protocol, q.host, port, username);
      const bookmark = k.consoles.saveBookmark({ host: q.host, port, protocol: q.protocol, username: username || null, label: q.label, connected: true });
      const t = await k.viewProxy().ticket(q.protocol, q.host, port);
      const dom = /^([^\\]+)\\(.+)$/.exec(username);
      k.audit.append({ category: 'network', action: 'view.open', actor: 'user', target: `${q.protocol}://${q.host}:${port}`, outcome: 'success', details: { username: username || null, savedLogin: !!saved } });
      return { protocol: q.protocol, url: t.url, token: t.token, destination: t.destination, username: dom ? dom[2]! : username, domain: dom ? dom[1]! : null, password: q.password ?? saved ?? '', saved: !!saved, bookmark };
    },
    'view.pending': () => k.takeViewRequest(),
    'view.snippets': () => k.meta.get<ViewSnippet[]>('view.snippets') ?? [],
    'view.saveSnippet': (p) => {
      const q = z.object({ id: z.string().max(40).optional(), name: z.string().trim().min(1).max(80), text: z.string().min(1).max(4000) }).parse(p);
      const all = k.meta.get<ViewSnippet[]>('view.snippets') ?? [];
      const id = q.id && all.some((s) => s.id === q.id) ? q.id : newId('qc');
      const next = [...all.filter((s) => s.id !== id), { id, name: q.name, text: q.text }].slice(-200);
      k.meta.set('view.snippets', next);
      return next;
    },
    'view.removeSnippet': (p) => {
      const { id } = z.object({ id: z.string().max(40) }).parse(p);
      const next = (k.meta.get<ViewSnippet[]>('view.snippets') ?? []).filter((s) => s.id !== id);
      k.meta.set('view.snippets', next);
      return next;
    },
    'view.import': (p) => {
      if (!k.view) throw new CoreError('FORBIDDEN', 'Importing connections is FBRX View’s');
      const q = z.object({ fileName: z.string().max(260), data: z.string().max(6 * 1024 * 1024) }).parse(p);
      let parsed;
      try {
        parsed = parseConnectionFile(Buffer.from(q.data, 'base64'), q.fileName);
      } catch (err) {
        throw new CoreError('INVALID_ARGUMENT', errorMessage(err));
      }
      let skipped = parsed.skipped;
      const bookmarks: ConsoleBookmark[] = [];
      for (const c of parsed.connections) {
        try {
          bookmarks.push(k.consoles.saveBookmark({ label: c.label, host: c.host, port: c.port ?? undefined, protocol: c.protocol, username: c.username, notes: c.notes }));
        } catch {
          skipped++;
        }
      }
      k.audit.append({ category: 'network', action: 'view.import', actor: 'user', outcome: 'success', details: { file: q.fileName.slice(0, 120), added: bookmarks.length, skipped } });
      return { added: bookmarks.length, skipped, bookmarks };
    },
    'view.saveLogin': (p) => {
      if (!k.view) throw new CoreError('FORBIDDEN', 'Remote desktops drawn in the app are FBRX View’s');
      const q = z.object({ protocol: z.enum(['rdp', 'vnc']), host: z.string().trim().min(1).max(253), port: z.number().int().min(1).max(65535), username: z.string().trim().max(128).optional(), password: z.string().min(1).max(512) }).parse(p);
      k.consoles.rememberRemoteLogin(q.protocol, q.host, q.port, q.username ?? '', q.password);
      return { ok: true };
    },
    'view.filesSent': (p) => {
      const q = z.object({ host: z.string().trim().min(1).max(253), port: z.number().int().min(1).max(65535), files: z.array(z.object({ name: z.string().max(260), bytes: z.number().int().min(0) })).min(1).max(1000) }).parse(p);
      if (!k.settings.get().view.files) throw new CoreError('FORBIDDEN', 'Your organization turned files off for FBRX View');
      k.audit.append({ category: 'network', action: 'view.files.sent', actor: 'user', target: `rdp://${q.host}:${q.port}`, outcome: 'success', details: { files: q.files.length, bytes: q.files.reduce((n, f) => n + f.bytes, 0), names: q.files.slice(0, 20).map((f) => f.name.slice(0, 120)) } });
      return { ok: true };
    },
    // FBRX View's Files for an SSH console: View's alone, and the person's (EXT_USER_ONLY).
    'console.files.list': (p) => {
      if (!k.view) throw new CoreError('FORBIDDEN', 'Files over SSH are FBRX View’s');
      const q = z.object({ id: z.string().max(64), path: z.string().max(4096).optional() }).parse(p);
      return k.consoleFiles.list(q.id, q.path);
    },
    'console.files.download': (p) => {
      if (!k.view) throw new CoreError('FORBIDDEN', 'Files over SSH are FBRX View’s');
      const q = z.object({ id: z.string().max(64), path: z.string().min(1).max(4096) }).parse(p);
      return k.consoleFiles.download(q.id, q.path);
    },
    'console.files.upload': (p) => {
      if (!k.view) throw new CoreError('FORBIDDEN', 'Files over SSH are FBRX View’s');
      const q = z.object({ id: z.string().max(64), localPath: z.string().min(1).max(4096), dir: z.string().min(1).max(4096) }).parse(p);
      return k.consoleFiles.upload(q.id, q.localPath, q.dir);
    },
    'console.files.mkdir': (p) => {
      if (!k.view) throw new CoreError('FORBIDDEN', 'Files over SSH are FBRX View’s');
      const q = z.object({ id: z.string().max(64), path: z.string().min(1).max(4096) }).parse(p);
      return k.consoleFiles.mkdir(q.id, q.path);
    },
    'console.files.remove': (p) => {
      if (!k.view) throw new CoreError('FORBIDDEN', 'Files over SSH are FBRX View’s');
      const q = z.object({ id: z.string().max(64), path: z.string().min(1).max(4096) }).parse(p);
      return k.consoleFiles.remove(q.id, q.path);
    },
    'console.removeBookmark': (p) => {
      const q = z.object({ id: z.string().min(1).max(64), forgetPassword: z.boolean().optional() }).parse(p);
      k.consoles.removeBookmark(q.id, q.forgetPassword);
      return { ok: true };
    },
    'console.forgetLogin': (p) => {
      const q = z.object({ host: z.string().max(253), port: z.number().int(), username: z.string().max(64) }).parse(p);
      k.consoles.forgetLogin(q.host, q.port, q.username);
      return { ok: true };
    },
    'console.forgetHostKey': (p) => {
      const q = z.object({ host: z.string().max(253), port: z.number().int() }).parse(p);
      k.consoles.forgetHostKey(q.host, q.port);
      return { ok: true };
    },

    // ------------------------------------------------------------------------------------------ mesh
    'mesh.status': () => ({ ...k.mesh.status(), organization: k.orgMesh.state() }),
    'mesh.setEnabled': async (p) => {
      k.settings.update({ mesh: { enabled: z.object({ enabled: z.boolean() }).parse(p).enabled } });
      await k.services.reconcile();
      return k.mesh.status();
    },
    'mesh.startPairing': () => k.mesh.startPairing(),
    'mesh.cancelPairing': () => k.mesh.cancelPairing(),
    'mesh.pair': (p) => {
      const q = z.object({ code: z.string().min(10).max(60), host: z.string().min(1).max(260) }).parse(p);
      return k.mesh.pairWith(q.code, q.host);
    },
    'mesh.removeDevice': (p) => k.mesh.removeDevice(Id.parse(p).id),
    'mesh.setPermissions': (p) => {
      const q = z.object({ id: z.string(), permissions: z.record(z.string(), z.boolean()) }).parse(p);
      return k.mesh.setPermissions(q.id, q.permissions);
    },
    'mesh.rename': (p) => {
      k.settings.update({ general: { deviceName: z.object({ name: z.string().min(1).max(80) }).parse(p).name } });
      return k.mesh.status();
    },
    'mesh.peerInfo': (p) => k.mesh.peerInfo(Id.parse(p).id),
    'mesh.ask': (p) => {
      const q = z.object({ id: z.string(), prompt: z.string().min(1).max(8000), reqId: ReqId }).parse(p);
      return k.mesh.ask(q.id, q.prompt, q.reqId);
    },
    'mesh.message': (p) => {
      const q = z.object({ text: z.string().min(1).max(4000), to: z.string().max(80).optional() }).parse(p);
      return k.mesh.message(q.text, q.to);
    },
    'mesh.messages': (p) => k.mesh.messages(z.object({ conversation: z.string().max(80).optional() }).optional().parse(p)?.conversation),
    'sync.peers': () => k.sync.peers(),
    'sync.now': (p, ctx) => k.sync.syncWith(Id.parse(p).id, ctx.actor),

    // ---------------------------------------------------------------------------------------- messages
    'messages.overview': () => k.messages.overview(),
    'messages.unread': () => ({ unread: k.messages.unread() }),
    'messages.directory': () => k.messages.directory(),
    'messages.thread': (p) => {
      const q = z.object({ id: z.string().min(1).max(100), before: z.string().max(40).optional(), limit: z.number().int().min(1).max(200).optional() }).parse(p);
      return k.messages.thread(q.id, q);
    },
    'messages.send': (p) => {
      const q = z.object({ id: z.string().min(1).max(100), text: z.string().min(1).max(MESSAGE_MAX_CHARS) }).parse(p);
      return k.messages.send(q.id, q.text);
    },
    'messages.resend': (p) => k.messages.resend(z.object({ messageId: z.string().min(1).max(80) }).parse(p).messageId),
    'messages.read': async (p) => {
      await k.messages.read(Id.parse(p).id);
      return { ok: true };
    },
    'messages.focus': async (p) => {
      await k.messages.focus(z.object({ id: z.string().min(1).max(100).nullable() }).parse(p).id);
      return { ok: true };
    },
    'mesh.action': async (p) => {
      const q = z.object({ id: z.string(), action: z.enum(MESH_ACTIONS), text: z.string().max(500).optional() }).parse(p);
      await k.mesh.action(q.id, q.action, q.text);
      return { ok: true };
    },
    'mesh.assist.helpers': () => k.assist.helpers(),
    'mesh.assist.sessions': () => k.assist.list(),
    'mesh.assist.send': (p) => {
      const q = z
        .object({
          peerIds: z.union([z.literal('any'), z.array(z.string().max(128)).min(1).max(32)]),
          goal: z.string().trim().min(1).max(16_000),
          priority: z.enum(ASSIST_PRIORITIES).optional(),
          tools: z.enum(ASSIST_TOOLS).optional(),
        })
        .parse(p);
      return k.assist.send(q);
    },
    'mesh.assist.followUp': (p) => {
      const q = z.object({ sessionId: z.string().max(64), text: z.string().trim().min(1).max(16_000) }).parse(p);
      return k.assist.followUp(q.sessionId, q.text);
    },
    'mesh.assist.cancel': (p, ctx) => k.assist.cancel(z.object({ sessionId: z.string().max(64) }).parse(p).sessionId, ctx.actor),
    'mesh.assist.queue': () => k.assist.queue(),
    'mesh.assist.manage': (p, ctx) => {
      const q = z.object({ sessionId: z.string().max(64), action: z.enum(['cancel', 'front', 'priority']), priority: z.enum(ASSIST_PRIORITIES).optional() }).parse(p);
      return k.assist.manage(q.sessionId, q.action, ctx.actor, q.priority);
    },
    'mesh.assist.pause': (p, ctx) => k.assist.setPaused(z.object({ paused: z.boolean() }).parse(p).paused, ctx.actor),
    'mesh.assist.log': (p) =>
      k.assistLog.list(
        z
          .object({
            direction: z.enum(['in', 'out']).optional(),
            status: z.enum(['waiting-approval', 'queued', 'running', 'done', 'denied', 'error', 'cancelled']).optional(),
            peerId: z.string().max(128).optional(),
            person: z.string().max(400).optional(),
            text: z.string().max(200).optional(),
            since: z.string().max(40).optional(),
            before: z.string().max(40).optional(),
            limit: z.number().int().min(1).max(500).optional(),
          })
          .parse(p ?? {}),
      ),
    'mesh.assist.tally': (p) => {
      const q = z.object({ by: z.enum(['device', 'person']), direction: z.enum(['in', 'out']).optional(), since: z.string().max(40).optional() }).parse(p);
      return k.assistLog.tally(q.by, q);
    },
    'server.resources': () => k.serverResources.info(),
    'server.verify': (p) => k.serverResources.verify(z.object({ name: z.string().max(200) }).parse(p).name),
    'server.copy': (p) => k.serverResources.copy(z.object({ name: z.string().max(200) }).parse(p).name),
    'server.readDoc': (p) => k.serverResources.readDoc(z.object({ name: z.string().max(200) }).parse(p).name),
    'server.saved': () => ({ servers: k.servers.list(), suggestions: k.servers.suggestions() }),
    'server.save': (p) =>
      k.servers.save(
        z
          .object({ id: z.string().max(64).optional(), name: z.string().max(200).optional(), address: z.string().min(1).max(300), port: z.number().int().min(1).max(65535).optional(), notes: z.string().max(2000).optional() })
          .parse(p),
      ),
    'server.remove': (p) => (k.servers.remove(z.object({ id: z.string().max(64) }).parse(p).id), { ok: true as const }),
    'server.check': (p) => k.servers.check(z.object({ id: z.string().max(64) }).parse(p).id),
    'server.trust': (p) => {
      const q = z.object({ id: z.string().max(64), fingerprint: z.string().min(32).max(200) }).parse(p);
      return k.servers.trust(q.id, q.fingerprint);
    },
    'server.opened': (p) => (k.servers.opened(z.object({ id: z.string().max(64) }).parse(p).id), { ok: true as const }),
    'server.fabrixConnect': (p) => {
      const q = z.object({ id: z.string().max(64), username: z.string().min(1).max(64), password: z.string().min(1).max(200) }).parse(p);
      return k.servers.connectFabrix(q.id, q.username, q.password);
    },
    'server.fabrixDisconnect': (p) => k.servers.disconnectFabrix(z.object({ id: z.string().max(64) }).parse(p).id),
    'screen.connect': (p) => {
      const q = z.object({ peerId: z.string().max(80), mode: z.enum(['view', 'control']) }).parse(p);
      return k.mesh.call(q.peerId, 'screen.start', { mode: q.mode }, 20_000);
    },
    'screen.session': (p) => {
      const q = z.object({ peerId: z.string().max(80), id: z.string().max(80) }).parse(p);
      return k.mesh.call(q.peerId, 'screen.session', { id: q.id });
    },
    'screen.frame': (p) => {
      const q = z.object({ peerId: z.string().max(80), id: z.string().max(80), after: z.number().int().optional(), display: z.number().int().min(0).max(16).optional(), maxWidth: z.number().int().min(320).max(2560).optional() }).parse(p);
      const { peerId, ...rest } = q;
      return k.mesh.call(peerId, 'screen.frame', rest, 20_000);
    },
    'screen.input': (p) => {
      const q = z.object({ peerId: z.string().max(80), id: z.string().max(80), events: z.array(z.any()).max(200) }).parse(p);
      const problem = remoteInputProblem(q.events);
      if (problem) throw new CoreError('INVALID_ARGUMENT', problem);
      return k.mesh.call(q.peerId, 'screen.input', { id: q.id, events: q.events });
    },
    'screen.end': (p) => {
      const q = z.object({ peerId: z.string().max(80), id: z.string().max(80) }).parse(p);
      return k.mesh.call(q.peerId, 'screen.end', { id: q.id });
    },
    'screen.here': () => k.screen.current(),
    'screen.stopHere': () => {
      const s = k.screen.current();
      if (s) k.screen.end(s.id, 'person');
      return { ok: true as const };
    },
    'directory.status': () => k.directory.status(),
    'directory.join': (p) => {
      const q = z.object({ serverId: z.string().max(64), code: z.string().min(4).max(40) }).parse(p);
      return k.directory.join(q.serverId, q.code);
    },
    'directory.sync': () => k.directory.sync(),
    'directory.apply': () => k.directory.apply(),
    'directory.leave': () => k.directory.leave(),
    'server.networkReport': async (p) => (await k.servers.networkReport(z.object({ id: z.string().max(64).optional() }).parse(p ?? {}).id)).report,
    'mesh.network.status': () => k.meshNetwork.status(),
    'mesh.network.test': (p) => k.meshNetwork.test(z.object({ peerId: z.string().max(80).optional() }).parse(p ?? {}).peerId),
    'mesh.network.computers': () => k.mesh.networkComputers(),
    'mesh.network.notify': (p) => {
      const q = z
        .object({
          address: z.string().refine(isIP, 'Not an address'),
          finding: z.object({
            kind: z.string().max(40),
            severity: z.enum(['info', 'warning', 'serious', 'critical']),
            title: z.string().max(200),
            detail: z.string().max(2000),
            subject: z.string().max(200).nullable(),
            evidence: z.array(z.string().max(300)).max(10),
            at: z.string().max(40),
          }),
        })
        .parse(p);
      return k.mesh.notifyNetwork(q.address, q.finding);
    },
    'mesh.network.applyQos': (p) => k.meshNetwork.applyQos(z.object({ remove: z.boolean().optional() }).parse(p ?? {}).remove ?? false),

    // -------------------------------------------------------------------------------- AI coordination
    'aicoord.detect': () => k.aicoord.detect(),
    'aicoord.bridge': () => k.aicoord.bridge(),
    'aicoord.install': (p) => k.aicoord.install(z.object({ appId: z.string() }).parse(p).appId),
    'aicoord.remove': (p) => k.aicoord.remove(z.object({ appId: z.string() }).parse(p).appId),
    'aicoord.launch': (p) => k.aicoord.launch(z.object({ appId: z.string() }).parse(p).appId),
    'aicoord.consult': async (p) => {
      const q = z.object({ providerId: z.string(), prompt: z.string().min(1).max(50_000), model: z.string().optional() }).parse(p);
      if (q.providerId === 'claude-code') {
        if (k.aiHalt()) throw new CoreError('UNAVAILABLE', 'The AI is on emergency stop on this computer');
        const r = await k.aicoord.askClaudeCode(q.prompt);
        k.audit.append({ category: 'agent', action: 'consult', actor: 'user', outcome: 'success', details: { provider: 'claude-code' } });
        return r;
      }
      return k.consult(q.providerId, q.prompt, q.model);
    },
    'aicoord.claudeCode': async () => ({ available: await k.aicoord.hasClaudeCode() }),
    'aicoord.setup': (p) => k.agentSetup(z.object({ profile: z.string().max(64).optional() }).optional().parse(p)?.profile),
    'aicoord.adopt': (p, ctx) =>
      k.adoptAgent(
        z.object({ profile: z.string().max(64).optional(), personality: z.boolean(), memories: z.boolean(), aboutYou: z.boolean(), skills: z.array(z.string().max(200)).max(200), servers: z.array(z.string().max(200)).max(50) }).parse(p),
        ctx.actor,
      ),
    'aicoord.test': (p) => k.aicoord.test(z.object({ appId: z.string().max(60) }).parse(p).appId),
  };
}
