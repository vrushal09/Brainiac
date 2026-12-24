import { useEffect, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { toast } from 'sonner';
import { LogOut } from 'lucide-react';
import { ABOUT, ROLE_LABEL, type Role, type SetupStatus } from '@yg/domain';
import { api, errorMessage } from '@/lib/api';
import { endSession, googleSignIn, signOut } from '@/lib/local';
import { desktop } from '@/lib/desktop';
import { TeamKey } from './Setup';
import { Dialog } from '@/components/ui/Dialog';
import { cn } from '@/lib/utils';
import { useSession, type Density, type Theme } from '@/stores/session';
import { useInvites } from '@/data/invites';
import { useMemberships } from '@/data/memberships';
import { requestFirstTour } from '@/stores/tour';
import { AiAccounts } from '@/components/agents/AiAccounts';
import { ForWorkspace } from '@/components/profile/ForWorkspace';
import { GitHubAccount } from '@/components/profile/GitHubAccount';
import { Avatar } from '@/components/ui/Avatar';
import { Button } from '@/components/ui/Button';
import { HomeHeader } from '@/layout/HomeShell';

/** Everything here belongs to you. Workspace and project settings live with them. */
function Page({ title, children }: { title: string; children: ReactNode }) {
  return (
    <>
      <HomeHeader title={title} />
      <div className="min-h-0 flex-1 overflow-y-auto p-6"><div className="mx-auto max-w-3xl space-y-4">{children}</div></div>
    </>
  );
}

/** How this PC is connected, and leaving that for the first screen. */
function Connection() {
  const [status, setStatus] = useState<SetupStatus | null>(null);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => { void desktop?.setup?.status().then(setStatus, () => {}); }, []);
  if (!status?.mode) return null;
  const name = status.mode === 'local' ? 'Local host' : 'Cloud host';
  const disconnect = async () => {
    setBusy(true);
    try {
      if (googleSignIn) await endSession();
      await desktop!.setup.disconnect();
      await desktop!.setup.restart();
    } catch (e) {
      toast.error(errorMessage(e));
      setBusy(false);
    }
  };
  return (
    <div className="space-y-3 rounded-lg border border-border bg-elevated p-4">
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <p>{name}</p>
          <p className="text-xs text-fg-subtle">{status.mode === 'local' ? 'Your work is stored on this PC.' : 'Teammates paste this key to join. Invite their email too.'}</p>
        </div>
        {status.canDisconnect && <Button onClick={() => setAsking(true)}>Disconnect</Button>}
      </div>
      {status.key && <TeamKey value={status.key} />}
      <Dialog open={asking} onOpenChange={(o) => !busy && setAsking(o)} title={`Disconnect from ${name}?`} className="w-[min(420px,calc(100vw-24px))]">
        <div className="space-y-3 p-4">
          <p className="text-sm text-fg-muted">Brainiac restarts and asks Local host or Cloud host again. You stay in your workspaces and nothing is deleted. You can reconnect from that screen.</p>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" disabled={busy} onClick={() => setAsking(false)}>Cancel</Button>
            <Button variant="primary" disabled={busy} onClick={() => void disconnect()}>Disconnect</Button>
          </div>
        </div>
      </Dialog>
    </div>
  );
}

/** The legal notice required by NOTICE.md. */
function About() {
  const link = 'text-accent-text hover:underline';
  return (
    <div className="space-y-1 rounded-lg border border-border bg-elevated p-4">
      <p>{ABOUT.credit}</p>
      <p className="text-xs text-fg-subtle">{ABOUT.copyright}. {ABOUT.license}</p>
      <p className="flex gap-3 text-xs">
        <a href={ABOUT.sourceUrl} target="_blank" rel="noreferrer" className={link}>Source code</a>
        <a href={ABOUT.licenseUrl} target="_blank" rel="noreferrer" className={link}>License</a>
      </p>
    </div>
  );
}

export function ProfilePage() {
  const { theme, setTheme, density, setDensity } = useSession();
  const user = useSession((s) => s.user);
  const seg = (active: boolean) => cn('rounded px-3 py-1 text-sm capitalize', active ? 'bg-active text-fg' : 'text-fg-muted hover:text-fg');
  return (
    <Page title="General">
      <div className="divide-y divide-border rounded-lg border border-border bg-elevated">
        <div className="flex items-center gap-3 p-4">
          {user && <Avatar id={user.uid} name={user.displayName ?? '?'} photoURL={user.photoURL} size={56} />}
          <div className="min-w-0 flex-1">
            <p className="truncate font-medium">{user?.displayName}</p>
            <p className="truncate text-sm text-fg-muted">{user?.email}</p>
            {googleSignIn && <p className="text-xs text-fg-subtle">Name and picture come from your Google account.</p>}
          </div>
          {googleSignIn && <Button variant="ghost" onClick={() => void signOut()}><LogOut size={14} />Sign out</Button>}
        </div>
        <div className="flex items-center justify-between p-4">
          <span>Theme</span>
          <div className="flex rounded-md border border-border p-0.5">{(['light', 'dark', 'system'] as Theme[]).map((t) => <button key={t} onClick={() => setTheme(t)} className={seg(theme === t)}>{t}</button>)}</div>
        </div>
        <div className="flex items-center justify-between p-4">
          <span>Density</span>
          <div className="flex rounded-md border border-border p-0.5">{(['compact', 'comfortable'] as Density[]).map((d) => <button key={d} onClick={() => setDensity(d)} className={seg(density === d)}>{d}</button>)}</div>
        </div>
      </div>
      <Connection />
      <About />
    </Page>
  );
}

export function ProfileIntegrationsPage() {
  return (
    <Page title="Integrations">
      <ForWorkspace>
        <GitHubAccount />
        <AiAccounts />
      </ForWorkspace>
    </Page>
  );
}

export function InvitationsPage() {
  const navigate = useNavigate();
  const { items, loaded, remove } = useInvites();
  const memberships = useMemberships();
  const [busy, setBusy] = useState(false);
  useEffect(() => { void useInvites.getState().load(); }, []);
  const answer = async (i: (typeof items)[number], accept: boolean) => {
    setBusy(true);
    const first = !memberships.loading && !memberships.error && memberships.data.length === 0;
    try {
      const ids = { workspaceId: i.workspaceId, inviteId: i.inviteId };
      if (accept) await api.acceptInvite(ids);
      else await api.declineInvite(ids);
      remove(i.inviteId);
      if (accept && first) requestFirstTour();
      if (accept) void navigate(`/${i.workspaceId}`);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Page title="Invitations">
      {!googleSignIn ? <p className="text-sm text-fg-muted">Invitations need Google sign-in, which is off on this PC.</p>
        : !items.length ? <p className="py-16 text-center text-fg-subtle">{loaded ? 'No invitations' : 'Loading…'}</p> : (
          <ul aria-label="Invitations" className="space-y-2">
            {items.map((i) => (
              <li key={i.inviteId} className="flex items-center gap-3 rounded-lg border border-border bg-elevated px-4 py-2.5">
                <p className="min-w-0 flex-1 truncate text-sm">You're invited to <strong>{i.workspaceName}</strong> as {ROLE_LABEL[i.role as Role]}</p>
                <Button size="sm" variant="primary" disabled={busy} onClick={() => void answer(i, true)}>Accept</Button>
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => void answer(i, false)}>Decline</Button>
              </li>
            ))}
          </ul>
        )}
    </Page>
  );
}
