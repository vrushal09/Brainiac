import { BrainiacAgentIcon } from '@/components/ui/BrainiacAgentIcon';
import { useEffect, useState } from 'react';
import { doc, updateDoc, writeBatch } from '@brainiac/localdb/client';
import { Archive, Check, X } from 'lucide-react';
import { toast } from 'sonner';
import type { Notification } from '@brainiac/domain';
import { useWorkspace } from '@/data/workspace';
import { useNotifications } from '@/data/notifications';
import { api, errorMessage } from '@/lib/api';
import { auth, db } from '@/lib/local';
import { timeAgo } from '@/lib/utils';
import { Button } from '@/components/ui/Button';

/** Agent actions waiting for this user's decision, with the recent decisions. */
export function Approvals() {
  const ws = useWorkspace();
  const { data } = useNotifications(ws.workspace.id);
  const items = data.filter((n) => n.kind === 'approval');
  const uid = auth.currentUser!.uid;
  const ref = (id: string) => doc(db, `users/${uid}/notifications/${id}`);
  // Seeing them here is reading them, which clears the sidebar badge.
  const unread = items.filter((n) => !n.readAt).map((n) => n.id).join(',');
  useEffect(() => {
    if (!unread) return;
    const batch = writeBatch(db);
    unread.split(',').forEach((id) => batch.update(doc(db, `users/${uid}/notifications/${id}`), { readAt: Date.now() }));
    batch.commit().catch(() => undefined);
  }, [unread, uid]);
  if (!items.length) return null;
  return (
    <section aria-label="Approvals">
      <h2 className="mb-2 text-sm font-medium">Approvals</h2>
      <ul className="divide-y divide-border rounded-lg border border-border">
        {items.map((n) => (
          <li key={n.id} className="group flex items-center gap-3 px-4 py-2.5">
            <span className="flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-full bg-accent-soft text-accent-text"><BrainiacAgentIcon size={13} /></span>
            <div className="min-w-0 flex-1">
              <p className="truncate">{n.title}</p>
              <p className="text-xs text-fg-subtle">Agent via {n.approval?.tokenName ? `token “${n.approval.tokenName}”` : 'MCP'} · {timeAgo(n.createdAt)}</p>
            </div>
            {n.approval && <ApprovalActions approval={n.approval} />}
            <button aria-label="Archive notification" onClick={() => updateDoc(ref(n.id), { archivedAt: Date.now(), readAt: n.readAt ?? Date.now() })} className="rounded p-1 text-fg-subtle opacity-0 hover:bg-active group-hover:opacity-100 focus:opacity-100">
              <Archive size={14} />
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** BR-14: agent actions held for this user's decision. Expired requests can't be approved. */
function ApprovalActions({ approval }: { approval: NonNullable<Notification['approval']> }) {
  const [busy, setBusy] = useState(false);
  const [openedAt] = useState(() => Date.now());
  const expired = approval.expiresAt <= openedAt;
  if (approval.status !== 'pending' || expired) {
    const label = approval.status === 'approved' ? 'Approved' : approval.status === 'denied' ? 'Declined' : 'Expired';
    return <span className="shrink-0 text-xs text-fg-subtle">{label}</span>;
  }
  const decide = async (approve: boolean) => {
    setBusy(true);
    try {
      await api.resolveApproval({ approvalId: approval.id, approve });
      toast.success(approve ? 'Approved. The agent can retry the action within 10 minutes.' : 'Declined');
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex shrink-0 items-center gap-1.5">
      <Button size="sm" variant="primary" disabled={busy} onClick={() => decide(true)}><Check size={14} />Approve</Button>
      <Button size="sm" variant="ghost" disabled={busy} onClick={() => decide(false)}><X size={14} />Decline</Button>
    </div>
  );
}
