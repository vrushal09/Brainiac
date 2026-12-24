import { Link, NavLink, Outlet, useLocation, useParams } from 'react-router';
import { ArrowLeft, Bookmark, CalendarClock, ChartGantt, FileText, LayoutList, Settings, UsersRound, Workflow } from 'lucide-react';
import { RepoGate } from '@/components/agents/RepoGate';
import { WorkCount } from '@/components/agents/WorkCount';
import { useWorkspace } from '@/data/workspace';
import { ProjectIcon } from '@/components/ui/ProjectIcon';
import { EmptyState } from '@/components/ui/misc';
import { cn } from '@/lib/utils';

const PAGES = [
  { path: '', label: 'Issues', icon: LayoutList },
  { path: 'roadmap', label: 'Roadmap', icon: ChartGantt },
  { path: 'views', label: 'Views', icon: Bookmark },
  { path: 'docs', label: 'Documents', icon: FileText },
  { path: 'automations', label: 'Automations', icon: Workflow },
  { path: 'workflows', label: 'Workflows', icon: CalendarClock },
  { path: 'people', label: 'People', icon: UsersRound },
  { path: 'settings', label: 'Settings', icon: Settings },
];

/** A project opens beside the workspace sidebar, with its own menu (a tab strip on small screens). Chat stays in the workspace Inbox. */
export function ProjectLayout() {
  const { teamId = '', workspaceId } = useParams();
  const ws = useWorkspace();
  const { pathname } = useLocation();
  const project = ws.teamById.get(teamId);
  if (!project) return <EmptyState title="Project not found" body="It may be private or archived." />;
  const base = `/${workspaceId}/team/${project.id}`;
  return (
    <div className="flex min-h-0 flex-1 flex-col md:flex-row">
      <nav aria-label="Project" className="flex shrink-0 gap-0.5 overflow-x-auto border-b border-border bg-panel p-2 md:w-48 md:flex-col md:border-r md:border-b-0">
        <Link to={`/${workspaceId}/projects`} className="flex h-7 shrink-0 items-center gap-2 rounded-md px-2 text-sm text-fg-muted hover:bg-hover hover:text-fg md:mb-1">
          <ArrowLeft size={14} />All projects
        </Link>
        <div className="hidden items-center gap-2 px-2 pb-2 font-semibold md:flex">
          <ProjectIcon project={project} /><span className="truncate">{project.name}</span>
        </div>
        {PAGES.map(({ path, label, icon: Icon }) => (
          <NavLink
            key={label} data-tour={`project-${path || 'issues'}`} to={path ? `${base}/${path}` : base} end={!path}
            className={({ isActive }) => cn('flex h-7 shrink-0 items-center gap-2 rounded-md px-2 text-sm hover:bg-hover', isActive || (path === 'views' && pathname.startsWith(`${base}/view/`)) ? 'bg-hover font-medium text-fg' : 'text-fg-muted')}
          >
            <Icon size={14} />{label}
            {path === 'automations' && <WorkCount teamId={project.id} />}
          </NavLink>
        ))}
      </nav>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <RepoGate teamId={project.id}><div data-tour="project-page" className="min-h-0 flex-1"><Outlet /></div></RepoGate>
      </div>
    </div>
  );
}
