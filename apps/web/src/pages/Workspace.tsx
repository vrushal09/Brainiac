import { useParams, Navigate } from 'react-router';
import { useWorkspaceLoader, WorkspaceProvider } from '@/data/workspace';
import { AppShell } from '@/layout/AppShell';
import { Spinner } from '@/components/ui/misc';

export function WorkspaceRoute() {
  const { workspaceId = '' } = useParams();
  // A fresh tree per workspace: live queries keep the last answer for one render, which would be the previous
  // workspace's, and its index page would send you straight back there.
  return <WorkspaceGate key={workspaceId} workspaceId={workspaceId} />;
}

function WorkspaceGate({ workspaceId }: { workspaceId: string }) {
  const state = useWorkspaceLoader(workspaceId);
  if (state.status === 'loading') return <div className="flex h-full items-center justify-center"><Spinner /></div>;
  if (state.status === 'missing') return <Navigate to="/onboarding" replace />;
  return (
    <WorkspaceProvider value={state.data}>
      <AppShell />
    </WorkspaceProvider>
  );
}
