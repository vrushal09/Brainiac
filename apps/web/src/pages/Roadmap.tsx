import { useCallback, useRef, useState } from 'react';
import { doc, updateDoc } from '@brainiac/localdb/client';
import { ChartGantt, ChevronDown, ChevronUp } from 'lucide-react';
import { Link } from 'react-router';
import { PRIORITY_LABEL, type Issue, type Team } from '@brainiac/domain';
import { ScheduleDatesDialog, Timeline, type TimelinePerson, type TimelineProject, type TimelineTask } from '@/components/issue/Timeline';
import { TIMELINE_SCALES, type TimelineScale } from '@/components/issue/TimelineDates';
import { usePatchIssue } from '@/components/issue/properties';
import { Avatar } from '@/components/ui/Avatar';
import { PriorityIcon, StatusIcon } from '@/components/ui/icons';
import { EmptyState, ListSkeleton } from '@/components/ui/misc';
import { useWorkspace } from '@/data/workspace';
import { useProjectScope } from '@/data/project-scope';
import { updateIssue, useTeamIssues, useWorkspaceIssues } from '@/data/issues';
import { db } from '@/lib/local';
import { cn, formatDate, today } from '@/lib/utils';

/** Tells projects apart when they share a color (new projects all start with the same one). */
const PALETTE = ['#e9a825', '#3fa7ad', '#38bdf8', '#dd6b62', '#4f8fd0', '#59a86c', '#d56fa6', '#8c8f3f'];
const SCALE_STORAGE_KEY = 'brainiac.roadmap.scale';
const readInitialScale = (): TimelineScale => {
  const saved = localStorage.getItem(SCALE_STORAGE_KEY);
  return TIMELINE_SCALES.some((s) => s.value === saved) ? (saved as TimelineScale) : 'month';
};

/** Tasks and project dates over time: every project of the workspace, or the one whose menu you're in. */
export function RoadmapPage() {
  const { project } = useProjectScope();
  return project ? <ProjectRoadmap project={project} /> : <WorkspaceRoadmap />;
}

function ProjectRoadmap({ project }: { project: Team }) {
  const ws = useWorkspace();
  const issues = useTeamIssues(ws, project.id);
  return <Roadmap projects={[project]} combined={false} {...issues} />;
}

function WorkspaceRoadmap() {
  const ws = useWorkspace();
  const issues = useWorkspaceIssues(ws);
  return <Roadmap projects={ws.teams} combined {...issues} />;
}

/** Dated tasks first, earliest first. */
const byDate = (a: Issue, b: Issue) => (a.startDate ?? a.dueDate ?? '9999').localeCompare(b.startDate ?? b.dueDate ?? '9999') || a.number - b.number;

/** Ctrl + scroll steps through the scale levels. A native listener: React's can't stop the page itself from zooming. */
function useCtrlScrollZoom(setScale: (update: (scale: TimelineScale) => TimelineScale) => void) {
  const scrolled = useRef(0);
  return useCallback((element: HTMLDivElement | null) => {
    if (!element) return;
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      // Trackpads send many small steps; one level per notch's worth.
      scrolled.current += event.deltaY;
      if (Math.abs(scrolled.current) < 50) return;
      const step = Math.sign(scrolled.current);
      scrolled.current = 0;
      setScale((current) => {
        const index = TIMELINE_SCALES.findIndex((s) => s.value === current);
        const next = TIMELINE_SCALES[Math.min(TIMELINE_SCALES.length - 1, Math.max(0, index + step))]!.value;
        localStorage.setItem(SCALE_STORAGE_KEY, next);
        return next;
      });
    };
    element.addEventListener('wheel', onWheel, { passive: false });
    return () => element.removeEventListener('wheel', onWheel);
  }, [setScale]);
}

function Roadmap({ projects, combined, data, loading, error }: { projects: Team[]; combined: boolean; data: Issue[]; loading: boolean; error: Error | null }) {
  const ws = useWorkspace();
  const patch = usePatchIssue();
  const [scale, setScaleState] = useState<TimelineScale>(readInitialScale);
  const setScale = useCallback((next: TimelineScale) => {
    localStorage.setItem(SCALE_STORAGE_KEY, next);
    setScaleState(next);
  }, []);
  const zoomArea = useCtrlScrollZoom(setScaleState);
  const [hideDone, setHideDone] = useState(false);
  const [assignee, setAssignee] = useState('');
  const [urgentOpen, setUrgentOpen] = useState(() => localStorage.getItem('brainiac.roadmap.urgent') !== 'closed');
  const toggleUrgent = () => {
    localStorage.setItem('brainiac.roadmap.urgent', urgentOpen ? 'closed' : 'open');
    setUrgentOpen(!urgentOpen);
  };
  const [editingProject, setEditingProject] = useState<string>();
  const [editingIssue, setEditingIssue] = useState<string>();
  const project = projects.find((p) => p.id === editingProject);
  const issue = data.find((i) => i.id === editingIssue);

  const color = (p: Team) => (ws.teams.some((t) => t.id !== p.id && t.color === p.color)
    ? PALETTE[Math.max(0, ws.teams.findIndex((t) => t.id === p.id)) % PALETTE.length]!
    : p.color);
  const people = (i: Issue): TimelinePerson[] => i.assigneeIds.map((id) => {
    const m = ws.memberById.get(id);
    return { id, name: m?.displayName ?? 'Former member', photoURL: m?.photoURL };
  });
  const live = data.filter((i) => i.statusCategory !== 'canceled' && projects.some((p) => p.id === i.teamId));
  const shown = live.filter((i) => (!hideDone || i.statusCategory !== 'completed') && (!assignee || i.assigneeIds.includes(assignee))).sort(byDate);

  const rows: TimelineProject[] = projects.map((p) => {
    const mine = live.filter((i) => i.teamId === p.id);
    return {
      id: p.id, name: p.name, color: color(p), icon: p.icon, href: `/${ws.workspace.id}/team/${p.id}`,
      start: p.startDate ?? null, end: p.targetDate ?? null,
      done: mine.filter((i) => i.statusCategory === 'completed').length, total: mine.length,
      onEdit: ws.can('teams.manage') ? () => setEditingProject(p.id) : undefined,
    };
  });
  const tasks: TimelineTask[] = shown.map((i) => ({
    id: i.id, projectId: i.teamId, title: i.title, reference: i.identifier, start: i.startDate, end: i.dueDate,
    href: `/${ws.workspace.id}/issue/${i.identifier}`, people: people(i),
    icon: <StatusIcon category={i.statusCategory} color={ws.statusById.get(i.statusId)?.color ?? 'var(--brainiac-fg-muted)'} />,
    done: i.statusCategory === 'completed', active: i.statusCategory === 'started',
    onEdit: ws.can('issues.update') ? () => setEditingIssue(i.id) : undefined,
    onResize: ws.can('issues.update') ? (edge, value) => patch(i, edge === 'start' ? { startDate: value } : { dueDate: value }) : undefined,
  }));

  const day = today();
  const rank = (i: Issue) => i.priority || 5; // 0 is "no priority": least urgent
  const urgent = shown.filter((i) => i.statusCategory !== 'completed' && (i.priority === 1 || i.priority === 2 || (i.dueDate && i.dueDate < day)))
    .sort((a, b) => rank(a) - rank(b) || (a.dueDate ?? '9999').localeCompare(b.dueDate ?? '9999')).slice(0, 8);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex min-h-11 shrink-0 flex-wrap items-center gap-3 border-b border-border px-4">
        <ChartGantt size={16} /><h1 className="font-semibold">Roadmap</h1>
        <select aria-label="Filter by assignee" value={assignee} onChange={(e) => setAssignee(e.target.value)}
          className="ml-auto h-7 rounded-md border border-border bg-bg px-1.5 text-sm text-fg-muted">
          <option value="">Everyone</option>
          {ws.members.map((m) => <option key={m.userId} value={m.userId}>{m.displayName}</option>)}
        </select>
        <label className="flex items-center gap-1.5 text-sm text-fg-muted">
          <input type="checkbox" checked={hideDone} onChange={(e) => setHideDone(e.target.checked)} className="accent-[var(--brainiac-accent)]" />Hide completed
        </label>
        <div className="flex rounded-md border border-border p-0.5" role="group" aria-label="Timeline scale" title="Ctrl + scroll on the timeline to change scale">
          {TIMELINE_SCALES.map((s) => (
            <button key={s.value} type="button" aria-pressed={scale === s.value} onClick={() => setScale(s.value)}
              className={cn('rounded px-2 py-0.5 text-xs', scale === s.value ? 'bg-active font-medium text-fg' : 'text-fg-muted hover:bg-hover')}>{s.label}</button>
          ))}
        </div>
      </header>
      <div ref={zoomArea} className="min-h-0 flex-1">
        {error ? <EmptyState title="Couldn't load tasks" body={error.message} />
          : loading ? <ListSkeleton />
            : <Timeline projects={rows} tasks={tasks} combined={combined} scale={scale} onScaleChange={setScale} />}
      </div>
      {!loading && urgent.length > 0 && (
        <section aria-label="Most urgent tasks" className="shrink-0 border-t border-border bg-bg">
          <h2>
            <button type="button" aria-expanded={urgentOpen} onClick={toggleUrgent} title={urgentOpen ? 'Collapse' : 'Expand'}
              className="relative flex h-9 w-full items-center gap-2 px-4 text-sm font-semibold hover:bg-hover">
              <span aria-hidden className="absolute top-1 left-1/2 h-1 w-10 -translate-x-1/2 rounded-full bg-border" />
              Most urgent tasks<span className="font-normal text-fg-subtle">{urgent.length}</span>
              {urgentOpen ? <ChevronDown size={16} className="ml-auto text-fg-muted" /> : <ChevronUp size={16} className="ml-auto text-fg-muted" />}
            </button>
          </h2>
          {urgentOpen && <ul className="flex gap-3 overflow-x-auto px-4 pb-3">
              {urgent.map((i) => {
                const team = projects.find((p) => p.id === i.teamId)!;
                return (
                  <li key={i.id} className="w-56 shrink-0">
                    <Link to={`/${ws.workspace.id}/issue/${i.identifier}`} className="flex h-full flex-col gap-2 rounded-lg border border-border p-3 hover:bg-hover">
                      <span className="flex items-start gap-2 text-sm">
                        <span aria-hidden className="mt-1 h-2.5 w-2.5 shrink-0 rounded-sm" style={{ background: color(team) }} />
                        <span className="line-clamp-2">{i.title}</span>
                      </span>
                      <span className="text-xs text-fg-muted">{combined ? team.name : i.identifier}
                        {i.dueDate && <span className={cn(i.dueDate < day && 'text-danger')}> · due {formatDate(i.dueDate)}</span>}</span>
                      <span className="mt-auto flex items-center gap-1.5 text-xs text-fg-muted">
                        <PriorityIcon priority={i.priority} />{PRIORITY_LABEL[i.priority]}
                        <span className="ml-auto flex -space-x-1.5">{people(i).slice(0, 3).map((p) => <Avatar key={p.id} {...p} size={20} />)}</span>
                      </span>
                    </Link>
                  </li>
                );
              })}
          </ul>}
        </section>
      )}
      {project && <ScheduleDatesDialog item={{ label: project.name, start: project.startDate ?? null, end: project.targetDate ?? null }} endLabel="Target date"
        onClose={() => setEditingProject(undefined)} onSave={({ start, end }) =>
          updateDoc(doc(db, `workspaces/${ws.workspace.id}/teams/${project.id}`), { startDate: start, targetDate: end, updatedAt: Date.now() })} />}
      {issue && <ScheduleDatesDialog item={{ label: issue.title, start: issue.startDate, end: issue.dueDate }} endLabel="Due date"
        onClose={() => setEditingIssue(undefined)} onSave={({ start, end }) => updateIssue(ws, issue, { startDate: start, dueDate: end })} />}
    </div>
  );
}
