import { lazy, Suspense, useEffect, useState } from 'react';
import { BrowserRouter, matchPath, Navigate, Route, Routes, useLocation, type Location } from 'react-router';
import { Toaster } from 'sonner';
import { googleSignIn, loadSession } from '@/lib/local';
import { SignInPage } from '@/pages/SignIn';
import { SetupPage } from '@/pages/Setup';
import { desktop } from '@/lib/desktop';
import type { SetupStatus } from '@yg/domain';
import { useSession } from '@/stores/session';
import { Spinner } from '@/components/ui/misc';
import { useWorkspace } from '@/data/workspace';
import { ConnectPage } from '@/pages/Connect';
import { Onboarding } from '@/pages/Onboarding';
import { useTour } from '@/stores/tour';
import { HomeShell } from '@/layout/HomeShell';
import { WorkspaceRoute } from '@/pages/Workspace';
import { ProjectLayout } from '@/layout/ProjectLayout';
import { TeamIssuesPage } from '@/pages/IssuesPages';
import { InboxPage } from '@/pages/Inbox';
import { IssuePanelContext } from '@/lib/issue-panel';

// Less-frequent screens are code-split.
const Tour = lazy(() => import('@/components/tour/Tour').then((m) => ({ default: m.Tour })));
const ProjectsPage = lazy(() => import('@/pages/Projects').then((m) => ({ default: m.ProjectsPage })));
const ProjectSettingsPage = lazy(() => import('@/pages/ProjectSettings').then((m) => ({ default: m.ProjectSettingsPage })));
const ProjectPeoplePage = lazy(() => import('@/pages/ProjectPeople').then((m) => ({ default: m.ProjectPeoplePage })));
const RoadmapPage = lazy(() => import('@/pages/Roadmap').then((m) => ({ default: m.RoadmapPage })));
const WorkspaceIssuesPage = lazy(() => import('@/pages/WorkspacePages').then((m) => ({ default: m.WorkspaceIssuesPage })));
const DocsPage = lazy(() => import('@/pages/Docs').then((m) => ({ default: m.DocsPage })));
const SettingsPage = lazy(() => import('@/pages/Settings').then((m) => ({ default: m.SettingsPage })));
const ViewsPage = lazy(() => import('@/pages/Views').then((m) => ({ default: m.ViewsPage })));
const EverythingPage = lazy(() => import('@/pages/Everything').then((m) => ({ default: m.EverythingPage })));
const AgentsPage = lazy(() => import('@/pages/Agents').then((m) => ({ default: m.AgentsPage })));
const WorkflowsPage = lazy(() => import('@/pages/Workflows').then((m) => ({ default: m.WorkflowsPage })));
const AutomationsPage = lazy(() => import('@/pages/Work').then((m) => ({ default: m.AutomationsPage })));
const ProfilePage = lazy(() => import('@/pages/Profile').then((m) => ({ default: m.ProfilePage })));
const ProfileIntegrationsPage = lazy(() => import('@/pages/Profile').then((m) => ({ default: m.ProfileIntegrationsPage })));
const InvitationsPage = lazy(() => import('@/pages/Profile').then((m) => ({ default: m.InvitationsPage })));
const AiPage = lazy(() => import('@/pages/Ai').then((m) => ({ default: m.AiPage })));
const ViewPage = lazy(() => import('@/pages/Views').then((m) => ({ default: m.ViewPage })));

/** A workspace opens on its issues. Also catches old links to removed pages. */
function WorkspaceIndex() {
  const ws = useWorkspace();
  return <Navigate to={`/${ws.workspace.id}/${ws.teams.length ? 'issues' : 'projects'}`} replace />;
}

const Center = () => <div className="flex h-full items-center justify-center"><Spinner /></div>;

/** An issue opens in a side panel over the page you were on (a direct link: over the workspace's issues). */
function AppRoutes() {
  const location = useLocation();
  const issue = matchPath('/:workspaceId/issue/:identifier', location.pathname);
  const [behind, setBehind] = useState<Location | null>(null);
  if (!issue && behind !== location) setBehind(location); // state adjusted during render, not in an effect
  let shown = location;
  if (issue) {
    const home = `/${issue.params.workspaceId}`;
    shown = behind?.pathname.startsWith(`${home}/`) ? behind : { ...location, pathname: `${home}/issues`, search: '', hash: '', state: null };
  }
  return (
    <IssuePanelContext.Provider value={issue ? { identifier: issue.params.identifier!, backTo: shown.pathname + shown.search } : null}>
      {/* `location` is always passed, so opening a panel never remounts the page behind it. */}
      <Routes location={shown}>
        <Route element={<HomeShell />}>
          <Route path="/" element={<Onboarding />} />
          <Route path="/onboarding" element={<Onboarding />} />
          <Route path="/profile" element={<ProfilePage />} />
          <Route path="/profile/integrations" element={<ProfileIntegrationsPage />} />
          <Route path="/invitations" element={<InvitationsPage />} />
        </Route>
        <Route path="/connect" element={<ConnectPage />} />
        <Route path="/:workspaceId" element={<WorkspaceRoute />}>
          <Route index element={<WorkspaceIndex />} />
          <Route path="issues" element={<WorkspaceIssuesPage />} />
          <Route path="roadmap" element={<RoadmapPage />} />
          <Route path="everything" element={<EverythingPage />} />
          <Route path="inbox" element={<InboxPage />} />
          <Route path="my-issues" element={<WorkspaceIndex />} />
          <Route path="team/:teamId" element={<ProjectLayout />}>
            <Route index element={<TeamIssuesPage />} />
            <Route path="roadmap" element={<RoadmapPage />} />
            <Route path="views" element={<ViewsPage />} />
            <Route path="view/:viewId" element={<ViewPage />} />
            <Route path="docs" element={<DocsPage />} />
            <Route path="docs/:docId" element={<DocsPage />} />
            <Route path="automations" element={<AutomationsPage />} />
            <Route path="workflows" element={<WorkflowsPage />} />
            <Route path="people" element={<ProjectPeoplePage />} />
            <Route path="settings" element={<ProjectSettingsPage />} />
          </Route>
          <Route path="views" element={<ViewsPage />} />
          <Route path="view/:viewId" element={<ViewPage />} />
          <Route path="projects" element={<ProjectsPage />} />
          <Route path="agents" element={<AgentsPage />} />
          <Route path="ai" element={<AiPage />} />
          <Route path="project/*" element={<Navigate to="../projects" replace />} />
          <Route path="automations" element={<AutomationsPage />} />
          <Route path="workflows" element={<WorkflowsPage />} />
          <Route path="docs" element={<DocsPage />} />
          <Route path="docs/:docId" element={<DocsPage />} />
          <Route path="settings/*" element={<SettingsPage />} />
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </IssuePanelContext.Provider>
  );
}

export function App() {
  // Only the desktop app chooses a mode; it asks before anything signs in.
  const [setup, setSetup] = useState<SetupStatus | null>(null);
  const [asking, setAsking] = useState(!!desktop?.setup);
  useEffect(() => {
    void desktop?.setup?.status().then(setSetup, () => {}).finally(() => setAsking(false));
  }, []);
  if (asking) return <Center />;
  if (desktop && setup?.needed) return <><Toaster position="bottom-right" /><SetupPage setup={desktop.setup} canRun={setup.canRun} previous={setup.previous} /></>;
  return <Workbench />;
}

function Workbench() {
  const { user, authReady, setUser } = useSession();
  const [error, setError] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const tour = useTour((s) => s.place);
  useEffect(() => {
    loadSession().then(setUser, (e: unknown) => {
      const message = e instanceof Error ? e.message : 'Cannot reach the Brainiac server';
      // With Google sign-in on, a refused sign-in belongs on the sign-in screen.
      if (googleSignIn) { setProblem(message); setUser(null); } else setError(message);
    });
  }, [setUser]);
  return (
    <>
      <Toaster position="bottom-right" toastOptions={{ className: '!bg-elevated !text-fg !border-border !text-sm', actionButtonStyle: { background: 'var(--yg-accent)', color: 'var(--yg-accent-fg)' }, descriptionClassName: '!text-fg-muted' }} />
      {error ? <p role="alert" className="p-6 text-danger">{error}. Is the Brainiac server running?</p> : !authReady ? <Center /> : !user ? <SignInPage problem={problem} onSignedIn={setUser} /> : (
        <BrowserRouter>
          <Suspense fallback={<Center />}>
            <AppRoutes />
          </Suspense>
          {tour && <Suspense fallback={null}><Tour place={tour} /></Suspense>}
        </BrowserRouter>
      )}
    </>
  );
}
