import { Archive, X } from 'lucide-react';
import { toast } from 'sonner';
import { PRIORITY_LABEL, type Issue } from '@brainiac/domain';
import { useWorkspace } from '@/data/workspace';
import { updateIssue, type IssuePatch } from '@/data/issues';
import { errorMessage } from '@/lib/api';
import { useUi } from '@/stores/ui';
import { Button } from '../ui/Button';
import { Picker } from '../ui/Picker';
import { PriorityIcon, StatusIcon } from '../ui/icons';
import { Avatar } from '../ui/Avatar';
import { PRIORITY_ORDER } from './properties';

/** Bulk edit for selected issues. Each write is an individual rules-checked update. */
export function BulkBar({ issues }: { issues: Issue[] }) {
  const ws = useWorkspace();
  const { selected, clearSelected } = useUi();
  const chosen = issues.filter((i) => selected.has(i.id));
  if (!chosen.length) return null;

  const apply = async (patch: (i: Issue) => IssuePatch | null, label: string) => {
    const results = await Promise.allSettled(chosen.map((i) => { const p = patch(i); return p ? updateIssue(ws, i, p) : Promise.resolve(); }));
    const failed = results.filter((r) => r.status === 'rejected');
    if (failed.length) toast.error(`${failed.length} of ${chosen.length} failed: ${errorMessage((failed[0] as PromiseRejectedResult).reason)}`);
    else toast.success(`${label} · ${chosen.length} issue${chosen.length > 1 ? 's' : ''}`);
  };
  const teamIds = new Set(chosen.map((i) => i.teamId));
  const statusOptions = teamIds.size === 1 ? ws.statusesByTeam.get([...teamIds][0]!) ?? [] : [];

  return (
    <div className="sticky bottom-4 z-20 mx-auto mt-4 flex w-fit animate-in items-center gap-1 rounded-lg bg-elevated p-1.5 shadow-pop" role="toolbar" aria-label="Bulk actions">
      <span className="px-2 text-sm font-medium">{chosen.length} selected</span>
      {statusOptions.length > 0 && (
        <Picker
          placeholder="Set status…"
          value={null}
          onChange={(v) => apply((i) => (i.statusId === v ? null : { statusId: v }), 'Status updated')}
          options={statusOptions.map((s) => ({ value: s.id, label: s.name, icon: <StatusIcon category={s.category} color={s.color} /> }))}
          trigger={<Button size="sm" variant="ghost">Status</Button>}
        />
      )}
      <Picker
        placeholder="Set priority…"
        value={null}
        onChange={(v) => apply(() => ({ priority: Number(v) as Issue['priority'] }), 'Priority updated')}
        options={PRIORITY_ORDER.map((p) => ({ value: String(p), label: PRIORITY_LABEL[p], icon: <PriorityIcon priority={p} /> }))}
        trigger={<Button size="sm" variant="ghost">Priority</Button>}
      />
      <Picker
        placeholder="Assign to…"
        value={null}
        onChange={(v) => apply(() => ({ assigneeIds: v === '__none' ? [] : [v] }), 'Assignee updated')}
        options={[{ value: '__none', label: 'Unassigned' }, ...ws.members.map((m) => ({ value: m.userId, label: m.displayName, icon: <Avatar id={m.userId} name={m.displayName} photoURL={m.photoURL} /> }))]}
        trigger={<Button size="sm" variant="ghost">Assignee</Button>}
      />
      <Button size="sm" variant="ghost" onClick={() => apply(() => ({ archivedAt: Date.now() }), 'Archived').then(clearSelected)}>
        <Archive size={14} /> Archive
      </Button>
      <Button size="icon" variant="ghost" onClick={clearSelected} aria-label="Clear selection"><X size={14} /></Button>
    </div>
  );
}
