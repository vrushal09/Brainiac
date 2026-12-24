import { useMemo, useState } from 'react';
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  MeasuringStrategy,
  PointerSensor,
  closestCorners,
  defaultDropAnimationSideEffects,
  pointerWithin,
  useDroppable,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
  type DropAnimation,
} from '@dnd-kit/core';
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { GripVertical, Plus } from 'lucide-react';
import { Link, useNavigate } from 'react-router';
import { toast } from 'sonner';
import { keyBetween, type Issue } from '@brainiac/domain';
import { useWorkspace } from '@/data/workspace';
import { updateIssue } from '@/data/issues';
import { errorMessage } from '@/lib/api';
import { cn } from '@/lib/utils';
import type { Group } from './IssueList';
import { GitIssueBadge } from './GitIssueBadge';
import { AiBadge } from '../agents/AiBadge';
import { ProjectIcon } from '../ui/ProjectIcon';
import { AssigneePicker, DueDatePicker, LabelPicker, PriorityPicker } from './properties';

const VISIBLE = 300;

const dropAnimation: DropAnimation = {
  duration: 220,
  easing: 'cubic-bezier(0.2, 0.9, 0.3, 1.1)',
  sideEffects: defaultDropAnimationSideEffects({ styles: { active: { opacity: '0.35' } } }),
};

// Prefer the column/card under the pointer; fall back to the nearest corners (keyboard drags, gaps).
const collision: CollisionDetection = (args) => {
  const hits = pointerWithin(args);
  return hits.length ? hits : closestCorners(args);
};

/**
 * Kanban board. While dragging, the card moves between columns live (multi-container sortable), so the drop
 * target is always visible. Dropping applies the column's defaults (status/priority/assignee/project); position
 * is persisted via fractional `sortOrder` (manual order). Keyboard accessible via dnd-kit KeyboardSensor
 * (space to lift, arrows, space to drop).
 */
export function IssueBoard({ groups, onCreate, manualOrder }: { groups: Group[]; onCreate?: (d: Group['defaults']) => void; manualOrder: boolean }) {
  const ws = useWorkspace();
  const [active, setActive] = useState<Issue | null>(null);
  /** Column → issue ids while a drag is in progress; null otherwise (render straight from `groups`). */
  const [drag, setDrag] = useState<Record<string, string[]> | null>(null);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const byId = useMemo(() => new Map(groups.flatMap((g) => g.issues.map((i) => [i.id, i] as const))), [groups]);
  const columns = drag ?? Object.fromEntries(groups.map((g) => [g.key, g.issues.slice(0, VISIBLE).map((i) => i.id)]));
  const containerOf = (cols: Record<string, string[]>, id: string) => (id in cols ? id : Object.keys(cols).find((k) => cols[k]!.includes(id)));

  const onDragStart = (e: DragStartEvent) => {
    setActive(byId.get(String(e.active.id)) ?? null);
    setDrag(Object.fromEntries(groups.map((g) => [g.key, g.issues.slice(0, VISIBLE).map((i) => i.id)])));
  };

  const onDragOver = ({ active: a, over }: DragOverEvent) => {
    if (!over) return;
    setDrag((cols) => {
      if (!cols) return cols;
      const id = String(a.id);
      const from = containerOf(cols, id);
      const to = containerOf(cols, String(over.id));
      if (!from || !to || from === to) return cols;
      const target = cols[to]!.filter((x) => x !== id);
      const overIdx = target.indexOf(String(over.id));
      // Dropping on a card: land below it when the pointer is past its middle; on the column: go last.
      const below = over.rect && a.rect.current.translated ? a.rect.current.translated.top > over.rect.top + over.rect.height / 2 : false;
      const at = overIdx < 0 ? target.length : overIdx + (below ? 1 : 0);
      return { ...cols, [from]: cols[from]!.filter((x) => x !== id), [to]: [...target.slice(0, at), id, ...target.slice(at)] };
    });
  };

  const onDragEnd = async ({ active: a, over }: DragEndEvent) => {
    const cols = drag;
    setActive(null);
    const id = String(a.id);
    const issue = byId.get(id);
    if (!issue || !over || !cols) { setDrag(null); return; }
    const to = containerOf(cols, String(over.id)) ?? containerOf(cols, id);
    const target = groups.find((g) => g.key === to);
    if (!to || !target) { setDrag(null); return; }
    let list = cols[to]!;
    const oldIdx = list.indexOf(id);
    const newIdx = list.indexOf(String(over.id));
    if (oldIdx >= 0 && newIdx >= 0 && oldIdx !== newIdx) list = arrayMove(list, oldIdx, newIdx);
    // Keep the dragged layout on screen until the write's local snapshot re-renders the board.
    setDrag({ ...cols, [to]: list });

    const patch: Record<string, unknown> = {};
    const source = groups.find((g) => g.issues.some((i) => i.id === id));
    if (source?.key !== target.key) {
      const { customFields, ...rest } = target.defaults;
      Object.assign(patch, rest);
      if (customFields) {
        const merged: Record<string, unknown> = { ...issue.customFields };
        for (const [k, v] of Object.entries(customFields)) if (v === null) delete merged[k]; else merged[k] = v;
        patch.customFields = merged;
      }
    }
    if (manualOrder) {
      const idx = list.indexOf(id);
      const before = idx > 0 ? byId.get(list[idx - 1]!)?.sortOrder ?? null : null;
      const after = idx >= 0 && idx < list.length - 1 ? byId.get(list[idx + 1]!)?.sortOrder ?? null : null;
      const unchanged = source?.key === target.key && source.issues.findIndex((i) => i.id === id) === idx;
      if (!unchanged) {
        try {
          patch.sortOrder = before && after && before >= after ? keyBetween(before, null) : keyBetween(before, after);
        } catch {
          patch.sortOrder = keyBetween(byId.get(list[list.length - 1]!)?.sortOrder ?? null, null);
        }
      }
    }
    if (!Object.keys(patch).length) { setDrag(null); return; }
    const write = updateIssue(ws, issue, patch);
    // The change stream delivers the write; release the drag layout on the next frame.
    requestAnimationFrame(() => setDrag(null));
    try {
      await write;
    } catch (err) {
      setDrag(null);
      toast.error(`Couldn't move ${issue.identifier}: ${errorMessage(err)}`);
    }
  };

  const overKey = active && drag ? containerOf(drag, active.id) : undefined;
  return (
    <DndContext
      sensors={sensors} collisionDetection={collision} measuring={{ droppable: { strategy: MeasuringStrategy.Always } }}
      onDragStart={onDragStart} onDragOver={onDragOver} onDragEnd={onDragEnd}
      onDragCancel={() => { setActive(null); setDrag(null); }}
    >
      <div className={cn('relative flex h-full gap-3 overflow-x-auto overscroll-contain p-3', active && 'cursor-grabbing select-none')}>
        {groups.map((g) => (
          <Column key={g.key} group={g} ids={columns[g.key] ?? []} byId={byId} onCreate={onCreate} highlight={!!active && overKey === g.key} />
        ))}
      </div>
      <DragOverlay dropAnimation={dropAnimation}>{active ? <Card issue={active} overlay /> : null}</DragOverlay>
      <span className="sr-only" aria-live="polite">{active ? `Moving ${active.identifier}` : ''}</span>
    </DndContext>
  );
}

function Column({ group, ids, byId, onCreate, highlight }: { group: Group; ids: string[]; byId: Map<string, Issue>; onCreate?: (d: Group['defaults']) => void; highlight: boolean }) {
  const { setNodeRef } = useDroppable({ id: group.key });
  const issues = ids.map((id) => byId.get(id)).filter((i): i is Issue => !!i);
  const count = issues.length + Math.max(0, group.issues.length - VISIBLE);
  return (
    <section aria-label={group.label} className={cn(
      'flex w-72 shrink-0 flex-col rounded-lg bg-bg-subtle ring-1 ring-transparent transition-[box-shadow,background-color] duration-200',
      highlight && 'bg-accent-soft/40 ring-accent/30',
    )}>
      <header className="flex h-10 items-center gap-2 px-3 text-sm font-medium">
        {group.icon}
        <span className="truncate">{group.label}</span>
        <span className="text-fg-subtle tabular-nums">{count}</span>
        {onCreate && (
          <button onClick={() => onCreate(group.defaults)} className="ml-auto rounded p-1 text-fg-subtle transition-colors hover:bg-hover hover:text-fg" aria-label={`New issue in ${group.label}`}>
            <Plus size={14} />
          </button>
        )}
      </header>
      <SortableContext items={ids} strategy={verticalListSortingStrategy}>
        <div ref={setNodeRef} className="relative flex min-h-16 flex-1 flex-col gap-1.5 overflow-y-auto overscroll-contain px-2 pb-2">
          {issues.map((i) => <SortableCard key={i.id} issue={i} />)}
          {issues.length === 0 && (
            <div className={cn('flex h-16 items-center justify-center rounded-md border border-dashed border-border text-xs text-fg-subtle transition-colors', highlight && 'border-accent/50 text-accent-text')}>
              {highlight ? 'Drop here' : 'No issues'}
            </div>
          )}
          {group.issues.length > VISIBLE && <p className="px-2 py-1 text-xs text-fg-subtle">+{group.issues.length - VISIBLE} more — use list view or filters</p>}
        </div>
      </SortableContext>
    </section>
  );
}

/**
 * Mouse/touch drag starts anywhere on the card; keyboard drag uses the card's Move handle, so the
 * card itself isn't an interactive control wrapping other controls (WCAG nested-interactive).
 */
function SortableCard({ issue }: { issue: Issue }) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id: issue.id });
  const handle = (
    <button
      ref={setActivatorNodeRef}
      {...attributes}
      onKeyDown={listeners?.onKeyDown as React.KeyboardEventHandler | undefined}
      aria-roledescription="Draggable issue"
      aria-label={`Move ${issue.identifier}`}
      className="-ml-1 rounded p-0.5 text-fg-subtle opacity-0 group-hover:opacity-100 hover:bg-hover focus-visible:opacity-100"
    >
      <GripVertical size={12} />
    </button>
  );
  return (
    <div
      ref={setNodeRef}
      style={{ transform: transform ? `translate3d(${transform.x}px, ${transform.y}px, 0)` : undefined, transition }}
      className={cn('touch-manipulation', isDragging && 'drop-slot')}
      onPointerDown={listeners?.onPointerDown as React.PointerEventHandler | undefined}
    >
      <Card issue={issue} handle={handle} />
    </div>
  );
}

function Card({ issue, overlay, handle }: { issue: Issue; overlay?: boolean; handle?: React.ReactNode }) {
  const ws = useWorkspace();
  const navigate = useNavigate();
  const team = ws.teamById.get(issue.teamId);
  return (
    <article
      onClick={() => navigate(`/${ws.workspace.id}/issue/${issue.identifier}`)}
      className={cn(
        'group cursor-default rounded-md border border-border bg-elevated p-2.5 text-base shadow-[0_1px_1px_rgb(0_0_0/0.03)] transition-[border-color,box-shadow,translate] duration-150 hover:-translate-y-0.5 hover:border-accent/50 hover:shadow-[0_2px_6px_-2px_rgb(0_0_0/0.12)]',
        overlay && 'brainiac-lift cursor-grabbing border-border-strong shadow-lift',
      )}
    >
      <div className="mb-1 flex items-center justify-between">
        <span className="flex items-center gap-0.5 font-mono text-xs text-fg-subtle">{handle}{team && !ws.singleTeam && (
            <span className="mr-1 flex shrink-0" title={team.name}><ProjectIcon project={team} size={14} /><span className="sr-only">{team.name}</span></span>
          )}{issue.identifier}<GitIssueBadge issue={issue} size={12} /><AiBadge issueId={issue.id} size={12} /></span>
        <div onClick={(e) => e.stopPropagation()} onPointerDown={(e) => e.stopPropagation()}>
          <AssigneePicker issue={issue} />
        </div>
      </div>
      <p className="mb-2 line-clamp-3 leading-snug">
        <Link to={`/${ws.workspace.id}/issue/${issue.identifier}`} onClick={(e) => e.stopPropagation()} className="outline-none focus-visible:underline">{issue.title}</Link>
      </p>
      <div className="flex flex-wrap items-center gap-1" onClick={(e) => e.stopPropagation()} onPointerDown={(e) => e.stopPropagation()}>
        <PriorityPicker issue={issue} />
        {issue.labelIds.length > 0 && <LabelPicker issue={issue} compact />}
        <DueDatePicker issue={issue} />
      </div>
    </article>
  );
}
