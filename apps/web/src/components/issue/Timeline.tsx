import { useMemo, useRef, useState, type FocusEvent, type MouseEvent, type ReactNode } from 'react';
import { Link } from 'react-router';
import { CalendarRange, ChevronLeft, ChevronRight, Flag, Plus } from 'lucide-react';
import { cn, formatDate, today } from '@/lib/utils';
import { Avatar } from '../ui/Avatar';
import { ProjectIcon } from '../ui/ProjectIcon';
import { Button } from '../ui/Button';
import { Dialog } from '../ui/Dialog';
import { EmptyState, Field, inputCls } from '../ui/misc';
import { dateTime } from './CalendarDates';
import {
  bucketTasksByDate,
  periodBounds,
  quarterIndex,
  quarterMonths,
  shiftAnchor,
  SUNDAY_WEEKDAYS,
  SUNDAY_WEEKDAYS_SHORT,
  sundayMonthGrid,
  taskSpan,
  weekDates,
  weekOfYear,
  yearMonths,
  type TimelineScale,
} from './TimelineDates';

type Dates = { start: string | null; end: string | null };
type DateEdge = keyof Dates;

export interface TimelinePerson { id: string; name: string; photoURL?: string | null }

export interface TimelineTask extends Dates {
  id: string;
  projectId: string;
  title: string;
  reference: string;
  href: string;
  people: TimelinePerson[];
  icon: ReactNode;
  done: boolean;
  active: boolean;
  onResize?: (edge: DateEdge, value: string) => void;
  onEdit?: () => void;
}

export interface TimelineProject extends Dates {
  id: string;
  name: string;
  color: string;
  icon: string | null;
  href: string;
  /** Tasks finished, out of all that aren't cancelled. */
  done: number;
  total: number;
  onEdit?: () => void;
}

type Hover = { date: string; ids: string[]; x: number; y: number; above: boolean } | null;
type ShowTip = (date: string, ids: string[]) => {
  onMouseEnter: (e: MouseEvent<HTMLElement>) => void;
  onFocus: (e: FocusEvent<HTMLElement>) => void;
  onMouseLeave: () => void;
  onBlur: () => void;
};

const monthLongFmt = new Intl.DateTimeFormat(undefined, { month: 'long', timeZone: 'UTC' });
const monthShortFmt = new Intl.DateTimeFormat(undefined, { month: 'short', timeZone: 'UTC' });
const weekdayLongFmt = new Intl.DateTimeFormat(undefined, { weekday: 'long', timeZone: 'UTC' });
const fullDayFmt = new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

const spanText = ({ from, to }: { from: string; to: string }) => (from === to ? formatDate(from) : `${formatDate(from)} – ${formatDate(to)}`);

export function Timeline({
  projects,
  tasks,
  combined,
  scale,
  onScaleChange,
}: {
  projects: TimelineProject[];
  tasks: TimelineTask[];
  combined: boolean;
  scale: TimelineScale;
  onScaleChange?: (scale: TimelineScale) => void;
}) {
  const day = today();
  const [anchor, setAnchor] = useState(day);
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [hover, setHover] = useState<Hover>(null);
  const closing = useRef<number | undefined>(undefined);

  const visibleProjects = useMemo(
    () => (selectedProjectId && projects.some((p) => p.id === selectedProjectId) ? projects.filter((p) => p.id === selectedProjectId) : projects),
    [projects, selectedProjectId],
  );
  const visibleTasks = useMemo(
    () => (selectedProjectId && projects.some((p) => p.id === selectedProjectId) ? tasks.filter((t) => t.projectId === selectedProjectId) : tasks),
    [tasks, projects, selectedProjectId],
  );

  const projectById = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects]);
  const colorOf = (task: TimelineTask) => projectById.get(task.projectId)?.color ?? 'var(--brainiac-accent)';
  const bounds = useMemo(() => periodBounds(anchor, scale), [anchor, scale]);
  const buckets = useMemo(() => bucketTasksByDate(visibleTasks, bounds.from, bounds.to), [visibleTasks, bounds.from, bounds.to]);

  const milestonesByDate = useMemo(() => {
    const map = new Map<string, { project: TimelineProject; kind: 'start' | 'target' }[]>();
    const add = (date: string | null, project: TimelineProject, kind: 'start' | 'target') => {
      if (!date || date < bounds.from || date > bounds.to) return;
      const list = map.get(date);
      if (list) list.push({ project, kind });
      else map.set(date, [{ project, kind }]);
    };
    for (const p of visibleProjects) {
      add(p.start, p, 'start');
      add(p.end, p, 'target');
    }
    return map;
  }, [visibleProjects, bounds.from, bounds.to]);

  const undated = useMemo(() => visibleTasks.filter((t) => !taskSpan(t)), [visibleTasks]);

  const hide = () => {
    window.clearTimeout(closing.current);
    closing.current = window.setTimeout(() => setHover(null), 160);
  };
  const keep = () => window.clearTimeout(closing.current);
  const open = (date: string, ids: string[], el: HTMLElement) => {
    if (ids.length === 0) return;
    keep();
    const box = el.getBoundingClientRect();
    const above = box.bottom > window.innerHeight - 250;
    setHover({
      date,
      ids,
      above,
      x: Math.max(12, Math.min(box.left, window.innerWidth - 296)),
      y: above ? window.innerHeight - box.top + 8 : box.bottom + 8,
    });
  };
  const tip: ShowTip = (date, ids) => ({
    onMouseEnter: (e) => open(date, ids, e.currentTarget),
    onFocus: (e) => open(date, ids, e.currentTarget),
    onMouseLeave: hide,
    onBlur: hide,
  });

  const openDay = (date: string) => {
    setHover(null);
    setAnchor(date);
    onScaleChange?.('day');
  };
  const openMonth = (yearMonth: string) => {
    setHover(null);
    setAnchor(`${yearMonth}-01`);
    onScaleChange?.('month');
  };

  const year = anchor.slice(0, 4);
  const monthYm = anchor.slice(0, 7);

  const periodHeading = useMemo(() => {
    if (scale === 'day') return fullDayFmt.format(dateTime(anchor));
    if (scale === 'week') return `${formatDate(bounds.from)} – ${formatDate(bounds.to)}`;
    if (scale === 'month') return `${monthLongFmt.format(dateTime(`${monthYm}-01`))} ${year}`;
    if (scale === 'quarter') {
      const q = quarterIndex(anchor) + 1;
      const ms = quarterMonths(anchor);
      return `Q${q} ${year} · ${monthShortFmt.format(dateTime(`${ms[0]}-01`))} – ${monthShortFmt.format(dateTime(`${ms[2]}-01`))}`;
    }
    return year;
  }, [scale, anchor, bounds.from, bounds.to, monthYm, year]);

  const railLabel = useMemo(() => {
    if (scale === 'day') return weekdayLongFmt.format(dateTime(anchor)).toUpperCase();
    if (scale === 'week') return monthLongFmt.format(dateTime(`${bounds.from.slice(0, 7)}-01`)).toUpperCase();
    if (scale === 'month') return monthLongFmt.format(dateTime(`${monthYm}-01`)).toUpperCase();
    if (scale === 'quarter') return `QUARTER ${quarterIndex(anchor) + 1}`;
    return year;
  }, [scale, anchor, bounds.from, monthYm, year]);

  const railSub = useMemo(() => {
    if (scale === 'day') return `${monthShortFmt.format(dateTime(anchor)).toUpperCase()} ${Number(anchor.slice(8))}`;
    if (scale === 'week') return `WEEK ${weekOfYear(bounds.from)}`;
    if (scale === 'quarter') {
      const ms = quarterMonths(anchor);
      return `${monthShortFmt.format(dateTime(`${ms[0]}-01`)).toUpperCase()}–${monthShortFmt.format(dateTime(`${ms[2]}-01`)).toUpperCase()}`;
    }
    return null;
  }, [scale, anchor, bounds.from]);

  const hoveredTasks = useMemo(
    () => (hover ? visibleTasks.filter((t) => hover.ids.includes(t.id)) : []),
    [hover, visibleTasks],
  );

  const singleProject = !combined ? projects[0] : undefined;

  return (
    <section aria-label="Timeline" className="flex h-full min-h-0 flex-col bg-bg">
      {/* Navigation & project context strip */}
      <div className="flex min-h-10 shrink-0 flex-wrap items-center gap-2 border-b border-border bg-panel/60 px-4 py-1.5">
        <CalendarRange size={14} className="shrink-0 text-fg-muted" />
        <h2 className="text-sm font-semibold" aria-live="polite">{periodHeading}</h2>

        {singleProject && (
          <div className="flex items-center gap-2 text-xs text-fg-muted">
            <span className="h-2 w-2 rounded-full" style={{ background: singleProject.color }} />
            <span className="tabular-nums">
              {singleProject.done}/{singleProject.total} done ({singleProject.total ? Math.round((100 * singleProject.done) / singleProject.total) : 0}%)
            </span>
            {(singleProject.start || singleProject.end) && (
              <span className="hidden sm:inline">· {spanText(taskSpan(singleProject) ?? { from: singleProject.start ?? '', to: singleProject.end ?? '' })}</span>
            )}
            {singleProject.onEdit && (
              <Button size="icon" variant="ghost" aria-label={`Edit dates for ${singleProject.name}`} title="Edit project dates" onClick={singleProject.onEdit}>
                <CalendarRange size={13} />
              </Button>
            )}
          </div>
        )}

        <div className="ml-auto flex items-center gap-1">
          <input
            aria-label="Jump to date"
            type="date"
            value={anchor}
            onChange={(e) => { if (e.target.value) setAnchor(e.target.value); }}
            className="h-7 rounded-md border border-border bg-bg px-1.5 text-xs text-fg-muted"
          />
          <Button variant="ghost" size="icon" aria-label={`Previous ${scale}`} onClick={() => setAnchor((a) => shiftAnchor(a, scale, -1))}>
            <ChevronLeft size={15} />
          </Button>
          <Button variant="ghost" onClick={() => setAnchor(day)}>Today</Button>
          <Button variant="ghost" size="icon" aria-label={`Next ${scale}`} onClick={() => setAnchor((a) => shiftAnchor(a, scale, 1))}>
            <ChevronRight size={15} />
          </Button>
        </div>
      </div>

      {/* Workspace project filter & progress legend */}
      {combined && projects.length > 0 && (
        <div className="flex shrink-0 items-center gap-1.5 overflow-x-auto border-b border-border/70 bg-bg-subtle/60 px-4 py-1.5">
          <button
            type="button"
            onClick={() => setSelectedProjectId(null)}
            className={cn(
              'shrink-0 rounded-full border px-2.5 py-0.5 text-xs font-medium transition-colors',
              selectedProjectId === null
                ? 'border-accent/40 bg-accent-soft text-accent-text'
                : 'border-border bg-bg text-fg-muted hover:bg-hover hover:text-fg',
            )}
          >
            All projects ({projects.length})
          </button>
          {projects.map((p) => {
            const active = selectedProjectId === p.id;
            const pct = p.total ? Math.round((100 * p.done) / p.total) : 0;
            return (
              <div
                key={p.id}
                className={cn(
                  'group flex shrink-0 items-center gap-1.5 rounded-full border py-0.5 pr-1.5 pl-2 text-xs transition-colors',
                  active ? 'border-accent/50 bg-accent-soft text-accent-text' : 'border-border bg-bg text-fg-muted hover:bg-hover hover:text-fg',
                )}
              >
                <button
                  type="button"
                  onClick={() => setSelectedProjectId(active ? null : p.id)}
                  className="flex items-center gap-1.5"
                >
                  {p.icon ? <ProjectIcon project={p} size={13} /> : <span className="h-2 w-2 rounded-full" style={{ background: p.color }} />}
                  <span className="max-w-32 truncate font-medium">{p.name}</span>
                  <span className="text-[10.5px] tabular-nums opacity-75">{pct}%</span>
                </button>
                {p.onEdit && (
                  <button
                    type="button"
                    aria-label={`Edit dates for ${p.name}`}
                    title="Edit project dates"
                    onClick={p.onEdit}
                    className="rounded-full p-0.5 opacity-60 hover:bg-hover hover:opacity-100"
                  >
                    <CalendarRange size={11} />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}

      {projects.length === 0 ? (
        <EmptyState title="No projects yet" />
      ) : (
        <div className="min-h-0 flex-1 overflow-auto" onScroll={() => setHover(null)}>
          <div className="flex min-h-full min-w-[46rem]">
            {/* Left vertical period rail */}
            <aside
              aria-hidden
              className="flex w-14 shrink-0 flex-col items-center justify-center gap-3 border-r border-border bg-panel select-none sm:w-16"
            >
              {railSub && (
                <span className="rounded-full bg-accent-soft px-1.5 py-0.5 text-[10px] font-medium text-accent-text capitalize">
                  {railSub.toLowerCase()}
                </span>
              )}
              <span className="rotate-180 text-2xl font-semibold tracking-tight text-fg-muted capitalize [writing-mode:vertical-rl]">
                {railLabel.toLowerCase()}
              </span>
              <span className="h-6 w-0.5 rounded-full bg-accent" />
            </aside>

            {/* Right editorial calendar canvas */}
            <div className="relative flex min-w-0 flex-1 flex-col bg-bg px-4 pt-3 pb-6 sm:px-7 sm:pt-4">
              <div aria-hidden className="mb-1 flex justify-end text-2xl font-semibold tabular-nums leading-none text-fg-subtle select-none">
                {year}
              </div>

              {scale === 'month' && (
                <MonthView
                  yearMonth={monthYm}
                  day={day}
                  buckets={buckets}
                  milestonesByDate={milestonesByDate}
                  projectById={projectById}
                  combined={combined}
                  tip={tip}
                  onOpenDay={openDay}
                />
              )}

              {scale === 'week' && (
                <WeekView
                  anchor={anchor}
                  day={day}
                  buckets={buckets}
                  milestonesByDate={milestonesByDate}
                  projectById={projectById}
                  combined={combined}
                  onOpenDay={openDay}
                />
              )}

              {scale === 'day' && (
                <DayView
                  anchor={anchor}
                  day={day}
                  tasks={buckets.get(anchor) ?? []}
                  milestones={milestonesByDate.get(anchor) ?? []}
                  allTasks={visibleTasks}
                  projectById={projectById}
                  combined={combined}
                  onJump={(d) => setAnchor(d)}
                />
              )}

              {scale === 'quarter' && (
                <QuarterView
                  anchor={anchor}
                  day={day}
                  buckets={buckets}
                  tasks={visibleTasks}
                  projectById={projectById}
                  combined={combined}
                  colorOf={colorOf}
                  tip={tip}
                  onOpenDay={openDay}
                  onOpenMonth={openMonth}
                />
              )}

              {scale === 'year' && (
                <YearView
                  year={Number(year)}
                  day={day}
                  buckets={buckets}
                  colorOf={colorOf}
                  tip={tip}
                  onOpenDay={openDay}
                  onOpenMonth={openMonth}
                />
              )}

              {/* Undated tasks tray */}
              {undated.length > 0 && (
                <div className="mt-6 rounded-lg border border-border bg-panel p-3">
                  <div className="mb-2 flex items-center gap-2 text-xs font-semibold text-fg-muted">
                    <span>Unscheduled tasks</span>
                    <span className="rounded-full bg-hover px-1.5 py-0.5 text-[10.5px] font-medium tabular-nums">{undated.length}</span>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {undated.map((t) => (
                      <div
                        key={t.id}
                        className="flex max-w-64 items-center gap-1.5 rounded-md border border-border bg-bg px-2 py-1 text-xs"
                      >
                        <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: colorOf(t) }} />
                        <Link to={t.href} className="truncate font-medium text-fg hover:text-accent-text">
                          {t.title}
                        </Link>
                        <span className="shrink-0 font-mono text-[10.5px] text-fg-subtle">{t.reference}</span>
                        {t.onEdit && (
                          <button
                            type="button"
                            onClick={t.onEdit}
                            aria-label={`Set dates for ${t.reference}`}
                            title="Set dates"
                            className="ml-0.5 shrink-0 rounded p-0.5 text-fg-muted hover:bg-hover hover:text-fg"
                          >
                            <Plus size={12} />
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Anchored hover / focus popover for multi-task days and mini-calendar cells */}
      {hover && hoveredTasks.length > 0 && (
        <div
          role="tooltip"
          onMouseEnter={keep}
          onMouseLeave={hide}
          onFocus={keep}
          onBlur={hide}
          className="fixed z-50 max-h-80 w-72 overflow-auto rounded-xl border border-border bg-elevated p-3 text-xs shadow-pop"
          style={{ left: hover.x, [hover.above ? 'bottom' : 'top']: hover.y }}
        >
          <div className="mb-2 flex items-center justify-between border-b border-border/70 pb-1.5">
            <span className="font-semibold text-fg">{formatDate(hover.date)}</span>
            <button
              type="button"
              onClick={() => openDay(hover.date)}
              className="text-[11px] font-medium text-accent-text hover:underline"
            >
              Open day
            </button>
          </div>
          {hoveredTasks.map((task) => {
            const dates = taskSpan(task);
            const proj = projectById.get(task.projectId);
            return (
              <div key={task.id} className="border-b border-border/50 py-2 first:pt-0 last:border-b-0 last:pb-0">
                <div className="flex items-start gap-1.5">
                  <span className="mt-0.5 shrink-0">{task.icon}</span>
                  <Link to={task.href} className="min-w-0 flex-1 text-sm font-semibold text-fg hover:text-accent-text">
                    {task.title}
                  </Link>
                  {task.onEdit && (
                    <button
                      type="button"
                      aria-label={`Edit dates for ${task.reference}`}
                      title="Edit dates"
                      onClick={() => { setHover(null); task.onEdit?.(); }}
                      className="shrink-0 rounded p-0.5 text-fg-muted hover:bg-hover hover:text-fg"
                    >
                      <CalendarRange size={13} />
                    </button>
                  )}
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-fg-muted">
                  <span className="font-mono">#{task.reference}</span>
                  {combined && proj && (
                    <span className="inline-flex items-center gap-1">
                      <span className="h-1.5 w-1.5 rounded-full" style={{ background: proj.color }} />
                      {proj.name}
                    </span>
                  )}
                  {dates && <span>· {spanText(dates)}</span>}
                </div>
                {task.people.length > 0 && (
                  <div className="mt-1.5 flex items-center gap-1.5">
                    <span className="flex -space-x-1.5">
                      {task.people.slice(0, 3).map((p) => <Avatar key={p.id} {...p} size={16} />)}
                    </span>
                    <span className="truncate text-[11px] text-fg-muted">{task.people.map((p) => p.name).join(', ')}</span>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

/* ============================================================================
 * MONTH VIEW — Direct match to the reference image's spaced card-tile layout
 * ============================================================================ */
function MonthView({
  yearMonth,
  day,
  buckets,
  milestonesByDate,
  projectById,
  combined,
  tip,
  onOpenDay,
}: {
  yearMonth: string;
  day: string;
  buckets: Map<string, TimelineTask[]>;
  milestonesByDate: Map<string, { project: TimelineProject; kind: 'start' | 'target' }[]>;
  projectById: Map<string, TimelineProject>;
  combined: boolean;
  tip: ShowTip;
  onOpenDay: (date: string) => void;
}) {
  const cells = useMemo(() => sundayMonthGrid(yearMonth), [yearMonth]);

  return (
    <div className="flex flex-1 flex-col">
      {/* Weekday column headers sitting across the baseline of the year watermark */}
      <div className="relative z-10 mb-2 grid grid-cols-7 gap-2 sm:gap-2.5">
        {SUNDAY_WEEKDAYS.map((wd) => (
          <div key={wd} className="px-2.5 text-right text-xs font-medium text-fg-subtle capitalize">
            {wd.toLowerCase()}
          </div>
        ))}
      </div>

      {/* Spaced rounded card tiles */}
      <div className="grid flex-1 auto-rows-[minmax(6.75rem,1fr)] grid-cols-7 gap-2 sm:gap-2.5">
        {cells.map((date, idx) => {
          if (!date) return <div key={`empty-${idx}`} aria-hidden />;
          const dayTasks = buckets.get(date) ?? [];
          const milestones = milestonesByDate.get(date) ?? [];
          const isToday = date === day;
          const hasContent = dayTasks.length > 0 || milestones.length > 0;
          const hasOverdue = dayTasks.some((t) => !t.done && t.end && t.end < day);
          const dom = Number(date.slice(8));
          const shown = dayTasks.slice(0, 2);
          const overflow = dayTasks.length - shown.length;

          return (
            <div
              key={date}
              className={cn(
                'group/tile relative flex min-w-0 flex-col justify-between rounded-lg border p-2 transition-colors',
                isToday
                  ? 'border-accent bg-accent-soft/40'
                  : hasContent
                    ? 'border-border bg-panel hover:border-border-strong'
                    : 'border-border/60 hover:bg-hover/40',
              )}
            >
              {/* Top row: milestone flag (if any) + day number in top-right */}
              <div className="flex items-start justify-between gap-1">
                <div className="flex min-w-0 flex-wrap items-center gap-1">
                  {milestones.map((m) => (
                    <span
                      key={`${m.project.id}-${m.kind}`}
                      title={`${m.project.name} · ${m.kind === 'start' ? 'Start' : 'Target'} date`}
                      className="inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-[10px] font-semibold"
                      style={{
                        background: `color-mix(in srgb, ${m.project.color} 22%, transparent)`,
                        color: 'var(--brainiac-fg)',
                      }}
                    >
                      <Flag size={9} />
                      <span className="max-w-14 truncate">{m.kind === 'start' ? 'Start' : 'Target'}</span>
                    </span>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={() => onOpenDay(date)}
                  title={`Open ${formatDate(date)}`}
                  aria-current={isToday ? 'date' : undefined}
                  className={cn(
                    'ml-auto flex h-5 min-w-5 shrink-0 items-center justify-center rounded-sm px-1 text-xs font-medium tabular-nums transition-colors',
                    isToday ? 'bg-accent text-accent-fg' : hasOverdue ? 'text-danger hover:bg-hover' : hasContent ? 'text-fg hover:bg-hover' : 'text-fg-subtle hover:bg-hover',
                  )}
                >
                  {dom}
                </button>
              </div>

              {/* Lower-left editorial task stack (matches ref image typography) */}
              {dayTasks.length > 0 && (
                <div className="mt-2 space-y-1.5">
                  {shown.map((task) => {
                    const proj = projectById.get(task.projectId);
                    return (
                      <div key={task.id} className="group/task flex items-start gap-1">
                        <Link
                          to={task.href}
                          {...tip(date, [task.id])}
                          className="min-w-0 flex-1 rounded-sm focus-visible:outline-2"
                        >
                          <div
                            className={cn(
                              'text-xs font-medium leading-snug text-fg hover:text-accent-text',
                              shown.length === 1 ? 'line-clamp-2' : 'line-clamp-1',
                              task.done && 'text-fg-muted line-through',
                            )}
                          >
                            {task.title}
                          </div>
                          <div className="flex items-center gap-1 truncate text-[10px] text-fg-muted">
                            <span className="flex shrink-0">{task.icon}</span>
                            <span className="shrink-0 font-mono text-fg-subtle">{task.reference}</span>
                            {combined && proj && <span className="truncate opacity-75">· {proj.name}</span>}
                          </div>
                        </Link>
                      </div>
                    );
                  })}
                  {overflow > 0 && (
                    <button
                      type="button"
                      {...tip(date, dayTasks.map((t) => t.id))}
                      onClick={() => onOpenDay(date)}
                      className="inline-flex rounded px-1 py-0.5 text-[10.5px] font-semibold text-accent-text hover:bg-hover"
                    >
                      +{overflow} more
                    </button>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/* ============================================================================
 * WEEK VIEW — 7-column tall editorial day cards
 * ============================================================================ */
function WeekView({
  anchor,
  day,
  buckets,
  milestonesByDate,
  projectById,
  combined,
  onOpenDay,
}: {
  anchor: string;
  day: string;
  buckets: Map<string, TimelineTask[]>;
  milestonesByDate: Map<string, { project: TimelineProject; kind: 'start' | 'target' }[]>;
  projectById: Map<string, TimelineProject>;
  combined: boolean;
  onOpenDay: (date: string) => void;
}) {
  const days = useMemo(() => weekDates(anchor), [anchor]);

  return (
    <div className="flex flex-1 flex-col">
      <div className="relative z-10 mb-2.5 grid grid-cols-7 gap-2.5 sm:gap-3">
        {days.map((date, i) => {
          const isToday = date === day;
          return (
            <button
              key={date}
              type="button"
              onClick={() => onOpenDay(date)}
              className="flex flex-col items-center rounded-md py-1 transition-colors hover:bg-hover"
            >
              <span className={cn('text-xs font-medium capitalize', isToday ? 'text-accent-text' : 'text-fg-subtle')}>
                {SUNDAY_WEEKDAYS[i]!.toLowerCase()}
              </span>
              <span className={cn('mt-0.5 text-sm font-semibold tabular-nums', isToday ? 'text-accent-text' : 'text-fg')}>
                {Number(date.slice(8))}
              </span>
            </button>
          );
        })}
      </div>

      <div className="grid flex-1 grid-cols-7 gap-2.5 sm:gap-3">
        {days.map((date) => {
          const dayTasks = buckets.get(date) ?? [];
          const milestones = milestonesByDate.get(date) ?? [];
          const isToday = date === day;
          const hasContent = dayTasks.length > 0 || milestones.length > 0;
          return (
            <div
              key={date}
              className={cn(
                'flex min-h-80 min-w-0 flex-col gap-2 rounded-lg p-2.5',
                isToday
                  ? 'border border-accent bg-accent-soft/40'
                  : hasContent
                    ? 'border border-border bg-panel'
                    : 'border border-border/60',
              )}
            >
              {milestones.map((m) => (
                <div
                  key={`${m.project.id}-${m.kind}`}
                  className="flex items-center gap-1 rounded-sm bg-hover px-2 py-1 text-[11px] font-medium"
                  style={{ borderLeft: `2px solid ${m.project.color}` }}
                >
                  <Flag size={11} className="shrink-0" />
                  <span className="truncate">{m.project.name} · {m.kind === 'start' ? 'Start' : 'Target'}</span>
                </div>
              ))}

              {dayTasks.map((task) => {
                const proj = projectById.get(task.projectId);
                const overdue = !task.done && task.end && task.end < day;
                return (
                  <div
                    key={task.id}
                    className={cn(
                      'group/card relative rounded-md border bg-elevated p-2 transition-colors hover:border-border-strong',
                      overdue && 'border-danger/60',
                    )}
                  >
                    <div className="flex items-start gap-1.5">
                      <span className="mt-0.5 shrink-0">{task.icon}</span>
                      <Link
                        to={task.href}
                        className={cn('min-w-0 flex-1 text-xs font-semibold leading-snug text-fg hover:text-accent-text', task.done && 'text-fg-muted line-through')}
                      >
                        {task.title}
                      </Link>
                      {task.onEdit && (
                        <button
                          type="button"
                          aria-label={`Edit dates for ${task.reference}`}
                          title="Edit dates"
                          onClick={task.onEdit}
                          className="shrink-0 rounded p-0.5 text-fg-muted opacity-0 transition-opacity group-hover/card:opacity-100 focus-visible:opacity-100 hover:bg-hover hover:text-fg"
                        >
                          <CalendarRange size={12} />
                        </button>
                      )}
                    </div>
                    <div className="mt-1 flex items-center gap-1.5 text-[10.5px] text-fg-muted">
                      <span className="font-mono">#{task.reference}</span>
                      {combined && proj && <span className="truncate opacity-80">· {proj.name}</span>}
                    </div>
                    {task.people.length > 0 && (
                      <div className="mt-1.5 flex -space-x-1.5">
                        {task.people.slice(0, 3).map((p) => <Avatar key={p.id} {...p} size={16} />)}
                      </div>
                    )}
                  </div>
                );
              })}

              {!hasContent && (
                <span className="m-auto text-[11px] text-fg-subtle">No tasks</span>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/* ============================================================================
 * DAY VIEW — Focused single-day card board
 * ============================================================================ */
function DayView({
  anchor,
  day,
  tasks,
  milestones,
  allTasks,
  projectById,
  combined,
  onJump,
}: {
  anchor: string;
  day: string;
  tasks: TimelineTask[];
  milestones: { project: TimelineProject; kind: 'start' | 'target' }[];
  allTasks: TimelineTask[];
  projectById: Map<string, TimelineProject>;
  combined: boolean;
  onJump: (date: string) => void;
}) {
  const isToday = anchor === day;
  const nearest = useMemo(() => {
    const dated = allTasks.map((t) => taskSpan(t)?.from).filter((d): d is string => !!d).sort();
    return dated.find((d) => d >= anchor) ?? dated.at(-1) ?? null;
  }, [allTasks, anchor]);

  return (
    <div className="flex flex-1 flex-col">
      <div className="relative z-10 mb-4 flex items-center gap-2.5 border-b border-border/70 pb-3">
        <span className="text-xl font-bold text-fg">{fullDayFmt.format(dateTime(anchor))}</span>
        {isToday && (
          <span className="rounded-full bg-accent-soft px-2 py-0.5 text-xs font-semibold text-accent-text">Today</span>
        )}
        <span className="text-xs text-fg-muted tabular-nums">
          {tasks.length} {tasks.length === 1 ? 'task' : 'tasks'}
        </span>
      </div>

      {milestones.length > 0 && (
        <div className="mb-4 flex flex-wrap gap-2">
          {milestones.map((m) => (
            <Link
              key={`${m.project.id}-${m.kind}`}
              to={m.project.href}
              className="inline-flex items-center gap-1.5 rounded-md border border-border bg-panel px-3 py-1.5 text-xs font-medium hover:bg-hover"
            >
              <Flag size={12} style={{ color: m.project.color }} />
              <span>{m.project.name}</span>
              <span className="font-normal text-fg-muted">· {m.kind === 'start' ? 'Project start' : 'Target date'}</span>
            </Link>
          ))}
        </div>
      )}

      {tasks.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center rounded-xl border border-dashed border-border bg-bg-subtle/40 p-10 text-center">
          <p className="text-sm font-medium text-fg">No tasks scheduled for {formatDate(anchor)}</p>
          <p className="mt-1 text-xs text-fg-muted">Use the arrows to browse other days or switch to Week / Month view.</p>
          {nearest && nearest !== anchor && (
            <Button variant="secondary" className="mt-3" onClick={() => onJump(nearest)}>
              Jump to {formatDate(nearest)}
            </Button>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {tasks.map((task) => {
            const proj = projectById.get(task.projectId);
            const dates = taskSpan(task);
            const overdue = !task.done && task.end && task.end < day;
            return (
              <div
                key={task.id}
                className={cn(
                  'flex flex-col justify-between rounded-lg border bg-panel p-4 transition-colors',
                  isToday && !overdue ? 'border-accent/50' : overdue ? 'border-danger/60' : '',
                )}
              >
                <div>
                  <div className="flex items-start gap-2">
                    <span className="mt-0.5 shrink-0">{task.icon}</span>
                    <Link
                      to={task.href}
                      className={cn('min-w-0 flex-1 text-sm font-semibold leading-snug text-fg hover:text-accent-text', task.done && 'text-fg-muted line-through')}
                    >
                      {task.title}
                    </Link>
                    {task.onEdit && (
                      <Button size="icon" variant="ghost" aria-label={`Edit dates for ${task.reference}`} title="Edit dates" onClick={task.onEdit}>
                        <CalendarRange size={13} />
                      </Button>
                    )}
                  </div>
                  <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-fg-muted">
                    <span className="font-mono">#{task.reference}</span>
                    {combined && proj && (
                      <span className="inline-flex items-center gap-1">
                        <span className="h-2 w-2 rounded-full" style={{ background: proj.color }} />
                        {proj.name}
                      </span>
                    )}
                    {dates && <span>· {spanText(dates)}</span>}
                    {overdue && <span className="font-semibold text-danger">· Overdue</span>}
                  </div>
                </div>
                <div className="mt-4 flex items-center justify-between gap-2 border-t border-border/50 pt-2.5">
                  <div className="flex items-center gap-1.5">
                    <span className="flex -space-x-1.5">
                      {task.people.slice(0, 4).map((p) => <Avatar key={p.id} {...p} size={20} />)}
                    </span>
                    <span className="truncate text-xs text-fg-muted">
                      {task.people.map((p) => p.name).join(', ') || 'Unassigned'}
                    </span>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

/* ============================================================================
 * QUARTER VIEW — 3-month editorial calendar spread + monthly task highlights
 * ============================================================================ */
function QuarterView({
  anchor,
  day,
  buckets,
  tasks,
  projectById,
  combined,
  colorOf,
  tip,
  onOpenDay,
  onOpenMonth,
}: {
  anchor: string;
  day: string;
  buckets: Map<string, TimelineTask[]>;
  tasks: TimelineTask[];
  projectById: Map<string, TimelineProject>;
  combined: boolean;
  colorOf: (t: TimelineTask) => string;
  tip: ShowTip;
  onOpenDay: (date: string) => void;
  onOpenMonth: (yearMonth: string) => void;
}) {
  const months = useMemo(() => quarterMonths(anchor), [anchor]);

  return (
    <div className="relative z-10 grid flex-1 grid-cols-1 gap-4 lg:grid-cols-3">
      {months.map((ym) => {
        const monthTasks = tasks.filter((t) => {
          const s = taskSpan(t);
          if (!s) return false;
          const mStart = `${ym}-01`;
          const mEnd = `${ym}-31`;
          return s.from <= mEnd && s.to >= mStart;
        });
        return (
          <div key={ym} className="flex flex-col rounded-lg border border-border bg-panel p-3.5">
            <div className="mb-3 flex items-center justify-between">
              <button
                type="button"
                onClick={() => onOpenMonth(ym)}
                className="text-sm font-semibold text-fg hover:text-accent-text"
              >
                {monthLongFmt.format(dateTime(`${ym}-01`))}
              </button>
              <span className="rounded-full bg-hover px-2 py-0.5 text-[11px] font-medium text-fg-muted tabular-nums">
                {monthTasks.length} {monthTasks.length === 1 ? 'task' : 'tasks'}
              </span>
            </div>

            <MiniMonthGrid yearMonth={ym} day={day} buckets={buckets} colorOf={colorOf} tip={tip} onOpenDay={onOpenDay} />

            {/* Readable task list for the month */}
            <div className="mt-3.5 flex-1 space-y-1.5 border-t border-border/60 pt-3">
              {monthTasks.length === 0 ? (
                <p className="text-xs text-fg-subtle">No scheduled tasks</p>
              ) : (
                <>
                  {monthTasks.slice(0, 6).map((task) => {
                    const dates = taskSpan(task);
                    const proj = projectById.get(task.projectId);
                    return (
                      <Link
                        key={task.id}
                        to={task.href}
                        className="flex items-center gap-2 rounded-md px-1.5 py-1 text-xs transition-colors hover:bg-hover"
                      >
                        <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: colorOf(task) }} />
                        <span className={cn('min-w-0 flex-1 truncate font-medium text-fg', task.done && 'text-fg-muted line-through')}>
                          {task.title}
                        </span>
                        <span className="shrink-0 font-mono text-[10.5px] text-fg-subtle">
                          {combined && proj ? proj.name : `#${task.reference}`}
                        </span>
                        {dates && <span className="shrink-0 text-[10.5px] text-fg-muted tabular-nums">{formatDate(dates.from)}</span>}
                      </Link>
                    );
                  })}
                  {monthTasks.length > 6 && (
                    <button
                      type="button"
                      onClick={() => onOpenMonth(ym)}
                      className="px-1.5 text-xs font-medium text-accent-text hover:underline"
                    >
                      +{monthTasks.length - 6} more in {monthShortFmt.format(dateTime(`${ym}-01`))}
                    </button>
                  )}
                </>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/* ============================================================================
 * YEAR VIEW — 12-month editorial calendar overview
 * ============================================================================ */
function YearView({
  year,
  day,
  buckets,
  colorOf,
  tip,
  onOpenDay,
  onOpenMonth,
}: {
  year: number;
  day: string;
  buckets: Map<string, TimelineTask[]>;
  colorOf: (t: TimelineTask) => string;
  tip: ShowTip;
  onOpenDay: (date: string) => void;
  onOpenMonth: (yearMonth: string) => void;
}) {
  const months = useMemo(() => yearMonths(year), [year]);

  return (
    <div className="relative z-10 grid flex-1 grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
      {months.map((ym) => {
        const taskIds = new Set<string>();
        for (const [date, list] of buckets) {
          if (date.startsWith(ym)) for (const t of list) taskIds.add(t.id);
        }
        const isCurrentMonth = day.startsWith(ym);
        return (
          <div
            key={ym}
            className={cn(
              'rounded-lg border bg-panel p-3 transition-colors',
              isCurrentMonth ? 'border-accent' : 'border-border',
            )}
          >
            <div className="mb-2 flex items-center justify-between">
              <button
                type="button"
                onClick={() => onOpenMonth(ym)}
                className={cn(
                  'text-sm font-semibold hover:text-accent-text',
                  isCurrentMonth ? 'text-accent-text' : 'text-fg',
                )}
              >
                {monthLongFmt.format(dateTime(`${ym}-01`))}
              </button>
              {taskIds.size > 0 && (
                <span className="rounded-full bg-hover px-1.5 py-0.5 text-[10px] font-semibold text-fg-muted tabular-nums">
                  {taskIds.size}
                </span>
              )}
            </div>
            <MiniMonthGrid yearMonth={ym} day={day} buckets={buckets} colorOf={colorOf} tip={tip} onOpenDay={onOpenDay} compact />
          </div>
        );
      })}
    </div>
  );
}

/** Compact Sunday-first month matrix shared by Quarter and Year views. */
function MiniMonthGrid({
  yearMonth,
  day,
  buckets,
  colorOf,
  tip,
  onOpenDay,
  compact = false,
}: {
  yearMonth: string;
  day: string;
  buckets: Map<string, TimelineTask[]>;
  colorOf: (t: TimelineTask) => string;
  tip: ShowTip;
  onOpenDay: (date: string) => void;
  compact?: boolean;
}) {
  const cells = useMemo(() => sundayMonthGrid(yearMonth), [yearMonth]);

  return (
    <div>
      <div className="mb-1 grid grid-cols-7 gap-1">
        {SUNDAY_WEEKDAYS_SHORT.map((wd, idx) => (
          <div key={idx} className="text-center text-[10px] font-medium text-fg-subtle">{wd}</div>
        ))}
      </div>
      <div className="grid grid-cols-7 gap-1">
        {cells.map((date, idx) => {
          if (!date) return <div key={`empty-${idx}`} aria-hidden />;
          const list = buckets.get(date) ?? [];
          const isToday = date === day;
          const hasTasks = list.length > 0;
          const dom = Number(date.slice(8));
          return (
            <button
              key={date}
              type="button"
              onClick={() => onOpenDay(date)}
              {...(hasTasks ? tip(date, list.map((t) => t.id)) : {})}
              aria-label={`${formatDate(date)}${hasTasks ? `, ${list.length} tasks` : ''}`}
              className={cn(
                'flex flex-col items-center justify-center rounded-md tabular-nums transition-colors',
                compact ? 'h-6 text-[11px]' : 'h-8 text-xs',
                isToday
                  ? 'bg-accent font-semibold text-accent-fg'
                  : hasTasks
                    ? 'bg-accent-soft font-medium text-accent-text hover:bg-active'
                    : 'text-fg-muted hover:bg-hover',
              )}
            >
              <span>{dom}</span>
              {!compact && hasTasks && (
                <span className="mt-0.5 flex gap-0.5">
                  {list.slice(0, 3).map((t) => (
                    <span key={t.id} className="h-1 w-1 rounded-full" style={{ background: colorOf(t) }} />
                  ))}
                </span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function ScheduleDatesDialog({ item, endLabel, onClose, onSave }: {
  item: { label: string } & Dates;
  endLabel: string;
  onClose: () => void;
  onSave: (dates: Dates) => Promise<void>;
}) {
  const [start, setStart] = useState(item.start ?? '');
  const [end, setEnd] = useState(item.end ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const invalid = !!start && !!end && start > end;
  const submit = async () => {
    if (busy || invalid) return;
    setBusy(true);
    setError('');
    try {
      await onSave({ start: start || null, end: end || null });
      onClose();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }} title="Edit dates" description={item.label} className="max-w-md">
      <form className="space-y-3 p-4" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Start date"><input type="date" className={inputCls} autoFocus value={start} onChange={(event) => setStart(event.target.value)} /></Field>
          <Field label={endLabel}><input type="date" className={inputCls} min={start || undefined} value={end} onChange={(event) => setEnd(event.target.value)} /></Field>
        </div>
        {invalid && <p className="text-sm text-danger" role="alert">The end date must be on or after the start date.</p>}
        {error && <p className="text-sm text-danger" role="alert">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button disabled={busy} onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" disabled={busy || invalid}>Save dates</Button>
        </div>
      </form>
    </Dialog>
  );
}
