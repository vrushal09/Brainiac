import { ABOUT, ROLE_LABEL } from '@yg/domain';
import {
  BellRing,
  Download,
  ExternalLink,
  KeyRound,
  LayoutGrid,
  LogOut,
  Monitor,
  MonitorSmartphone,
  Moon,
  RefreshCw,
  ShieldCheck,
  Sun,
} from 'lucide-react';
import { Switch } from 'radix-ui';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { toast } from 'sonner';
import { MobileAvatar, WorkspaceTile } from '@/components/MobilePrimitives';
import { InvitationCard } from '@/components/WorkspaceSwitcherSheet';
import { useMobileInvitations, useMobileWorkspace } from '@/data/firestore-sync';
import { signOutMobile } from '@/lib/firebase';
import {
  ensureNotificationPermissions,
  haptic,
  isNative,
  pushPhoneNotification,
} from '@/lib/native';
import { useMobileUpdater } from '@/lib/updater';
import { cn } from '@/lib/utils';
import { useMobileSession, type ThemeMode } from '@/stores/session';

export function AccountScreen() {
  const ws = useMobileWorkspace();
  const navigate = useNavigate();
  const user = useMobileSession((s) => s.user)!;
  const theme = useMobileSession((s) => s.theme);
  const setTheme = useMobileSession((s) => s.setTheme);
  const liveSyncEnabled = useMobileSession((s) => s.liveSyncEnabled);
  const setLiveSyncEnabled = useMobileSession((s) => s.setLiveSyncEnabled);
  const setWorkspaceSheetOpen = useMobileSession((s) => s.setWorkspaceSheetOpen);

  const invitations = useMobileInvitations(user.email);
  const [permStatus, setPermStatus] = useState<'granted' | 'denied' | 'prompt'>('prompt');
  const installed = useMobileUpdater((s) => s.installed);
  const updateStatus = useMobileUpdater((s) => s.status);
  const githubToken = useMobileUpdater((s) => s.token);
  const setGithubToken = useMobileUpdater((s) => s.setToken);
  const checkUpdate = useMobileUpdater((s) => s.check);
  const installUpdate = useMobileUpdater((s) => s.install);
  const openReleasesPage = useMobileUpdater((s) => s.openReleasesPage);
  const [showTokenInput, setShowTokenInput] = useState(false);
  const [tokenDraft, setTokenDraft] = useState(githubToken);

  useEffect(() => {
    void ensureNotificationPermissions(false).then(setPermStatus);
    void useMobileUpdater.getState().refreshInstalled();
  }, []);

  const requestAlerts = async () => {
    const res = await ensureNotificationPermissions(true);
    setPermStatus(res);
    if (res === 'granted') {
      void pushPhoneNotification({
        channel: 'automations',
        title: 'Push Alerts Active',
        body: 'Brainiac Mobile will notify you on invitations, task starts & finishes.',
        route: `/${ws.workspace.id}/automations`,
      });
    } else {
      toast.error('Enable notifications for Brainiac in your phone system settings.');
    }
  };

  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 space-y-5">
      {/* Signed-in Person Card */}
      <section className="rounded-2xl border border-border bg-elevated p-4 shadow-2xs">
        <div className="flex items-center gap-3.5">
          <MobileAvatar
            id={user.uid}
            name={user.displayName ?? user.email ?? 'U'}
            photoURL={user.photoURL}
            size={52}
          />
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-base font-bold text-fg">
              {user.displayName ?? 'Brainiac User'}
            </h2>
            <p className="truncate text-xs text-fg-muted">{user.email}</p>
            <p className="mt-1 inline-flex items-center rounded-full bg-hover px-2 py-0.5 text-[11px] font-semibold text-fg-muted">
              {ROLE_LABEL[ws.me.role]} in {ws.workspace.name}
            </p>
          </div>
        </div>

        <div className="mt-4 grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => setWorkspaceSheetOpen(true)}
            className="flex h-10 items-center justify-center gap-1.5 rounded-xl border border-border bg-bg-subtle text-xs font-semibold text-fg active:scale-[0.98]"
          >
            <LayoutGrid size={14} /> Switch Workspace
          </button>
          <button
            type="button"
            onClick={() => void signOutMobile()}
            className="flex h-10 items-center justify-center gap-1.5 rounded-xl border border-danger/30 bg-danger/10 text-xs font-semibold text-danger active:scale-[0.98]"
          >
            <LogOut size={14} /> Sign Out
          </button>
        </div>
      </section>

      {/* Pending Invitations */}
      {invitations.items.length > 0 && (
        <section className="space-y-2.5">
          <h3 className="px-1 text-xs font-semibold tracking-wider text-accent-text uppercase">
            Pending Invitations ({invitations.items.length})
          </h3>
          {invitations.items.map((inv) => (
            <InvitationCard
              key={inv.inviteId}
              invite={inv}
              onAccepted={(wsId) => navigate(`/${wsId}/projects`)}
            />
          ))}
        </section>
      )}

      {/* Current Workspace Summary (Read-Only) */}
      <section className="space-y-2">
        <h3 className="px-1 text-xs font-semibold tracking-wider text-fg-subtle uppercase">
          Current Workspace
        </h3>
        <div className="flex items-center gap-3 rounded-2xl border border-border bg-elevated p-4">
          <WorkspaceTile
            name={ws.workspace.name}
            logoUrl={ws.workspace.settings?.logoUrl}
            size={42}
          />
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-bold text-fg">{ws.workspace.name}</p>
            <p className="text-xs text-fg-muted">
              {ws.teams.length} {ws.teams.length === 1 ? 'project' : 'projects'} ·{' '}
              {ws.members.length} {ws.members.length === 1 ? 'member' : 'members'}
            </p>
          </div>
          <button
            type="button"
            onClick={() => navigate('/')}
            className="rounded-xl bg-hover px-3 py-1.5 text-xs font-semibold text-fg-muted"
          >
            All Hub
          </button>
        </div>
      </section>

      {/* Push Alerts & Background Sync */}
      <section className="space-y-2">
        <h3 className="px-1 text-xs font-semibold tracking-wider text-fg-subtle uppercase">
          Phone Notifications & PC Sync
        </h3>
        <div className="divide-y divide-border rounded-2xl border border-border bg-elevated">
          <div className="flex items-center justify-between gap-3 p-4">
            <div className="flex items-start gap-3">
              <BellRing size={18} className="mt-0.5 shrink-0 text-accent-text" />
              <div>
                <p className="text-sm font-semibold text-fg">Push Notifications</p>
                <p className="text-xs text-fg-muted">
                  Alerts for invitations, task start/end & messages
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => void requestAlerts()}
              className={cn(
                'shrink-0 rounded-xl px-3 py-1.5 text-xs font-semibold',
                permStatus === 'granted'
                  ? 'bg-success/15 text-success'
                  : 'bg-accent text-accent-fg',
              )}
            >
              {permStatus === 'granted' ? 'Test Alert' : 'Enable'}
            </button>
          </div>

          {isNative() && (
            <div className="flex items-center justify-between gap-3 p-4">
              <div className="flex items-start gap-3">
                <MonitorSmartphone size={18} className="mt-0.5 shrink-0 text-accent-text" />
                <div>
                  <p className="text-sm font-semibold text-fg">Background Live PC Connection</p>
                  <p className="text-xs text-fg-muted">
                    Keep listening for task updates while screen is locked
                  </p>
                </div>
              </div>
              <Switch.Root
                checked={liveSyncEnabled}
                onCheckedChange={(checked) => {
                  void haptic('light');
                  setLiveSyncEnabled(checked);
                }}
                className="relative h-7 w-12 shrink-0 rounded-full bg-hover transition-colors data-[state=checked]:bg-accent"
              >
                <Switch.Thumb className="block h-5 w-5 translate-x-1 rounded-full bg-white shadow-xs transition-transform data-[state=checked]:translate-x-6" />
              </Switch.Root>
            </div>
          )}
        </div>
      </section>

      {/* Appearance */}
      <section className="space-y-2">
        <h3 className="px-1 text-xs font-semibold tracking-wider text-fg-subtle uppercase">
          Appearance
        </h3>
        <div className="rounded-2xl border border-border bg-elevated p-2">
          <div className="grid grid-cols-3 gap-1">
            {(
              [
                ['light', 'Light', Sun],
                ['dark', 'Dark', Moon],
                ['system', 'System', Monitor],
              ] as const satisfies readonly [ThemeMode, string, typeof Sun][]
            ).map(([mode, label, Icon]) => (
              <button
                key={mode}
                type="button"
                onClick={() => {
                  void haptic('light');
                  setTheme(mode);
                }}
                className={cn(
                  'flex h-10 items-center justify-center gap-1.5 rounded-xl text-xs font-semibold transition',
                  theme === mode ? 'bg-accent text-accent-fg' : 'text-fg-muted hover:bg-hover',
                )}
              >
                <Icon size={14} />
                {label}
              </button>
            ))}
          </div>
        </div>
      </section>

      {/* App Version & Auto-Updates */}
      <section className="space-y-2">
        <h3 className="px-1 text-xs font-semibold tracking-wider text-fg-subtle uppercase">
          App Updates
        </h3>
        <div className="divide-y divide-border rounded-2xl border border-border bg-elevated">
          <div className="flex items-center justify-between gap-3 p-4">
            <div className="min-w-0">
              <p className="text-sm font-semibold text-fg">
                Brainiac Mobile {installed.version}
                {installed.build > 0 && (
                  <span className="ml-1.5 text-xs font-normal text-fg-muted">
                    (build {installed.build})
                  </span>
                )}
              </p>
              <p className="mt-0.5 text-xs text-fg-muted">
                {updateStatus.state === 'checking' && 'Checking GitHub Releases…'}
                {updateStatus.state === 'current' && 'You are on the latest release.'}
                {updateStatus.state === 'available' &&
                  `Version ${updateStatus.version} is ready to install.`}
                {updateStatus.state === 'downloading' &&
                  `Downloading ${updateStatus.version}${
                    updateStatus.progress !== null ? ` (${updateStatus.progress}%)` : '…'
                  }`}
                {updateStatus.state === 'needs_permission' &&
                  'Allow "Install unknown apps" in Android settings, then tap Install.'}
                {updateStatus.state === 'auth_required' &&
                  'Private repo: add a read-only GitHub token or open Releases in your browser.'}
                {updateStatus.state === 'error' && updateStatus.message}
                {updateStatus.state === 'idle' && 'Checks GitHub Releases automatically.'}
              </p>
            </div>

            {updateStatus.state === 'available' || updateStatus.state === 'needs_permission' ? (
              <button
                type="button"
                onClick={() => void installUpdate()}
                className="flex shrink-0 items-center gap-1.5 rounded-xl bg-accent px-3 py-1.5 text-xs font-semibold text-accent-fg active:scale-[0.98]"
              >
                <Download size={14} /> Install
              </button>
            ) : (
              <button
                type="button"
                disabled={updateStatus.state === 'checking' || updateStatus.state === 'downloading'}
                onClick={() => void checkUpdate(false)}
                className="flex shrink-0 items-center gap-1.5 rounded-xl bg-hover px-3 py-1.5 text-xs font-semibold text-fg disabled:opacity-50"
              >
                <RefreshCw
                  size={14}
                  className={updateStatus.state === 'checking' ? 'animate-spin' : undefined}
                />
                Check
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
            {(githubToken || updateStatus.state === 'auth_required') && (
              <button
                type="button"
                onClick={() => setShowTokenInput((v) => !v)}
                className="flex items-center gap-1.5 text-xs font-semibold text-fg-muted hover:text-fg"
              >
                <KeyRound size={13} />
                {githubToken ? 'Update GitHub token' : 'Add GitHub token (private repo)'}
              </button>
            )}
            <button
              type="button"
              onClick={() => void openReleasesPage()}
              className="ml-auto flex items-center gap-1.5 text-xs font-semibold text-accent-text"
            >
              <ExternalLink size={13} /> Open Releases
            </button>
          </div>

          {showTokenInput && (
            <div className="space-y-2 p-4">
              <p className="text-[11px] leading-relaxed text-fg-muted">
                Paste a GitHub Personal Access Token (read-only <code>repo</code> scope) so the app
                can download new APKs from your private repository automatically.
              </p>
              <div className="flex gap-2">
                <input
                  type="password"
                  value={tokenDraft}
                  onChange={(e) => setTokenDraft(e.target.value)}
                  placeholder="ghp_... or github_pat_..."
                  className="h-9 min-w-0 flex-1 rounded-xl border border-border bg-bg px-3 text-xs text-fg outline-none focus:border-accent"
                />
                <button
                  type="button"
                  onClick={() => {
                    setGithubToken(tokenDraft);
                    setShowTokenInput(false);
                    toast.success(tokenDraft.trim() ? 'GitHub token saved' : 'GitHub token cleared');
                    void checkUpdate(false);
                  }}
                  className="rounded-xl bg-accent px-3 text-xs font-semibold text-accent-fg"
                >
                  Save
                </button>
              </div>
            </div>
          )}
        </div>
      </section>

      {/* Companion Security Boundary Notice */}
      <section className="flex items-start gap-3 rounded-2xl border border-border bg-bg-subtle p-4 text-xs text-fg-muted">
        <ShieldCheck size={18} className="mt-0.5 shrink-0 text-success" />
        <div className="space-y-1">
          <p className="font-semibold text-fg">Brainiac Mobile Companion</p>
          <p className="leading-relaxed">
            Workspace settings, member permissions, project creation, and repository setup are
            protected and available only on Brainiac PC.
          </p>
        </div>
      </section>

      {/* The legal notice required by NOTICE.md. */}
      <section className="space-y-1 px-1 text-xs text-fg-muted">
        <p className="font-semibold text-fg">{ABOUT.credit}</p>
        <p>{ABOUT.copyright}. {ABOUT.license}</p>
        <p className="flex gap-3 font-semibold text-accent-text">
          <a href={ABOUT.sourceUrl} target="_blank" rel="noreferrer">Source code</a>
          <a href={ABOUT.licenseUrl} target="_blank" rel="noreferrer">License</a>
        </p>
      </section>
    </div>
  );
}
