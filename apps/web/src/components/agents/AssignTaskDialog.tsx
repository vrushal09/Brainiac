import { useState } from 'react';
import { toast } from 'sonner';
import { type Issue } from '@yg/domain';
import { doc } from '@yg/localdb/client';
import { updateIssue } from '@/data/issues';
import { useLiveDoc } from '@/hooks/useLive';
import { useWorkspace } from '@/data/workspace';
import { errorMessage } from '@/lib/api';
import { desktop } from '@/lib/desktop';
import { db } from '@/lib/local';
import { useStartTask } from '@/stores/start-task';
import { Avatar } from '@/components/ui/Avatar';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Spinner } from '@/components/ui/misc';

export function AssignTaskDialog() {
  const task = useStartTask((s) => s.assign);
  return task ? <Assign key={task.issueId} {...task} /> : null;
}

/** A task moved to In progress with nobody on it: pick who works on it (the person or their agent), or it goes back. */
function Assign({ issueId, fromStatusId }: { issueId: string; fromStatusId: string }) {
  const ws = useWorkspace();
  const close = useStartTask((s) => s.closeAssign);
  const issue = useLiveDoc<Issue>(doc(db, `workspaces/${ws.workspace.id}/issues/${issueId}`), (id, d) => ({ ...(d as unknown as Issue), id }), [ws.workspace.id, issueId]);
  const [busy, setBusy] = useState(false);

  const cancel = () => {
    close();
    if (issue.data) void updateIssue(ws, issue.data, { statusId: fromStatusId }).catch((e: unknown) => toast.error(errorMessage(e)));
  };
  const pick = async (userId: string) => {
    if (!issue.data) return;
    setBusy(true);
    try {
      await updateIssue(ws, issue.data, { assigneeIds: [userId] });
      close();
      if (desktop && userId === ws.me.userId && ws.can('agents.run')) useStartTask.getState().offer(issueId, fromStatusId);
    } catch (e) {
      toast.error(errorMessage(e));
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && !busy && cancel()} title="Who should work on this?" className="w-[min(420px,calc(100vw-24px))]">
      <div className="space-y-3 p-4">
        {!issue.data ? <Spinner /> : (
          <>
            <p className="text-sm text-fg-muted">
              <span className="line-clamp-2 text-fg">{issue.data.title}</span>
              Nobody is assigned, so it can’t be in progress yet. Assign a person (or the one whose agent should take it).
            </p>
            <ul className="max-h-64 space-y-1 overflow-y-auto">
              {ws.members.slice(0, 200).map((m) => (
                <li key={m.userId}>
                  <button type="button" disabled={busy} onClick={() => void pick(m.userId)}
                    className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm hover:bg-surface-hover disabled:opacity-50">
                    <Avatar id={m.userId} name={m.displayName} photoURL={m.photoURL} />
                    <span className="truncate">{m.displayName}{m.userId === ws.me.userId ? ' (you)' : ''}</span>
                  </button>
                </li>
              ))}
            </ul>
            <div className="flex justify-end">
              <Button variant="ghost" disabled={busy} onClick={cancel}>Cancel</Button>
            </div>
          </>
        )}
      </div>
    </Dialog>
  );
}
