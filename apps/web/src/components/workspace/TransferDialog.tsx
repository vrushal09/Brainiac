import { useState } from 'react';
import { toast } from 'sonner';
import type { Team, TransferTarget } from '@brainiac/domain';
import { useWorkspace } from '@/data/workspace';
import { api, errorMessage } from '@/lib/api';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Field, inputCls } from '@/components/ui/misc';
import { WorkspaceLogo } from '@/components/ui/WorkspaceLogo';

/** Sends a project to another workspace, found by its URL key. Nothing moves until that workspace accepts. */
export function TransferDialog({ project, onClose }: { project: Team; onClose: () => void }) {
  const ws = useWorkspace();
  const [slug, setSlug] = useState('');
  const [target, setTarget] = useState<TransferTarget | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    try { await work(); } catch (e) { toast.error(errorMessage(e)); }
    setBusy(false);
  };
  const workspaceId = ws.workspace.id;
  const find = () => run(async () => {
    setTarget((await api.transfers({ action: 'find', workspaceId, slug })) as TransferTarget);
  });
  const send = () => run(async () => {
    await api.transfers({ action: 'send', workspaceId, teamId: project.id, slug });
    toast.success(`Request sent to ${target!.name}`);
    onClose();
  });
  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()} title={`Transfer ${project.name}`} description="Move this project to another workspace.">
      <form className="space-y-3 p-4" onSubmit={(e) => { e.preventDefault(); void (target ? send() : find()); }}>
        <Field label="Workspace URL key" hint="Its owner finds it in Settings → General.">
          <input required autoFocus className={inputCls} value={slug} disabled={busy} placeholder="acme"
            onChange={(e) => { setSlug(e.target.value.trim().toLowerCase()); setTarget(null); }} />
        </Field>
        {target && (
          <>
            <div className="flex items-center gap-3 rounded-lg border border-border p-3">
              <WorkspaceLogo name={target.name} logoUrl={target.logoUrl} size={32} />
              <span className="min-w-0 truncate font-medium">{target.name}</span>
            </div>
            <ul className="list-disc space-y-1 pl-5 text-sm text-fg-muted">
              <li>Their owners and admins see the request in their Inbox, and can accept or decline it.</li>
              <li>Tasks, comments, history, attached files and project pages move as they are now. Later changes do not.</li>
              <li>Once accepted, the project is removed from this workspace for everyone. Its records are kept, hidden.</li>
              <li>People who are not in {target.name} are unassigned from its tasks.</li>
              <li>Chat messages, automations, workflows, repository setup and agent runs stay here.</li>
            </ul>
          </>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={busy || !slug}>
            {target ? (busy ? 'Sending…' : 'Send request') : busy ? 'Looking…' : 'Find workspace'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
