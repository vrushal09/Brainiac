import { lazy, Suspense, useEffect, useState } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router';
import { Toaster } from 'sonner';
import { googleSignIn, loadSession } from '@/lib/local';
import { SignInPage } from '@/pages/SignIn';
import { useSession } from '@/stores/session';
import { Spinner } from '@/components/ui/misc';
import { useWorkspace } from '@/data/workspace';
import { ConnectPage } from '@/pages/Connect';
import { Onboarding } from '@/pages/Onboarding';
import { HomeShell } from '@/layout/HomeShell';
import { WorkspaceRoute } from '@/pages/Workspace';
import { ProjectLayout } from '@/layout/ProjectLayout';
import { TeamIssuesPage } from '@/pages/IssuesPages';
import { InboxPage } from '@/pages/Inbox';
import { IssuePage } from '@/pages/IssuePage';

// Less-frequent screens are code-split.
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
const AutomationsPage = lazy(() => import('@/pages/Work').then((m) => ({ default: m.AutomationsPage })));
const AiPage = lazy(() => import('@/pages/Ai').then((m) => ({ default: m.AiPage })));
const ViewPage = lazy(() => import('@/pages/Views').then((m) => ({ default: m.ViewPage })));

/** A workspace opens on its issues. Also catches old links to removed pages. */
function WorkspaceIndex() {
  const ws = useWorkspace();
  return <Navigate to={`/${ws.workspace.id}/${ws.teams.length ? 'issues' : 'projects'}`} replace />;
}

const Center = () => <div className="flex h-full items-center justify-center"><Spinner /></div>;

export function App() {
  const { user, authReady, setUser } = useSession();
  const [error, setError] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    loadSession().then(setUser, (e: unknown) => {
      const message = e instanceof Error ? e.message : 'Cannot reach the vBot server';
      // With Google sign-in on, a refused sign-in belongs on the sign-in screen.
      if (googleSignIn) { setProblem(message); setUser(null); } else setError(message);
    });
  }, [setUser]);
  return (
    <>
      <Toaster position="bottom-right" toastOptions={{ className: '!bg-elevated !text-fg !border-border !text-sm', actionButtonStyle: { background: 'var(--yg-fg)', color: 'var(--yg-bg)' }, descriptionClassName: '!text-fg-muted' }} />
      {error ? <p role="alert" className="p-6 text-danger">{error}. Is the vBot server running?</p> : !authReady ? <Center /> : !user ? <SignInPage problem={problem} onSignedIn={setUser} /> : (
        <BrowserRouter>
          <Suspense fallback={<Center />}>
            <Routes>
              <Route element={<HomeShell />}>
                <Route path="/" element={<Onboarding />} />
                <Route path="/onboarding" element={<Onboarding />} />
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
                  <Route path="people" element={<ProjectPeoplePage />} />
                  <Route path="settings" element={<ProjectSettingsPage />} />
                </Route>
                <Route path="views" element={<ViewsPage />} />
                <Route path="view/:viewId" element={<ViewPage />} />
                <Route path="issue/:identifier" element={<IssuePage />} />
                <Route path="projects" element={<ProjectsPage />} />
                <Route path="agents" element={<AgentsPage />} />
                <Route path="ai" element={<AiPage />} />
                <Route path="project/*" element={<Navigate to="../projects" replace />} />
                <Route path="automations" element={<AutomationsPage />} />
                <Route path="docs" element={<DocsPage />} />
                <Route path="docs/:docId" element={<DocsPage />} />
                <Route path="settings/*" element={<SettingsPage />} />
              </Route>
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </Suspense>
        </BrowserRouter>
      )}
    </>
  );
}
