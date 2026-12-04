import { Suspense, lazy, useEffect, useState } from 'react';
import { Button, Callout, ErrorBoundary, Icons, Shell, Spinner, type NavItem } from '@fbrx/ui';
import { api, session, setUnauthorizedHandler } from './api';
import { AppStateProvider, useApp, usePoll, useRoute, type Me } from './state';
import { LoginPage, SetupPage } from './pages/login';
import { OverviewPage } from './pages/overview';
import { VmsPage } from './pages/vms';
import { VmDetailPage } from './pages/vm-detail';
import { StoragePage } from './pages/storage';
import { NetworksPage } from './pages/networks';
import { HardwarePage } from './pages/hardware';
import { AlertsPage } from './pages/alerts';
import { AvailabilityHub } from './pages/availability';
import { ServerPage } from './pages/server';
import { AccessPage } from './pages/access';
import { MeshAiPage } from './pages/mesh-ai';
import { FabrixPage } from './pages/fabrix';
import { GateBanner, GateProvider, useGate } from './gate-state';
import { GateDashboardPage } from './pages/gate-dashboard';
import { GateNetworksPage } from './pages/gate-networks';
import { GateFirewallPage } from './pages/gate-firewall';
import { GateServicesPage } from './pages/gate-services';
import { GateTrafficPage } from './pages/gate-traffic';
import { GateChangesPage } from './pages/gate-changes';
import { DomePage } from './pages/dome';
import { TimePage } from './pages/time';
import { FilesPage } from './pages/files';
import { DirectoryPage } from './pages/directory';
import { RolesPage } from './pages/roles';
import { CommandPage } from './pages/command';
import { HA_STATE_NAMES, type HaStatus } from '@fbrx/shared';

// The terminal brings xterm.js along: loaded when opened.
const TerminalPage = lazy(() => import('./pages/terminal').then((m) => ({ default: m.TerminalPage })));

export function App() {
  const [phase, setPhase] = useState<'loading' | 'setup' | 'login' | 'ready'>('loading');
  const [me, setMe] = useState<Me | null>(null);

  const boot = async () => {
    setUnauthorizedHandler(() => {
      session.token = null;
      setMe(null);
      setPhase('login');
    });
    try {
      const st = await api<{ needed: boolean }>('GET', '/v1/setup');
      if (st.needed) return setPhase('setup');
      if (!session.token) return setPhase('login');
      setMe(await api<Me>('GET', '/v1/auth/me'));
      setPhase('ready');
    } catch {
      setPhase('login');
    }
  };

  useEffect(() => {
    void boot();
  }, []);

  if (phase === 'loading')
    return (
      <div style={{ display: 'grid', placeItems: 'center', height: '100%' }}>
        <Spinner />
      </div>
    );
  if (phase === 'setup') return <SetupPage onDone={() => void boot()} />;
  if (phase === 'login' || !me) return <LoginPage onLogin={() => void boot()} />;
  return (
    <AppStateProvider me={me} onLogout={() => setPhase('login')}>
      <GateProvider>
        <Console />
      </GateProvider>
    </AppStateProvider>
  );
}

function ThemeToggle() {
  const [theme, setTheme] = useState(() => document.documentElement.dataset.theme ?? 'system');
  const next = theme === 'system' ? 'dark' : theme === 'dark' ? 'light' : 'system';
  return (
    <Button
      variant="ghost"
      icon={theme === 'dark' ? 'moon' : 'sun'}
      title={`Theme: ${theme} (click for ${next})`}
      aria-label={`Theme: ${theme}`}
      onClick={() => {
        if (next === 'system') delete document.documentElement.dataset.theme;
        else document.documentElement.dataset.theme = next;
        try {
          localStorage.setItem('fbrx.theme', next);
        } catch {
          /* ignore */
        }
        setTheme(next);
      }}
    />
  );
}

function Console() {
  const app = useApp();
  const gate = useGate();
  const [route, go] = useRoute();
  const virtual = app.has('virtual');
  const changes = gate.info?.state.changes.length ?? 0;
  const nav: NavItem[] = [
    ...(virtual
      ? ([
          { id: 'overview', label: 'Overview', icon: 'dashboard', section: 'Virtual' },
          { id: 'vms', label: 'Virtual machines', icon: 'layers', section: 'Virtual' },
          { id: 'storage', label: 'Storage & ISOs', icon: 'drive', section: 'Virtual' },
          { id: 'networks', label: 'VM networks', icon: 'network', section: 'Virtual' },
        ] satisfies NavItem[])
      : []),
    ...(app.has('gate')
      ? ([
          { id: 'gate', label: 'Gate', icon: 'castle', section: 'Gate' },
          { id: 'gate-networks', label: 'Networks & VLANs', icon: 'network', section: 'Gate' },
          { id: 'gate-firewall', label: 'Firewall', icon: 'shield', section: 'Gate' },
          { id: 'gate-dns', label: 'DNS & VPN', icon: 'globe', section: 'Gate' },
          { id: 'gate-traffic', label: 'Traffic & Prefer Mesh', icon: 'gauge', section: 'Gate' },
          { id: 'gate-changes', label: 'Changes', icon: 'diff', section: 'Gate', ...(changes ? { count: changes } : {}) },
        ] satisfies NavItem[])
      : []),
    ...(app.has('minidome') ? ([{ id: 'dome', label: 'MiniDome', icon: 'eye', section: 'Gate' }] satisfies NavItem[]) : []),
    ...(app.has('time') ? ([{ id: 'time', label: 'FBRX Time', icon: 'history', section: 'Server' }] satisfies NavItem[]) : []),
    ...(app.has('files') ? ([{ id: 'files', label: 'File server', icon: 'folder', section: 'Server' }] satisfies NavItem[]) : []),
    // Everyone's one account: always here.
    { id: 'directory', label: 'Directory', icon: 'users', section: 'Server' },
    { id: 'alerts', label: 'Alerts', icon: 'bell', section: 'Server' },
    { id: 'availability', label: 'Availability', icon: 'activity', section: 'Server' },
    { id: 'hardware', label: 'Hardware map', icon: 'cpu', section: 'Server' },
    { id: 'server', label: 'Server & BIOS', icon: 'server', section: 'Server' },
    ...(app.has('ai') ? ([{ id: 'fabrix', label: 'Fabrix', icon: 'agent', section: 'Server' }] satisfies NavItem[]) : []),
    { id: 'ai', label: 'AI', icon: 'sparkles', section: 'Server' },
    { id: 'mesh', label: 'Mesh', icon: 'network', section: 'Server' },
    { id: 'command', label: 'FBRX Command', icon: 'globe', section: 'Server' },
    { id: 'roles', label: 'Roles', icon: 'layers', section: 'Server' },
    ...(app.can('admin') ? [{ id: 'terminal', label: 'Terminal', icon: 'terminal', section: 'Server' } as NavItem] : []),
    ...(app.can('admin') ? [{ id: 'access', label: 'Audit & apps', icon: 'history', section: 'Access' } as NavItem] : []),
  ];
  // Without virtual machines, the console opens on the gate (or the hardware map).
  const home = virtual ? 'overview' : app.has('gate') ? 'gate' : 'hardware';
  const current = route.page === 'overview' && !virtual ? home : route.page;
  const active = current === 'vm' ? 'vms' : current;
  const page = (() => {
    switch (current) {
      case 'gate':
        return <GateDashboardPage />;
      case 'gate-networks':
        return <GateNetworksPage />;
      case 'gate-firewall':
        return <GateFirewallPage />;
      case 'gate-dns':
        return <GateServicesPage tab={route.id} />;
      case 'gate-traffic':
        return <GateTrafficPage />;
      case 'gate-changes':
        return <GateChangesPage />;
      case 'dome':
        return <DomePage tab={route.id} />;
      case 'vms':
        return <VmsPage />;
      case 'vm':
        return <VmDetailPage id={route.id!} tab={route.tab} />;
      case 'storage':
        return <StoragePage />;
      case 'networks':
        return <NetworksPage />;
      case 'hardware':
        return <HardwarePage />;
      case 'alerts':
        return <AlertsPage />;
      case 'availability':
        return <AvailabilityHub tab={route.id} />;
      case 'server':
        return <ServerPage tab={route.id} />;
      case 'fabrix':
        return <FabrixPage id={route.id} />;
      case 'mesh':
        return <MeshAiPage kind="mesh" tab={route.id} />;
      case 'ai':
        return <MeshAiPage kind="ai" tab={route.id} />;
      case 'time':
        return <TimePage tab={route.id} />;
      case 'files':
        return <FilesPage />;
      case 'directory':
        return <DirectoryPage />;
      case 'roles':
        return <RolesPage />;
      case 'command':
        return <CommandPage />;
      case 'ha':
        return <AvailabilityHub tab="pair" />;
      case 'terminal':
        return (
          <Suspense fallback={<Spinner />}>
            <TerminalPage />
          </Suspense>
        );
      case 'access':
        return <AccessPage />;
      default:
        return virtual ? <OverviewPage /> : <HardwarePage />;
    }
  })();
  return (
    <Shell
      brandName={virtual ? 'FBRX Virtual' : app.has('gate') ? 'FBRX Gate' : 'FBRX Server'}
      brandSub="FBRX Server · powered by FBRX OS"
      nav={nav}
      active={active}
      onNavigate={(id) => go(id)}
      footer={
        <span>
          FBRX Virtual {app.me.version} · {app.me.driver === 'none' ? (app.me.roles ?? []).join(', ') : app.me.driver === 'simulated' ? 'simulated' : 'KVM / libvirt'}
        </span>
      }
      topbar={
        <>
          {app.me.driver === 'simulated' && <span className="fx-badge" title="No hypervisor on this computer: the virtual machines are pretend">Simulated</span>}
          <span className="fx-spacer" />
          <ThemeToggle />
          <Button variant="ghost" onClick={() => go('access')} disabled={!app.can('admin')} title="Your account">
            <Icons.users size={16} />
            {app.me.user.name}
            <span className="fx-badge">{app.me.user.role}</span>
          </Button>
          <Button variant="ghost" icon="logout" onClick={() => void app.logout()} aria-label="Sign out" title="Sign out" />
        </>
      }
    >
      <ErrorBoundary resetKey={`${route.page}/${route.id ?? ''}/${route.tab ?? ''}`}>
        {current !== 'ha' && <HaBanner onOpen={() => go('ha')} />}
        {app.has('gate') && <GateBanner />}
        {page}
      </ErrorBoundary>
    </Shell>
  );
}

/** On the standby (or a stopped server) of a pair: changes are made on the active one. */
function HaBanner({ onOpen }: { onOpen: () => void }) {
  const st = usePoll<HaStatus>('/v1/ha', 5000);
  const s = st.data;
  if (!s?.partner || s.me.state === 'active') return null;
  const p = s.partner;
  const serving = p.heard && p.state === 'active';
  return (
    <Callout
      tone={s.me.state === 'stopped' ? 'critical' : 'info'}
      title={serving ? `This is the standby: ${p.name} serves` : `${HA_STATE_NAMES[s.me.state]}: ${s.me.name} is not serving`}
      actions={
        <>
          {serving && (
            <Button size="sm" icon="external" onClick={() => window.open(p.url, '_blank', 'noopener')}>
              Open {p.name}
            </Button>
          )}
          <Button size="sm" variant="ghost" onClick={onOpen}>
            High availability
          </Button>
        </>
      }
    >
      {serving ? `Make changes on ${p.name}: this server keeps its copy and takes over if it stops answering.` : 'Changes wait until this server or its partner serves again.'}
    </Callout>
  );
}
