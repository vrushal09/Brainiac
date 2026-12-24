import { BookOpen, Bot, Cable, CalendarClock, ChartGantt, CircleCheck, FileText, FolderGit2, Gauge, GitMerge, Inbox, LayoutGrid, LayoutList, ListOrdered, Play, Settings, SquarePen, type LucideIcon } from 'lucide-react';
import { GitLogo } from '@/components/ui/BrandIcons';
import type { TourPlace } from '@/stores/tour';

export interface TourStep {
  id: string;
  /** null: the Brainiac logo. */
  icon: LucideIcon | typeof GitLogo | null;
  title: string;
  body: string;
  /** `data-tour` names to spotlight, best first; the first one on screen wins (the sidebar is hidden on phones). None centres the card. */
  targets: string[];
  /** The page opened behind the card. */
  path?: string;
}

/** Steps about things this person can't see are left out. Git and AI first, since nothing runs without them, then the rest of the sidebar. Keep names the same as on the pages. */
export function tourSteps({ workspaceId, teamId, runAgents }: Omit<TourPlace, 'from'>, usage: boolean): TourStep[] {
  const base = `/${workspaceId}`;
  const project = teamId ? `${base}/team/${teamId}` : null;
  const integrations = '/profile/integrations';
  return [
    { id: 'welcome', icon: null, title: 'Welcome to Brainiac', body: 'Here’s a quick look around: connect Git and your AI, then let it work on a task. It takes about two minutes, and you can skip it any time.', targets: [] },
    { id: 'workspace', icon: LayoutGrid, title: 'Your workspace', body: 'Projects, tasks and documents live in a workspace. Switch or make another one here.', targets: ['workspace'], path: project ?? `${base}/projects` },

    { id: 'github', icon: GitLogo, title: 'Connect GitHub', body: 'Press Connect with GitHub and approve it in your browser. The sign-in code is copied for you. This PC needs Git and the GitHub CLI installed.', targets: ['github'], path: integrations },
    { id: 'ai', icon: Cable, title: 'Connect your AI', body: 'Pick Claude Code, Codex or Antigravity. Install at least one on this PC. Brainiac uses your own account, so there is nothing extra to buy.', targets: ['ai'], path: integrations },
    ...(runAgents ? [{ id: 'priority', icon: ListOrdered, title: 'Choose who goes first', body: 'Work starts with number 1. When it reaches its usage limit, the next one takes over.', targets: ['ai-priority', 'ai'], path: integrations }] : []),
    ...(project && runAgents ? [{ id: 'repository', icon: FolderGit2, title: 'Link your code', body: 'In the project’s Settings, choose its GitHub repository, the branch to merge into and the agent. A folder on this PC is optional.', targets: ['project-code', 'project-settings'], path: `${project}/settings` }] : []),

    { id: 'task', icon: SquarePen, title: 'Write a task', body: 'Press this or the C key. The agent reads the title and description, so say what you want done.', targets: ['new-issue'], path: project ?? `${base}/issues` },
    ...(project && runAgents ? [{ id: 'start', icon: Play, title: 'Hand it to an agent', body: 'Move the task to In Progress, pick an agent and press Start. It works on its own Git branch, so your files are not touched.', targets: ['project-page'], path: project }] : []),
    { id: 'automations', icon: Bot, title: 'Watch it work', body: 'Automations shows every task an agent is on. Open one to read along, and reply if the agent asks something.', targets: ['nav-automations'], path: `${base}/automations` },
    { id: 'merge', icon: GitMerge, title: 'Review and merge', body: 'When the agent finishes, it opens a pull request and the task shows up here. Check the changes, then press Merge on the task. Brainiac never merges by itself.', targets: ['work-tabs', 'nav-automations'], path: `${base}/automations?tab=review` },

    { id: 'inbox', icon: Inbox, title: 'Inbox', body: 'Questions from agents, finished work and messages from your team arrive here.', targets: ['nav-inbox'], path: `${base}/inbox` },
    { id: 'issues', icon: LayoutList, title: 'Issues', body: 'Every task from all your projects in one place, as a list or a board.', targets: ['nav-issues'], path: `${base}/issues` },
    { id: 'roadmap', icon: ChartGantt, title: 'Roadmap', body: 'Your work laid out over time, by its dates.', targets: ['nav-roadmap'], path: `${base}/roadmap` },
    { id: 'documents', icon: FileText, title: 'Documents', body: 'Notes and specs, plus the documents and reports that agents write.', targets: ['nav-docs'], path: `${base}/docs` },
    { id: 'workflows', icon: CalendarClock, title: 'Workflows', body: 'Jobs that run on a schedule, such as “every weekday at 9am, list overdue issues”. Make one inside a project.', targets: ['project-workflows', 'nav-workflows'], path: project ? `${project}/workflows` : `${base}/workflows` },
    ...(usage ? [{ id: 'usage', icon: Gauge, title: 'AI usage', body: 'How much of each AI plan’s 5-hour limit is used. Click it for the weekly limit too.', targets: ['usage'] }] : []),
    { id: 'settings', icon: Settings, title: 'Settings', body: 'Members, labels and statuses for this workspace.', targets: ['nav-settings'], path: `${base}/settings` },
    { id: 'replay', icon: BookOpen, title: 'See this again', body: 'Open the workspace menu and choose Take the tour.', targets: ['workspace'] },
    { id: 'done', icon: CircleCheck, title: 'You’re all set', body: 'Next, connect GitHub and your AI. After that you can hand over your first task.', targets: [] },
  ];
}

