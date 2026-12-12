import { useRef, useState, type CSSProperties, type FocusEvent, type MouseEvent, type PointerEvent, type ReactNode } from 'react';
import { Link } from 'react-router';
import { CalendarRange, ChevronDown, ChevronLeft, ChevronRight, Plus } from 'lucide-react';
import { cn, formatDate, today } from '@/lib/utils';
import { Avatar } from '../ui/Avatar';
import { ProjectIcon } from '../ui/ProjectIcon';
import { Button } from '../ui/Button';
import { Dialog } from '../ui/Dialog';
import { EmptyState, Field, inputCls } from '../ui/misc';
import { addDays, DAY_MS, dateTime } from './CalendarDates';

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

interface Window { start: string; days: number; today: string }
type Hover = { ids: string[]; x: number; y: number; above: boolean } | null;
type ShowTip = (ids: string[]) => { onMouseEnter: (e: MouseEvent<HTMLElement>) => void; onFocus: (e: FocusEvent<HTMLElement>) => void; onMouseLeave: () => void; onBlur: () => void };

const dayOffset = (start: string, date: string) => (dateTime(date) - dateTime(start)) / DAY_MS;
const weekStart = (date: string) => addDays(date, -((new Date(dateTime(date)).getUTCDay() + 6) % 7));
const weekLabel = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });
const monthLabel = new Intl.DateTimeFormat(undefined, { month: 'short', timeZone: 'UTC' });

/** A task's dates as a range (one day when only one is set); null when there is nothing to draw. */
function span({ start, end }: Dates) {
  const from = start ?? end;
  const to = end ?? start;
  return from && to && from <= to ? { from, to } : null;
}
const spanText = ({ from, to }: { from: string; to: string }) => {
  if (from === to) return formatDate(from);
  return `${formatDate(from)} – ${formatDate(to)} · ${dayOffset(from, to) + 1} days`;
};

function place(range: Window, from: string, to: string) {
  const a = dayOffset(range.start, from);
  const b = dayOffset(range.start, to);
  if (a >= range.days || b < 0) return null;
  const left = 100 * Math.max(a, 0) / range.days;
  const width = 100 * (Math.min(b, range.days - 1) - Math.max(a, 0) + 1) / range.days;
  return { left, width, startsHere: a >= 0, endsHere: b < range.days };
}

/**
 * Projects and their tasks over time. `combined` puts every project on one shared track, with tasks
 * of identical dates overlapping in one bar; otherwise each task has its own row.
 */
export function Timeline({ projects, tasks, combined, weeks }: { projects: TimelineProject[]; tasks: TimelineTask[]; combined: boolean; weeks: number }) {
  const day = today();
  const [start, setStart] = useState(() => weekStart(day));
  const [closed, setClosed] = useState<string[]>([]);
  const [hover, setHover] = useState<Hover>(null);
  const closing = useRef<number | undefined>(undefined);
  const days = weeks * 7;
  const range = { start, days, today: day };
  const byDay = weeks <= 5;
  const columns = byDay ? days : weeks;
  const jump = (date: string) => setStart(weekStart(date));
  const toggle = (id: string) => setClosed((c) => (c.includes(id) ? c.filter((x) => x !== id) : [...c, id]));

  const hide = () => { window.clearTimeout(closing.current); closing.current = window.setTimeout(() => setHover(null), 150); };
  const keep = () => window.clearTimeout(closing.current);
  const open = (ids: string[], el: HTMLElement) => {
    keep();
    const box = el.getBoundingClientRect();
    const above = box.bottom > window.innerHeight - 220;
    setHover({ ids, above, x: Math.max(8, Math.min(box.left, window.innerWidth - 280)), y: above ? window.innerHeight - box.top + 6 : box.bottom + 6 });
  };
  const tip: ShowTip = (ids) => ({
    onMouseEnter: (e) => open(ids, e.currentTarget), onFocus: (e) => open(ids, e.currentTarget), onMouseLeave: hide, onBlur: hide,
  });

  const todayOffset = dayOffset(start, day);
  const projectById = new Map(projects.map((p) => [p.id, p]));
  const hovered = hover ? tasks.filter((t) => hover.ids.includes(t.id)) : [];
  const grid = 'grid grid-cols-[17rem_minmax(0,1fr)]';

  return (
    <section aria-label="Roadmap" className="flex h-full flex-col">
      <div className="flex min-h-10 shrink-0 flex-wrap items-center gap-1 px-4">
        <CalendarRange size={14} className="mr-1 text-fg-muted" />
        <h2 className="text-sm font-semibold" aria-live="polite">{formatDate(start)} – {formatDate(addDays(start, days - 1))}</h2>
        <div className="ml-auto flex items-center gap-0.5">
          <input aria-label="Jump to date" type="date" value={start} onChange={(e) => { if (e.target.value) jump(e.target.value); }}
            className="mr-1 h-7 rounded-md border bg-bg px-1.5 text-xs text-fg-muted" />
          <Button variant="ghost" size="icon" aria-label="Previous timeline period" onClick={() => setStart(addDays(start, -days))}><ChevronLeft size={15} /></Button>
          <Button variant="ghost" onClick={() => jump(day)}>Today</Button>
          <Button variant="ghost" size="icon" aria-label="Next timeline period" onClick={() => setStart(addDays(start, days))}><ChevronRight size={15} /></Button>
        </div>
      </div>
      {projects.length === 0 ? <EmptyState title="No projects yet" /> : (
        <div className="min-h-0 flex-1 overflow-auto" onScroll={() => setHover(null)}>
          <div className="flex min-h-full min-w-[60rem] flex-col">
            <div className={cn(grid, 'sticky top-0 z-30 border-y bg-bg-subtle text-xs font-medium text-fg-muted')}>
              <div className="sticky left-0 z-20 border-r bg-bg-subtle px-4 py-2">{combined ? 'Active projects' : 'Tasks'}</div>
              <div className="grid" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
                {Array.from({ length: columns }, (_, i) => addDays(start, byDay ? i : i * 7)).map((date) => {
                  const dom = Number(date.slice(8));
                  return (
                    <time key={date} dateTime={date} title={formatDate(date)}
                      className={cn('flex items-center justify-center whitespace-nowrap py-2', byDay ? 'flex-col leading-none' : weeks <= 12 ? 'truncate border-r' : 'justify-start border-r pl-1', date === day && 'font-bold text-accent-text')}>
                      {byDay ? <>{(dom === 1 || date === start) && <span className="mb-0.5 text-[10px] uppercase">{monthLabel.format(dateTime(date))}</span>}{dom}</>
                        : weeks <= 12 ? weekLabel.format(dateTime(date)) : dom <= 7 ? monthLabel.format(dateTime(date)) : ''}
                    </time>
                  );
                })}
              </div>
            </div>

            <div className="relative flex flex-1 flex-col">
              <div aria-hidden className="pointer-events-none absolute inset-y-0 right-0 left-[17rem]">
                {Array.from({ length: columns }, (_, i) => {
                  const weekend = byDay && i % 7 >= 5;
                  return <span key={i} className={cn('absolute inset-y-0 border-r border-border/60', weekend && 'bg-bg-subtle/70')}
                    style={{ left: `${100 * i / columns}%`, width: `${100 / columns}%` }} />;
                })}
                {todayOffset >= 0 && todayOffset < days && <span className="absolute inset-y-0 z-10 w-0.5 bg-fg/60" style={{ left: `${100 * (todayOffset + 0.5) / days}%` }} />}
              </div>

              {combined ? (
                <Combined grid={grid} projects={projects} tasks={tasks} range={range} jump={jump} tip={tip} onDrag={() => setHover(null)} />
              ) : projects.map((project) => {
                const mine = tasks.filter((t) => t.projectId === project.id);
                const shown = !closed.includes(project.id);
                return (
                  <div key={project.id} role="group" aria-label={project.name} className="relative border-b border-border py-2">
                    <div className={grid}>
                      <div className="sticky left-0 z-20 bg-bg px-3">
                        <ProjectCard project={project} fold={{ open: shown, toggle: () => toggle(project.id) }} />
                      </div>
                      <div className="relative self-center"><ProjectBar project={project} range={range} /></div>
                    </div>
                    {shown && mine.map((task) => (
                      <div key={task.id} className={cn(grid, 'group h-9')}>
                        <div className="sticky left-0 z-20 flex min-w-0 items-center gap-1.5 border-r bg-bg pr-2 pl-6 group-hover:bg-panel">
                          {task.icon}
                          <Link to={task.href} title={task.title} className="flex min-w-0 flex-1 items-center gap-1.5 hover:text-accent-text">
                            <span className="shrink-0 font-mono text-xs text-fg-subtle">{task.reference}</span>
                            <span className={cn('truncate text-sm', task.done && 'text-fg-muted line-through')}>{task.title}</span>
                          </Link>
                          {task.onEdit && <Button size="icon" variant="ghost" aria-label={`Edit dates for ${task.reference}`} title="Edit dates"
                            className="opacity-0 focus-visible:opacity-100 group-hover:opacity-100" onClick={task.onEdit}><CalendarRange size={13} /></Button>}
                        </div>
                        <div className="relative min-w-0 group-hover:bg-hover/30" data-timeline-track>
                          <TaskBar tasks={[task]} color={project.color} range={range} jump={jump} tip={tip} onDrag={() => setHover(null)} label="person" />
                        </div>
                      </div>
                    ))}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {hover && hovered.length > 0 && (
        <div role="tooltip" onMouseEnter={keep} onMouseLeave={hide} onFocus={keep} onBlur={hide}
          className="fixed z-50 max-h-72 w-64 overflow-auto rounded-lg border border-border bg-bg p-2.5 text-xs shadow-lg"
          style={{ left: hover.x, [hover.above ? 'bottom' : 'top']: hover.y }}>
          {hovered.map((task) => {
            const dates = span(task);
            return (
              <div key={task.id} className="border-b border-border/60 pb-2 last:border-b-0 last:pb-0 [&+&]:pt-2">
                <div className="flex items-start gap-1">
                  <Link to={task.href} className="min-w-0 flex-1 text-sm font-semibold hover:text-accent-text">{task.title}</Link>
                  {task.onEdit && <button type="button" aria-label={`Edit dates for ${task.reference}`} title="Edit dates" onClick={() => { setHover(null); task.onEdit?.(); }}
                    className="shrink-0 rounded p-0.5 text-fg-muted hover:bg-hover hover:text-fg"><CalendarRange size={13} /></button>}
                </div>
                <dl className="mt-1 grid grid-cols-[4.5rem_minmax(0,1fr)] gap-x-2 gap-y-0.5">
                  <dt className="text-fg-subtle">Timeline</dt><dd>{dates ? spanText(dates) : 'Not scheduled'}</dd>
                  <dt className="text-fg-subtle">Assignee</dt><dd className="truncate">{task.people.map((p) => p.name).join(', ') || 'Unassigned'}</dd>
                  {combined && <><dt className="text-fg-subtle">Project</dt><dd className="truncate">{projectById.get(task.projectId)?.name}</dd></>}
                </dl>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

function ProjectCard({ project, fold }: { project: TimelineProject; fold?: { open: boolean; toggle: () => void } }) {
  return (
    <div className="group flex items-center gap-2 rounded-r-md border-l-4 bg-panel py-1.5 pr-2 pl-3" style={{ borderColor: project.color }}>
      {project.icon && <ProjectIcon project={project} size={24} />}
      <div className="min-w-0 flex-1">
        <Link to={project.href} className="block truncate text-sm font-semibold hover:text-accent-text">{project.name}</Link>
        <p className="text-xs text-fg-muted">{project.total} {project.total === 1 ? 'task' : 'tasks'}</p>
      </div>
      <span className="text-sm font-semibold tabular-nums" title={`${project.done} of ${project.total} tasks completed`}>
        {project.total ? Math.round(100 * project.done / project.total) : 0}%
      </span>
      {project.onEdit && <Button size="icon" variant="ghost" aria-label={`Edit dates for ${project.name}`} title="Edit project dates"
        className="opacity-0 focus-visible:opacity-100 group-hover:opacity-100" onClick={project.onEdit}><CalendarRange size={13} /></Button>}
      {fold && <button type="button" aria-expanded={fold.open} aria-label={`${fold.open ? 'Hide' : 'Show'} ${project.name} tasks`} onClick={fold.toggle}
        className="shrink-0 rounded text-fg-muted hover:bg-hover hover:text-fg">
        {fold.open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
      </button>}
    </div>
  );
}

/** The thin bracket showing a project's own start and target dates. */
function ProjectBar({ project, range }: { project: TimelineProject; range: Window }) {
  const dates = span(project);
  const at = dates && place(range, dates.from, dates.to);
  if (!dates || !at) return <div className="h-4" />;
  const nameBefore = at.left + at.width > 82;
  return (
    <div className="relative h-4">
      <Link to={project.href} title={`${project.name} · ${spanText(dates)}`} aria-label={`${project.name}, ${formatDate(dates.from)} to ${formatDate(dates.to)}`}
        className="absolute top-1 h-2 rounded-sm opacity-70" style={{ left: `${at.left}%`, width: `${at.width}%`, background: project.color }} />
      <span aria-hidden className="absolute top-0 max-w-40 truncate px-1.5 text-[10px] leading-4 text-fg-muted"
        style={nameBefore ? { right: `${100 - at.left}%` } : { left: `${at.left + at.width}%` }}>{project.name}</span>
    </div>
  );
}

function Combined({ grid, projects, tasks, range, jump, tip, onDrag }: {
  grid: string; projects: TimelineProject[]; tasks: TimelineTask[]; range: Window; jump: (date: string) => void; tip: ShowTip; onDrag: () => void;
}) {
  // Tasks with identical dates share one bar; bars whose dates only partly cross go on separate lanes.
  const same = new Map<string, TimelineTask[]>();
  for (const task of tasks) {
    const dates = span(task);
    if (!dates) continue;
    const key = `${dates.from} ${dates.to}`;
    same.set(key, [...(same.get(key) ?? []), task]);
  }
  const lanes: { until: string; bars: TimelineTask[][] }[] = [];
  for (const [key, bar] of [...same].sort(([a], [b]) => a.localeCompare(b))) {
    const [from, to] = key.split(' ') as [string, string];
    if (!place(range, from, to)) continue;
    const lane = lanes.find((l) => l.until < from);
    if (lane) { lane.bars.push(bar); lane.until = to; } else lanes.push({ until: to, bars: [bar] });
  }
  const color = (bar: TimelineTask) => projects.find((p) => p.id === bar.projectId)?.color ?? 'var(--yg-accent)';
  const loose = tasks.filter((t) => !span(t));
  const outside = [...same.values()].flat().filter((t) => !place(range, span(t)!.from, span(t)!.to));

  return (
    <div className={cn(grid, 'relative flex-1')}>
      <div className="sticky left-0 z-20 space-y-2 border-r bg-bg p-3">
        {projects.map((p) => <ProjectCard key={p.id} project={p} />)}
      </div>
      <div className="min-w-0 py-3" data-timeline-track>
        {projects.map((p) => <ProjectBar key={p.id} project={p} range={range} />)}
        <div className="mt-2">
          {lanes.map((lane, i) => (
            <div key={i} className="relative h-9">
              {lane.bars.map((bar) => (
                <TaskBar key={bar[0]!.id} tasks={bar} color={color(bar[0]!)} colors={[...new Set(bar.map(color))]} range={range} jump={jump} tip={tip} onDrag={onDrag} label="title" />
              ))}
            </div>
          ))}
        </div>
        {outside.length > 0 && (
          <button type="button" className="relative mx-3 mt-2 rounded-md bg-bg px-1.5 py-0.5 text-xs text-fg-muted hover:bg-hover"
            onClick={() => jump(span(outside[0]!)!.from)}>{outside.length} {outside.length === 1 ? 'task' : 'tasks'} outside this period</button>
        )}
        {loose.length > 0 && (
          <div className="relative mx-3 mt-3 flex flex-wrap items-center gap-1.5">
            <span className="text-xs text-fg-muted">No dates</span>
            {loose.map((t) => (
              <button key={t.id} type="button" onClick={t.onEdit} disabled={!t.onEdit} aria-label={`Set dates for ${t.reference}`} {...tip([t.id])}
                className="flex max-w-56 items-center gap-1 rounded-md border border-dashed bg-bg px-1.5 py-0.5 text-xs text-fg-muted enabled:hover:bg-hover">
                {t.onEdit && <Plus size={11} className="shrink-0" />}<span className="truncate">{t.title}</span>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/** One bar in a track: a single task, or several with the same dates drawn over each other. */
function TaskBar({ tasks, color, colors = [color], range, jump, tip, onDrag, label }: {
  tasks: TimelineTask[]; color: string; colors?: string[]; range: Window; jump: (date: string) => void; tip: ShowTip; onDrag: () => void;
  /** What the bar says: who has it (rows already name the task) or which task it is. */
  label: 'person' | 'title';
}) {
  const [preview, setPreview] = useState<{ edge: DateEdge; value: string } | null>(null);
  const task = tasks[0]!;
  const many = tasks.length > 1;
  const dates = { start: task.start, end: task.end };
  if (preview) dates[preview.edge] = preview.value;
  const range2 = span(dates);

  if (!range2) {
    if (dates.start && dates.end) return <span className="absolute top-1/2 left-3 -translate-y-1/2 text-xs text-warning">Dates need review</span>;
    return task.onEdit ? (
      <button type="button" aria-label={`Set dates for ${task.reference}`} onClick={task.onEdit}
        className="absolute top-1/2 left-3 -translate-y-1/2 rounded px-1.5 text-xs text-fg-subtle hover:bg-hover hover:text-fg">+ Set dates</button>
    ) : null;
  }
  const at = place(range, range2.from, range2.to);
  if (!at) {
    return (
      <button type="button" className="absolute top-1/2 left-2 -translate-y-1/2 rounded-sm bg-bg px-1.5 py-0.5 text-xs text-fg-muted hover:bg-hover"
        aria-label={`Show scheduled dates for ${task.reference}`} onClick={() => jump(range2.from)}>{spanText(range2)}</button>
    );
  }

  const limitEdge = (edge: DateEdge, value: string) => {
    if (edge === 'start' && task.end && value > task.end) return task.end;
    if (edge === 'end' && task.start && value < task.start) return task.start;
    return value;
  };
  const late = tasks.some((t) => !t.done && t.end && t.end < range.today);
  const wide = at.width >= 12;
  const tint = (c: string) => `color-mix(in srgb, ${c} ${task.done ? 70 : task.active ? 45 : 24}%, transparent)`;
  const background = colors.length > 1
    ? `linear-gradient(180deg, ${colors.map((c, i) => `${tint(c)} ${100 * i / colors.length}% ${100 * (i + 1) / colors.length}%`).join(', ')})`
    : tint(color);
  const people = [...new Map(tasks.flatMap((t) => t.people).map((p) => [p.id, p])).values()];
  const names = task.people.map((p) => p.name).join(', ') || 'Unassigned';
  const text = many ? `${tasks.length} tasks` : label === 'person' ? names : task.title;
  const style: CSSProperties = { left: `${at.left}%`, width: `${at.width}%`, minWidth: 26, background, borderLeft: at.startsHere ? `3px solid ${color}` : undefined };

  return (
    <>
      <div className={cn('absolute top-1 bottom-1 z-[1] flex items-center rounded-sm', task.done && !many && 'opacity-60')} style={style}>
        <Link to={task.href} {...tip(tasks.map((t) => t.id))}
          aria-label={`${tasks.map((t) => `${t.reference} ${t.title}`).join('; ')}, ${formatDate(range2.from)} to ${formatDate(range2.to)}`}
          className="flex h-full min-w-0 flex-1 items-center gap-1.5 overflow-hidden px-1.5 text-xs text-fg">
          <span className="flex shrink-0 -space-x-2">
            {people.slice(0, 3).map((p) => <Avatar key={p.id} id={p.id} name={p.name} photoURL={p.photoURL} size={18} />)}
          </span>
          {wide && <span className="truncate">{text}</span>}
          {many && !wide && <span className="shrink-0 font-semibold">{tasks.length}</span>}
        </Link>
        {!many && task.onResize && (['start', 'end'] as const).map((edge) => {
          const inRange = edge === 'start' ? at.startsHere : at.endsHere;
          if (!inRange) return null;
          return (
            <ResizeHandle key={edge} edge={edge} date={edge === 'start' ? range2.from : range2.to} label={task.reference} range={range} onDrag={onDrag}
              limitDate={(value) => limitEdge(edge, value)}
              onPreview={(value) => setPreview(value === null ? null : { edge, value })}
              onResize={(value) => task.onResize?.(edge, value)} />
          );
        })}
        {late && <span aria-label="Overdue" title="Overdue" className="absolute -top-1.5 -left-1.5 z-10 flex h-3.5 w-3.5 items-center justify-center rounded-sm bg-danger text-[10px] font-bold text-white">!</span>}
      </div>
      {/* In a task's own row there is room to name the assignee beside a short bar. */}
      {!wide && label === 'person' && (
        <span aria-hidden className="pointer-events-none absolute top-1/2 max-w-40 -translate-y-1/2 truncate px-2 text-xs text-fg-muted"
          style={at.left + at.width > 80 ? { right: `${100 - at.left}%` } : { left: `calc(${at.left}% + max(${at.width}%, 26px))` }}>{names}</span>
      )}
    </>
  );
}

function ResizeHandle({ edge, date, label, range, limitDate, onPreview, onResize, onDrag }: {
  edge: DateEdge; date: string; label: string; range: Window; onDrag: () => void;
  limitDate: (value: string) => string; onPreview: (value: string | null) => void; onResize: (value: string) => void;
}) {
  const drag = useRef<{ x: number; dayWidth: number; initial: string; pointerId: number } | null>(null);

  const begin = (event: PointerEvent<HTMLButtonElement>) => {
    const track = event.currentTarget.closest<HTMLElement>('[data-timeline-track]');
    if (event.button !== 0 || !track?.clientWidth) return;
    event.preventDefault();
    onDrag();
    event.currentTarget.focus();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { x: event.clientX, dayWidth: track.clientWidth / range.days, initial: date, pointerId: event.pointerId };
  };

  const dragValue = (event: PointerEvent<HTMLButtonElement>) => {
    const active = drag.current;
    if (!active || active.pointerId !== event.pointerId) return null;
    const delta = Math.round((event.clientX - active.x) / active.dayWidth);
    const offset = dayOffset(range.start, active.initial) + delta;
    return limitDate(addDays(range.start, Math.min(range.days - 1, Math.max(0, offset))));
  };

  const cancel = () => {
    if (!drag.current) return;
    drag.current = null;
    onPreview(null);
  };

  const action = edge === 'start' ? 'start date' : 'end date';
  return (
    <button type="button" className={cn('absolute inset-y-0 z-10 w-1.5 cursor-ew-resize touch-none hover:bg-fg/25 focus-visible:-outline-offset-1',
      edge === 'start' ? 'left-0 rounded-l-sm' : 'right-0 rounded-r-sm')}
      aria-label={`Resize ${action} for ${label}. Use left and right arrows.`}
      title={`${action}: ${formatDate(date)}`}
      onPointerDown={begin}
      onPointerMove={(event) => { const value = dragValue(event); if (value) onPreview(value); }}
      onPointerUp={(event) => {
        const value = dragValue(event);
        if (!value) return;
        if (value !== drag.current?.initial) onResize(value);
        cancel();
      }}
      onPointerCancel={cancel}
      onLostPointerCapture={cancel}
      onKeyDown={(event) => {
        const step = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0;
        if (!step) return;
        event.preventDefault();
        const next = limitDate(addDays(date, step));
        if (next !== date) onResize(next);
      }} />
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
