import { useState } from 'react';
import { toast } from 'sonner';
import type { Transfer } from '@brainiac/domain';
import { useTransfers } from '@/data/transfers';
import { useWorkspace } from '@/data/workspace';
import { api, errorMessage } from '@/lib/api';
import { Button } from '@/components/ui/Button';
import { WorkspaceLogo } from '@/components/ui/WorkspaceLogo';

const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
const OUTCOME: Record<string, string> = {
  pending: 'Waiting for an answer', accepted: 'Accepted, project moved', declined: 'Declined, nothing changed', cancelled: 'Cancelled',
};
/** Answered requests stay listed for a week. */
const RECENT = 7 * 86_400_000;

/** Project transfer requests at the top of Inbox: theirs to accept or decline, and ours that were sent. */
export function TransferRequests() {
  const ws = useWorkspace();
  const { incoming, outgoing, refresh } = useTransfers();
  const [busy, setBusy] = useState<string | null>(null);
  const [now] = useState(Date.now);
  const sent = outgoing.filter((t) => t.status === 'pending' || (t.decidedAt ?? 0) > now - RECENT);
  if (!incoming.length && !sent.length) return null;

  const answer = async (t: Transfer, action: 'accept' | 'decline' | 'cancel') => {
    setBusy(t.id);
    try {
      await api.transfers({ action, workspaceId: ws.workspace.id, transferId: t.id });
      if (action === 'accept') toast.success(`${t.projectName} is now in ${ws.workspace.name}`);
    } catch (e) {
      toast.error(errorMessage(e));
    }
    await refresh().catch(() => undefined);
    setBusy(null);
  };

  return (
    <section aria-label="Project transfers" className="max-h-[50%] shrink-0 space-y-2 overflow-y-auto border-b border-border p-3">
      {incoming.map((t) => (
        <article key={t.id} className="max-w-2xl space-y-3 rounded-lg border border-border bg-elevated p-4">
          <div className="flex items-center gap-3">
            <WorkspaceLogo name={t.fromName} logoUrl={t.fromLogo} size={36} />
            <div className="min-w-0">
              <p className="truncate font-medium">{t.fromName} wants to transfer “{t.projectName}”</p>
              <p className="text-sm text-fg-subtle">{count(t.issueCount, 'task')}, {count(t.fileCount, 'file')}</p>
            </div>
          </div>
          <dl className="space-y-1 text-sm text-fg-muted">
            <div><dt className="inline font-medium text-fg">Accept: </dt><dd className="inline">the project, its tasks, comments, files and pages are added to {ws.workspace.name}, and {t.fromName} no longer has it. People who are not in {ws.workspace.name} are unassigned.</dd></div>
            <div><dt className="inline font-medium text-fg">Decline: </dt><dd className="inline">nothing is added here, and the project stays with {t.fromName}.</dd></div>
          </dl>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" disabled={!!busy} onClick={() => void answer(t, 'decline')}>Decline</Button>
            <Button variant="primary" disabled={!!busy} onClick={() => void answer(t, 'accept')}>{busy === t.id ? 'Working…' : 'Accept'}</Button>
          </div>
        </article>
      ))}
      {sent.map((t) => (
        <div key={t.id} className="flex max-w-2xl items-center gap-3 rounded-lg border border-border px-4 py-2 text-sm">
          <span className="min-w-0 flex-1 truncate">“{t.projectName}” to {t.toName}</span>
          <span className="text-fg-subtle">{OUTCOME[t.status]}</span>
          {t.status === 'pending' && <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => void answer(t, 'cancel')}>Cancel request</Button>}
        </div>
      ))}
    </section>
  );
}
