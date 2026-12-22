import { useState, type ReactNode } from 'react';
import { CalendarDays, CircleDashed, Tag, UserRound } from 'lucide-react';
import { PRIORITY_LABEL, type Issue, type Priority } from '@yg/domain';
import { toast } from 'sonner';
import { useWorkspace } from '@/data/workspace';
import { updateIssue, type IssuePatch } from '@/data/issues';
import { errorMessage } from '@/lib/api';
import { cn, formatDate, today } from '@/lib/utils';
import { Avatar } from '../ui/Avatar';
import { LabelDot, PriorityIcon, StatusIcon } from '../ui/icons';
import { Picker } from '../ui/Picker';

export const PRIORITY_ORDER: Priority[] = [1, 2, 3, 4, 0];

/** Hook returning a safe patch function with error toast (the live query updates the view). */
export function usePatchIssue() {
  const ws = useWorkspace();
  return (issue: Issue, patch: IssuePatch) => {
    updateIssue(ws, issue, patch).catch((e) => toast.error(`Couldn't update ${issue.identifier}: ${errorMessage(e)}`));
  };
}

const chip = 'inline-flex h-6 max-w-full items-center gap-1.5 rounded-md px-1.5 text-sm text-fg-muted hover:bg-hover hover:text-fg';

export function StatusPicker({ issue, trigger, open, onOpenChange }: { issue: Issue; trigger?: ReactNode; open?: boolean; onOpenChange?: (o: boolean) => void }) {
  const ws = useWorkspace();
  const patch = usePatchIssue();
  const statuses = ws.statusesByTeam.get(issue.teamId) ?? [];
  const cur = ws.statusById.get(issue.statusId);
  return (
    <Picker
      open={open}
      onOpenChange={onOpenChange}
      placeholder="Change status…"
      value={issue.statusId}
      onChange={(v) => v !== issue.statusId && patch(issue, { statusId: v })}
      options={statuses.map((s, i) => ({ value: s.id, label: s.name, icon: <StatusIcon category={s.category} color={s.color} />, shortcut: String(i + 1) }))}
      trigger={
        trigger ?? (
          <button className={chip} aria-label={`Status: ${cur?.name ?? 'Unknown'}`}>
            {cur ? <StatusIcon category={cur.category} color={cur.color} /> : <CircleDashed size={14} />}
          </button>
        )
      }
    />
  );
}

export function PriorityPicker({ issue, withLabel, open, onOpenChange }: { issue: Issue; withLabel?: boolean; open?: boolean; onOpenChange?: (o: boolean) => void }) {
  const patch = usePatchIssue();
  return (
    <Picker
      open={open}
      onOpenChange={onOpenChange}
      placeholder="Set priority…"
      value={String(issue.priority)}
      onChange={(v) => patch(issue, { priority: Number(v) as Priority })}
      options={PRIORITY_ORDER.map((p, i) => ({ value: String(p), label: PRIORITY_LABEL[p], icon: <PriorityIcon priority={p} />, shortcut: String(i === 4 ? 0 : i + 1) }))}
      trigger={
        <button className={chip} aria-label={`Priority: ${PRIORITY_LABEL[issue.priority]}`}>
          <PriorityIcon priority={issue.priority} />
          {withLabel && <span>{PRIORITY_LABEL[issue.priority]}</span>}
        </button>
      }
    />
  );
}

export function AssigneePicker({ issue, withLabel, open, onOpenChange }: { issue: Issue; withLabel?: boolean; open?: boolean; onOpenChange?: (o: boolean) => void }) {
  const ws = useWorkspace();
  const patch = usePatchIssue();
  const assignees = issue.assigneeIds.map((id) => ws.memberById.get(id)).filter(Boolean);
  return (
    <Picker
      multi
      open={open}
      onOpenChange={onOpenChange}
      placeholder="Assign to…"
      value={issue.assigneeIds}
      onChange={(uid) => {
        const next = issue.assigneeIds.includes(uid) ? issue.assigneeIds.filter((x) => x !== uid) : [...issue.assigneeIds, uid].slice(0, 10);
        patch(issue, { assigneeIds: next });
      }}
      options={ws.members.map((m) => ({
        value: m.userId,
        label: m.userId === ws.me.userId ? `${m.displayName} (you)` : m.displayName,
        keywords: [m.email],
        icon: <Avatar id={m.userId} name={m.displayName} photoURL={m.photoURL} />,
      }))}
      trigger={
        <button className={chip} aria-label={assignees.length ? `Assignees: ${assignees.map((a) => a!.displayName).join(', ')}` : withLabel ? 'Assign: Unassigned' : 'Assign'}>
          {assignees.length ? (
            <span className="flex -space-x-1">
              {assignees.slice(0, 3).map((a) => <Avatar key={a!.userId} id={a!.userId} name={a!.displayName} photoURL={a!.photoURL} className="ring-2 ring-bg" />)}
            </span>
          ) : (
            <UserRound size={14} className="text-fg-subtle" />
          )}
          {withLabel && <span className="truncate">{assignees.length ? assignees.map((a) => a!.displayName).join(', ') : 'Unassigned'}</span>}
        </button>
      }
    />
  );
}

export function LabelPicker({ issue, open, onOpenChange, compact }: { issue: Issue; open?: boolean; onOpenChange?: (o: boolean) => void; compact?: boolean }) {
  const ws = useWorkspace();
  const patch = usePatchIssue();
  const labels = issue.labelIds.map((id) => ws.labelById.get(id)).filter(Boolean);
  const available = ws.labels.filter((l) => !l.teamId || l.teamId === issue.teamId);
  return (
    <Picker
      multi
      open={open}
      onOpenChange={onOpenChange}
      placeholder="Add labels…"
      value={issue.labelIds}
      onChange={(id) => {
        const next = issue.labelIds.includes(id) ? issue.labelIds.filter((x) => x !== id) : [...issue.labelIds, id].slice(0, 30);
        patch(issue, { labelIds: next });
      }}
      options={available.map((l) => ({ value: l.id, label: l.name, icon: <LabelDot color={l.color} /> }))}
      trigger={
        <button className={cn(chip, 'flex-wrap')} aria-label={labels.length ? `Labels: ${labels.map((l) => l!.name).join(', ')}` : compact ? 'Labels' : 'Add label'}>
          {labels.length ? (
            labels.slice(0, compact ? 2 : 10).map((l) => (
              <span key={l!.id} className="inline-flex h-5 items-center gap-1 rounded-full border border-border px-1.5 text-xs">
                <LabelDot color={l!.color} />
                {l!.name}
              </span>
            ))
          ) : compact ? null : (
            <>
              <Tag size={14} className="text-fg-subtle" />
              <span>Add label</span>
            </>
          )}
        </button>
      }
    />
  );
}

export function DueDatePicker({ issue, withLabel, field = 'dueDate' }: { issue: Issue; withLabel?: boolean; field?: 'startDate' | 'dueDate' }) {
  const name = field === 'dueDate' ? 'Due date' : 'Start date';
  const value = issue[field];
  const patch = usePatchIssue();
  const [editing, setEditing] = useState(false);
  const overdue = field === 'dueDate' && value && value < today() && issue.statusCategory !== 'completed' && issue.statusCategory !== 'canceled';
  if (editing) {
    return (
      <input
        type="date"
        autoFocus
        defaultValue={value ?? ''}
        aria-label={name}
        className="h-6 rounded-md border border-border bg-bg px-1 text-sm"
        onBlur={(e) => {
          setEditing(false);
          const v = e.target.value || null;
          if (v !== value) patch(issue, { [field]: v });
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
          if (e.key === 'Escape') setEditing(false);
        }}
      />
    );
  }
  if (!value && !withLabel) return null;
  return (
    <button className={cn(chip, overdue && 'text-danger hover:text-danger')} onClick={(e) => { e.stopPropagation(); setEditing(true); }} aria-label={value ? `${name}: ${formatDate(value)}` : `Set ${name.toLowerCase()}`}>
      <CalendarDays size={14} />
      <span>{value ? formatDate(value) : name}</span>
    </button>
  );
}
