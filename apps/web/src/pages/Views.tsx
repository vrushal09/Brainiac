import { Link, useParams } from 'react-router';
import { Bookmark, CalendarDays, ChartGantt, Columns3, List, Lock, Plus, UsersRound } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { atLeast, type Issue } from '@brainiac/domain';
import { toast } from 'sonner';
import { IssuesView } from '@/components/issue/IssuesView';
import { NewViewDialog } from '@/components/issue/NewViewDialog';
import { Button } from '@/components/ui/Button';
import { EmptyState, ListSkeleton } from '@/components/ui/misc';
import { useProjectIssues, useTeamIssues } from '@/data/issues';
import { setViewShared, useSavedView, useSavedViews, type SavedView } from '@/data/views';
import { useWorkspace } from '@/data/workspace';
import { useProjectScope } from '@/data/project-scope';
import { FavoriteButton } from '@/data/recents';
import type { LiveResult } from '@/hooks/useLive';
import { errorMessage } from '@/lib/api';

const layoutIcons: Record<SavedView['display']['layout'], ReactNode> = {
  list: <List size={15} />, table: <List size={15} />, board: <Columns3 size={15} />,
  calendar: <CalendarDays size={15} />, timeline: <ChartGantt size={15} />,
};

/** Who sees a view. Its owner can switch it; everyone else only reads it. */
function Visibility({ view }: { view: SavedView }) {
  const ws = useWorkspace();
  const label = view.shared ? <><UsersRound size={13} />Shared</> : <><Lock size={13} />Private</>;
  if (view.ownerId !== ws.me.userId || !atLeast(ws.me.role, 'member')) {
    return <span className="flex w-20 shrink-0 items-center justify-end gap-1 text-xs text-fg-muted">{label}</span>;
  }
  const hint = view.shared ? 'Make private (only you)' : 'Share with workspace members';
  return (
    <Button size="sm" variant="ghost" className="shrink-0" title={hint} aria-label={hint}
      onClick={() => {
        setViewShared(ws, view, !view.shared)
          .then(() => toast.success(view.shared ? 'Only you can see this view' : 'Shared with workspace members'))
          .catch((failure: unknown) => toast.error(errorMessage(failure)));
      }}>
      {label}
    </Button>
  );
}

export function ViewsPage() {
  const ws = useWorkspace();
  const { data, loading, error } = useSavedViews(ws);
  const { project, base } = useProjectScope();
  const [creating, setCreating] = useState(false);
  // A view saved from a project belongs to it: listed there, and in the workspace only for people who can see it.
  const views = data.filter((view) => {
    const teams = view.sourceFilter?.teamIds ?? view.filters.teamIds ?? [];
    return project ? teams.includes(project.id) : !teams.length || teams.some((id) => ws.teamById.has(id));
  });
  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex h-11 shrink-0 items-center gap-2 border-b px-4">
        <Bookmark size={16} /><h1 className="font-semibold">Views</h1>
        <span className="text-sm text-fg-subtle">{views.length}</span>
        <Button size="sm" variant="primary" className="ml-auto" onClick={() => setCreating(true)}><Plus size={14} />Create view</Button>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {loading ? <ListSkeleton /> : error ? <EmptyState title="Couldn't load views" body={error.message} />
          : views.length === 0 ? <EmptyState icon={<Bookmark size={24} />} title="No saved views"
            body="Pick your filters and save them as a view."
            action={<Button variant="primary" onClick={() => setCreating(true)}><Plus size={14} />Create view</Button>} />
            : <ul>
              {views.map((view) => {
                const owner = ws.memberById.get(view.ownerId)?.displayName;
                return (
                  <li key={view.id} className="group flex items-center border-b border-border/60 pr-2 transition-colors hover:bg-hover">
                    <Link to={`${base}/view/${view.id}`} className="row flex min-w-0 flex-1 items-center gap-2 pl-4">
                      <span className="text-fg-muted">{layoutIcons[view.display.layout]}</span>
                      <span className="min-w-0 flex-1 truncate font-medium">{view.name}</span>
                      <span className="hidden text-sm text-fg-muted sm:block">{view.ownerId === ws.me.userId ? 'You' : owner}</span>
                    </Link>
                    <Visibility view={view} />
                    <FavoriteButton kind="view" targetId={view.id} label={view.name} />
                  </li>
                );
              })}
            </ul>}
      </div>
      {creating && <NewViewDialog onClose={() => setCreating(false)} />}
    </div>
  );
}

export function ViewPage() {
  const { viewId } = useParams();
  const ws = useWorkspace();
  const { data, loading, error } = useSavedView(ws, viewId);
  if (loading || (data && data.id !== viewId)) return <ListSkeleton />;
  if (error || !data) return <EmptyState title="View unavailable" body="It may be private or no longer exist." />;
  const teams = data.sourceFilter?.teamIds?.length === 1 ? data.sourceFilter.teamIds : data.filters.teamIds;
  return teams?.length === 1 ? <TeamView key={data.id} view={data} teamId={teams[0]!} /> : <WorkspaceView key={data.id} view={data} />;
}

function TeamView({ view, teamId }: { view: SavedView; teamId: string }) {
  const ws = useWorkspace();
  const result = useTeamIssues(ws, teamId);
  if (!ws.teamById.has(teamId)) return <EmptyState title="Project unavailable" body="You need access to the project to see this view’s issues." />;
  return <ViewIssues view={view} result={result} teamId={teamId} />;
}

function WorkspaceView({ view }: { view: SavedView }) {
  const filter = view.sourceFilter;
  const projects = filter?.projectIds?.length ? filter.projectIds : view.filters.projectIds;
  return <ScopedView view={view} projectId={projects?.length === 1 ? projects[0] ?? undefined : undefined} />;
}

function ScopedView({ view, projectId }: { view: SavedView; projectId?: string }) {
  const ws = useWorkspace();
  // An undefined project delegates to the existing workspace-wide useScopedIssues query.
  const result = useProjectIssues(ws, projectId);
  return <ViewIssues view={view} result={result} />;
}

function ViewIssues({ view, result, teamId }: { view: SavedView; result: LiveResult<Issue[]>; teamId?: string }) {
  const ws = useWorkspace();
  const { project } = useProjectScope();
  if (result.error) return <EmptyState title="Couldn't load issues" body={result.error.message} />;
  return <IssuesView title={view.name} icon={<Bookmark size={16} />} issues={project ? result.data.filter((i) => i.teamId === project.id) : result.data} loading={result.loading}
    viewKey={`${ws.workspace.id}.saved.${view.id}${project ? `.${project.id}` : ''}`} teamId={teamId} savedView={view} scopeFilter={view.sourceFilter} actions={<><Visibility view={view} /><FavoriteButton kind="view" targetId={view.id} label={view.name} /></>} />;
}
