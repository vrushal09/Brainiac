import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { ChevronRight, Plus } from 'lucide-react';
import { useNavigate } from 'react-router';
import { CATEGORY_ORDER, compareIssues, fieldAppliesTo, PRIORITY_LABEL, type Issue, type IssueOrder, type Priority } from '@yg/domain';
import { useWorkspace } from '@/data/workspace';
import { cn, timeAgo } from '@/lib/utils';
import { useShortcut } from '@/hooks/useShortcuts';
import { useUi } from '@/stores/ui';
import { LabelDot, PriorityIcon, StatusIcon } from '../ui/icons';
import { Avatar } from '../ui/Avatar';
import { ProjectIcon } from '../ui/ProjectIcon';
import { AssigneePicker, DueDatePicker, LabelPicker, PRIORITY_ORDER, PriorityPicker, StatusPicker } from './properties';
import { BulkBar } from './BulkBar';
import { GitIssueBadge } from './GitIssueBadge';
import { AiBadge } from '../agents/AiBadge';

export type GroupBy = 'status' | 'priority' | 'assignee' | 'project' | 'none' | `field:${string}`;

export interface Group {
  key: string;
  label: string;
  icon?: React.ReactNode;
  issues: Issue[];
  /** Values applied to issues created in / dropped into this group. */
  defaults: Partial<Pick<Issue, 'statusId' | 'priority' | 'assigneeIds' | 'projectId'>> & { customFields?: Record<string, string | null> };
}

export function useGroups(issues: Issue[], groupBy: GroupBy, order: IssueOrder, teamId?: string): Group[] {
  const ws = useWorkspace();
  return useMemo(() => {
    const sorted = [...issues].sort(compareIssues(order, ws.fields));
    const field = groupBy.startsWith('field:') ? ws.fields.find((d) => d.type === 'select' && `field:${d.id}` === groupBy) : undefined;
    if (groupBy === 'none' || (groupBy.startsWith('field:') && !field)) return [{ key: 'all', label: 'All issues', issues: sorted, defaults: {} }];
    if (field) {
      const value = (i: Issue) => i.customFields?.[field.id];
      const groups: Group[] = field.options.map((o) => ({
        key: o.id, label: o.name, icon: <LabelDot color={o.color} />, issues: sorted.filter((i) => value(i) === o.id), defaults: { customFields: { [field.id]: o.id } },
      }));
      const known = new Set(field.options.map((o) => o.id));
      groups.push({ key: 'none', label: `No ${field.name}`, issues: sorted.filter((i) => !known.has(value(i) as string)), defaults: { customFields: { [field.id]: null } } });
      return groups.filter((g) => g.issues.length || g.key !== 'none');
    }
    if (groupBy === 'status') {
      const statuses = teamId
        ? ws.statusesByTeam.get(teamId) ?? []
        : [...ws.statuses].sort((a, b) => CATEGORY_ORDER[a.category] - CATEGORY_ORDER[b.category] || a.position - b.position);
      if (!teamId) {
        // Cross-team: group by status category.
        const cats = ['triage', 'backlog', 'unstarted', 'started', 'blocked', 'completed', 'canceled'] as const;
        const names = { triage: 'Triage', backlog: 'Backlog', unstarted: 'Todo', started: 'In Progress', blocked: 'Blocked', completed: 'Done', canceled: 'Canceled' };
        return cats
          .map((c) => {
            const s = statuses.find((x) => x.category === c);
            return { key: c, label: names[c], icon: <StatusIcon category={c} color={s?.color ?? '#888'} />, issues: sorted.filter((i) => i.statusCategory === c), defaults: {} };
          })
          .filter((g) => g.issues.length);
      }
      // Issues left in a state that is no longer offered still need their group.
      const offered = new Set(statuses.map((s) => s.id));
      const retired = [...new Set(sorted.map((i) => i.statusId))].filter((id) => !offered.has(id)).flatMap((id) => ws.statusById.get(id) ?? []);
      return [...retired, ...statuses].map((s) => ({
        key: s.id,
        label: s.name,
        icon: <StatusIcon category={s.category} color={s.color} />,
        issues: sorted.filter((i) => i.statusId === s.id),
        defaults: offered.has(s.id) ? { statusId: s.id } : {},
      }));
    }
    if (groupBy === 'priority') {
      return PRIORITY_ORDER.map((p: Priority) => ({
        key: String(p), label: PRIORITY_LABEL[p], icon: <PriorityIcon priority={p} />, issues: sorted.filter((i) => i.priority === p), defaults: { priority: p },
      }));
    }
    if (groupBy === 'assignee') {
      const groups: Group[] = ws.members.map((m) => ({
        key: m.userId, label: m.displayName, icon: <Avatar id={m.userId} name={m.displayName} photoURL={m.photoURL} />,
        issues: sorted.filter((i) => i.assigneeIds.includes(m.userId)), defaults: { assigneeIds: [m.userId] },
      }));
      groups.push({ key: 'none', label: 'Unassigned', issues: sorted.filter((i) => !i.assigneeIds.length), defaults: { assigneeIds: [] } });
      return groups.filter((g) => g.issues.length);
    }
    const groups: Group[] = ws.projects.map((p) => ({
      key: p.id, label: p.name, issues: sorted.filter((i) => i.projectId === p.id), defaults: { projectId: p.id },
    }));
    groups.push({ key: 'none', label: 'No project', issues: sorted.filter((i) => !i.projectId), defaults: { projectId: null } });
    return groups.filter((g) => g.issues.length);
  }, [issues, groupBy, order, teamId, ws]);
}

type Row = { type: 'group'; group: Group } | { type: 'issue'; issue: Issue };

export function IssueList({ groups, onCreate }: { groups: Group[]; onCreate?: (defaults: Group['defaults']) => void; showTeamKey?: boolean }) {
  const ws = useWorkspace();
  const navigate = useNavigate();
  const parentRef = useRef<HTMLDivElement>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const focusedIssueId = useUi((s) => s.focusedIssueId);
  const selected = useUi((s) => s.selected);
  const setFocused = useUi((s) => s.setFocused);
  const toggleSelected = useUi((s) => s.toggleSelected);
  const clearSelected = useUi((s) => s.clearSelected);

  const rows = useMemo<Row[]>(() => {
    const out: Row[] = [];
    for (const g of groups) {
      if (!g.issues.length && groups.length > 1) continue; // list hides empty groups (board keeps them as drop targets)
      if (groups.length > 1 || g.key !== 'all') out.push({ type: 'group', group: g });
      if (!collapsed.has(g.key)) for (const i of g.issues) out.push({ type: 'issue', issue: i });
    }
    return out;
  }, [groups, collapsed]);
  const issueRows = useMemo(() => rows.flatMap((r) => (r.type === 'issue' ? [r.issue] : [])), [rows]);

  const virt = useVirtualizer({
    count: rows.length,
    getScrollElement: () => parentRef.current,
    estimateSize: (i) => (rows[i]?.type === 'group' ? 36 : parseInt(getComputedStyle(document.documentElement).getPropertyValue('--row-h')) || 36),
    overscan: 12,
  });

  const focusedIdx = issueRows.findIndex((i) => i.id === focusedIssueId);
  const focused = focusedIdx >= 0 ? issueRows[focusedIdx] : undefined;
  const [openPicker, setOpenPicker] = useState<null | 'status' | 'priority' | 'assignee' | 'label' | 'project'>(null);

  const move = (d: number) => {
    if (!issueRows.length) return;
    const next = Math.max(0, Math.min(issueRows.length - 1, (focusedIdx < 0 ? -1 : focusedIdx) + d));
    const id = issueRows[next]!.id;
    setFocused(id);
    const rowIdx = rows.findIndex((r) => r.type === 'issue' && r.issue.id === id);
    virt.scrollToIndex(rowIdx, { align: 'auto' });
  };
  useShortcut(['j', 'ArrowDown'], () => move(1));
  useShortcut(['k', 'ArrowUp'], () => move(-1));
  useShortcut('Enter', () => focused && navigate(`/${ws.workspace.id}/issue/${focused.identifier}`));
  useShortcut('x', () => focused && toggleSelected(focused.id));
  useShortcut('Escape', () => clearSelected());
  useShortcut('s', () => focused && setOpenPicker('status'));
  useShortcut('p', () => focused && setOpenPicker('priority'));
  useShortcut('a', () => focused && setOpenPicker('assignee'));
  useShortcut('l', () => focused && setOpenPicker('label'));

  useEffect(() => () => setFocused(null), [setFocused]);
  const wsId = ws.workspace.id;
  const openIssue = useCallback((identifier: string) => navigate(`/${wsId}/issue/${identifier}`), [navigate, wsId]);

  return (
    <div ref={parentRef} className="relative h-full overflow-y-auto overscroll-contain">
      <div role="grid" aria-label="Issues" aria-rowcount={issueRows.length} style={{ height: virt.getTotalSize(), position: 'relative' }}>
        {virt.getVirtualItems().map((v) => {
          const row = rows[v.index]!;
          return (
            <div key={v.key} data-index={v.index} ref={virt.measureElement} style={{ position: 'absolute', top: 0, left: 0, right: 0, transform: `translateY(${v.start}px)` }}>
              {row.type === 'group' ? (
                <div role="row" className="sticky top-0 border-b border-border bg-bg-subtle text-sm font-medium">
                <div role="rowheader" className="flex h-9 items-center gap-2 px-4">
                  <button
                    aria-label={collapsed.has(row.group.key) ? 'Expand group' : 'Collapse group'}
                    aria-expanded={!collapsed.has(row.group.key)}
                    onClick={() => setCollapsed((s) => { const n = new Set(s); if (n.has(row.group.key)) n.delete(row.group.key); else n.add(row.group.key); return n; })}
                    className="rounded p-0.5 text-fg-subtle hover:bg-hover"
                  >
                    <ChevronRight size={14} className={cn('transition-transform', !collapsed.has(row.group.key) && 'rotate-90')} />
                  </button>
                  {row.group.icon}
                  <span>{row.group.label}</span>
                  <span className="text-fg-subtle">{row.group.issues.length}</span>
                  {onCreate && (
                    <button onClick={() => onCreate(row.group.defaults)} className="ml-auto rounded p-1 text-fg-subtle hover:bg-hover hover:text-fg" aria-label={`New issue in ${row.group.label}`}>
                      <Plus size={14} />
                    </button>
                  )}
                </div>
                </div>
              ) : (
                <IssueRow
                  issue={row.issue}
                  focused={row.issue.id === focusedIssueId}
                  selected={selected.has(row.issue.id)}
                  openPicker={row.issue.id === focusedIssueId ? openPicker : null}
                  setOpenPicker={setOpenPicker}
                  onFocus={setFocused}
                  onToggle={toggleSelected}
                  onOpen={openIssue}
                />
              )}
            </div>
          );
        })}
      </div>
      <BulkBar issues={issueRows} />
    </div>
  );
}

/** Memoized: only re-renders when its issue, focus/selection, or open picker changes. */
const IssueRow = memo(function IssueRow({ issue, focused, selected, onFocus, onToggle, onOpen, openPicker, setOpenPicker }: {
  issue: Issue; focused: boolean; selected: boolean; onFocus: (id: string) => void; onToggle: (id: string) => void; onOpen: (identifier: string) => void;
  openPicker: string | null; setOpenPicker: (p: null | 'status' | 'priority' | 'assignee' | 'label' | 'project') => void;
}) {
  const ws = useWorkspace();
  const status = ws.statusById.get(issue.statusId);
  const team = ws.teamById.get(issue.teamId);
  const ctl = (k: 'status' | 'priority' | 'assignee' | 'label' | 'project') => ({
    open: openPicker === k ? true : undefined,
    onOpenChange: (o: boolean) => setOpenPicker(o ? k : null),
  });
  return (
    <div
      role="row"
      aria-selected={selected}
      tabIndex={-1}
      onMouseEnter={() => !focused && onFocus(issue.id)}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey) onToggle(issue.id);
        else onOpen(issue.identifier);
      }}
      className={cn(
        'row group flex cursor-default items-center gap-2 border-b border-border/60 pr-4 pl-2 text-base',
        focused && 'bg-hover',
        selected && 'bg-accent-soft',
      )}
    >
      <span role="gridcell" className="flex">
        <input
          type="checkbox"
          checked={selected}
          onChange={() => onToggle(issue.id)}
          onClick={(e) => e.stopPropagation()}
          aria-label={`Select ${issue.identifier}`}
          className={cn('h-3.5 w-3.5 accent-[var(--yg-accent)]', !selected && 'opacity-0 group-hover:opacity-100')}
        />
      </span>
      <div role="gridcell" onClick={(e) => e.stopPropagation()} className="flex items-center">
        <PriorityPicker issue={issue} {...ctl('priority')} />
      </div>
      {team && !ws.singleTeam && (
        <span role="gridcell" className="flex shrink-0" title={team.name}>
          <ProjectIcon project={team} size={16} />
          <span className="sr-only">{team.name}</span>
        </span>
      )}
      <span role="gridcell" className="w-16 shrink-0 truncate font-mono text-sm text-fg-subtle">{issue.identifier}</span>
      <div role="gridcell" onClick={(e) => e.stopPropagation()} className="flex items-center">
        <StatusPicker issue={issue} {...ctl('status')} />
      </div>
      <span role="gridcell" className="flex min-w-0 flex-1 items-center gap-1.5"><span className="truncate" title={issue.title}>{issue.title}</span><GitIssueBadge issue={issue} /><AiBadge issueId={issue.id} /></span>
      <div role="gridcell" onClick={(e) => e.stopPropagation()} className="hidden items-center gap-1 md:flex">
        {issue.labelIds.length > 0 && <LabelPicker issue={issue} compact {...ctl('label')} />}
        {openPicker === 'label' && !issue.labelIds.length && <LabelPicker issue={issue} {...ctl('label')} />}
        <FieldChips issue={issue} />
        <DueDatePicker issue={issue} />
      </div>
      <span role="gridcell" className="hidden w-14 shrink-0 text-right text-xs text-fg-subtle lg:inline" title={new Date(issue.updatedAt).toLocaleString()}>
        {timeAgo(issue.updatedAt)}
      </span>
      <div role="gridcell" onClick={(e) => e.stopPropagation()} className="flex w-8 justify-end">
        <AssigneePicker issue={issue} {...ctl('assignee')} />
      </div>
      {status?.category === 'canceled' && <span role="gridcell" className="sr-only">canceled</span>}
    </div>
  );
});

/** Set custom field values, read-only (edit on the issue page). At most three, in field order. */
function FieldChips({ issue }: { issue: Issue }) {
  const ws = useWorkspace();
  const values = issue.customFields;
  if (!values) return null;
  const chips = ws.fields
    .filter((d) => fieldAppliesTo(d, issue) && values[d.id] != null && values[d.id] !== false)
    .slice(0, 3)
    .map((d) => {
      const v = values[d.id]!;
      const text = d.type === 'select' ? d.options.find((o) => o.id === v)?.name : d.type === 'checkbox' ? d.name : `${d.name}: ${String(v)}`;
      return text ? { id: d.id, text, label: d.type === 'checkbox' ? `${d.name}: yes` : d.type === 'select' ? `${d.name}: ${text}` : text } : null;
    })
    .filter((c) => c !== null);
  return chips.map((c) => (
    <span key={c.id} title={c.label} aria-label={c.label} className="inline-flex h-5 max-w-32 items-center truncate rounded-full border border-border px-1.5 text-xs text-fg-muted">
      {c.text}
    </span>
  ));
}

export function LabelList({ ids }: { ids: string[] }) {
  const ws = useWorkspace();
  return (
    <span className="flex gap-1">
      {ids.map((id) => ws.labelById.get(id)).filter(Boolean).map((l) => (
        <span key={l!.id} className="inline-flex h-5 items-center gap-1 rounded-full border border-border px-1.5 text-xs text-fg-muted">
          <LabelDot color={l!.color} />{l!.name}
        </span>
      ))}
    </span>
  );
}
