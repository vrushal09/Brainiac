import { ROLE_LABEL } from '@yg/domain';
import { Check, LayoutGrid, Mail } from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { toast } from 'sonner';
import {
  acceptMobileInvitation,
  declineMobileInvitation,
  useMobileInvitations,
  useMobileMemberships,
  useWorkspaceCardMeta,
  type MobileInvitation,
  type MobileMembership,
} from '@/data/firestore-sync';
import { haptic } from '@/lib/native';
import { cn } from '@/lib/utils';
import { useMobileSession } from '@/stores/session';
import { MobileBottomSheet, WorkspaceTile } from './MobilePrimitives';

function SwitcherRow({
  membership,
  active,
  onPick,
}: {
  membership: MobileMembership;
  active: boolean;
  onPick: () => void;
}) {
  const meta = useWorkspaceCardMeta(membership.workspaceId);
  const name = meta?.name ?? membership.name;
  return (
    <button
      type="button"
      onClick={onPick}
      className={cn(
        'flex w-full items-center gap-3 rounded-2xl px-3.5 py-3 text-left transition active:scale-[0.99]',
        active ? 'bg-accent-soft/70 ring-1 ring-accent/40' : 'hover:bg-hover',
      )}
    >
      <WorkspaceTile name={name} logoUrl={meta?.settings?.logoUrl} size={40} />
      <div className="min-w-0 flex-1">
        <p className="truncate font-semibold text-fg">{name}</p>
        <p className="text-xs text-fg-muted">
          {ROLE_LABEL[membership.role]}
          {meta?.pausedAt ? ' · Paused' : ''}
        </p>
      </div>
      {active && (
        <span className="flex h-6 w-6 items-center justify-center rounded-full bg-accent text-accent-fg">
          <Check size={14} strokeWidth={2.5} />
        </span>
      )}
    </button>
  );
}

export function InvitationCard({
  invite,
  onAccepted,
}: {
  invite: MobileInvitation;
  onAccepted?: (workspaceId: string) => void;
}) {
  const user = useMobileSession((s) => s.user);
  const [busy, setBusy] = useState<'accept' | 'decline' | null>(null);

  const handle = async (accept: boolean) => {
    if (!user) return;
    setBusy(accept ? 'accept' : 'decline');
    try {
      if (accept) {
        await acceptMobileInvitation(user, invite);
        void haptic('success');
        toast.success(`Joined ${invite.workspaceName}`);
        onAccepted?.(invite.workspaceId);
      } else {
        await declineMobileInvitation(invite);
        void haptic('light');
        toast('Invitation declined');
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not update invitation');
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="rounded-2xl border border-accent/35 bg-elevated p-4 shadow-xs">
      <div className="flex items-start gap-3">
        <WorkspaceTile name={invite.workspaceName} size={42} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span className="inline-flex items-center gap-1 rounded-full bg-accent-soft px-2 py-0.5 text-[11px] font-semibold text-accent-text">
              <Mail size={10} /> New Invite
            </span>
            <span className="text-xs text-fg-muted">{ROLE_LABEL[invite.role]}</span>
          </div>
          <h3 className="mt-1 truncate text-base font-semibold text-fg">{invite.workspaceName}</h3>
          <p className="text-xs text-fg-subtle">Invited as {invite.email}</p>
        </div>
      </div>
      <div className="mt-3.5 grid grid-cols-2 gap-2">
        <button
          type="button"
          disabled={busy !== null}
          onClick={() => void handle(false)}
          className="flex h-10 items-center justify-center rounded-xl border border-border bg-bg-subtle text-sm font-medium text-fg-muted active:scale-[0.98] disabled:opacity-50"
        >
          {busy === 'decline' ? 'Declining…' : 'Decline'}
        </button>
        <button
          type="button"
          disabled={busy !== null}
          onClick={() => void handle(true)}
          className="flex h-10 items-center justify-center rounded-xl bg-accent text-sm font-semibold text-accent-fg active:scale-[0.98] disabled:opacity-50"
        >
          {busy === 'accept' ? 'Joining…' : 'Accept & Open'}
        </button>
      </div>
    </div>
  );
}

export function WorkspaceSwitcherSheet({ currentWorkspaceId }: { currentWorkspaceId?: string }) {
  const navigate = useNavigate();
  const user = useMobileSession((s) => s.user);
  const open = useMobileSession((s) => s.workspaceSheetOpen);
  const setOpen = useMobileSession((s) => s.setWorkspaceSheetOpen);
  const setLastWs = useMobileSession((s) => s.setLastWorkspaceId);

  const memberships = useMobileMemberships(user?.uid);
  const invitations = useMobileInvitations(user?.email);

  const goWorkspace = (wsId: string) => {
    void haptic('light');
    setLastWs(wsId);
    setOpen(false);
    navigate(`/${wsId}/projects`);
  };

  return (
    <MobileBottomSheet open={open} onOpenChange={setOpen} title="Switch workspace">
      <div className="px-4 pt-2 pb-4">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-lg font-bold tracking-tight">Workspaces</h2>
          <button
            type="button"
            onClick={() => {
              setOpen(false);
              navigate('/');
            }}
            className="inline-flex items-center gap-1.5 rounded-xl bg-hover px-3 py-1.5 text-xs font-semibold text-fg-muted active:scale-[0.98]"
          >
            <LayoutGrid size={13} /> All workspaces
          </button>
        </div>

        {invitations.items.length > 0 && (
          <div className="mb-4 space-y-2.5">
            <p className="px-1 text-xs font-semibold tracking-wider text-accent-text uppercase">
              Pending Invitations ({invitations.items.length})
            </p>
            {invitations.items.map((inv) => (
              <InvitationCard key={inv.inviteId} invite={inv} onAccepted={goWorkspace} />
            ))}
          </div>
        )}

        <div className="space-y-1">
          {memberships.data.map((m) => (
            <SwitcherRow
              key={m.workspaceId}
              membership={m}
              active={m.workspaceId === currentWorkspaceId}
              onPick={() => goWorkspace(m.workspaceId)}
            />
          ))}
        </div>
      </div>
    </MobileBottomSheet>
  );
}
