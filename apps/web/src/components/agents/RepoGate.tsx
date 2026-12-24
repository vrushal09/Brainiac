import { useMemo, type ReactNode } from 'react';
import { Link } from 'react-router';
import { Lock, TriangleAlert } from 'lucide-react';
import { PAUSED_PERMISSIONS, projectRepo } from '@brainiac/domain';
import { useAgentRepos } from '@/data/agents';
import { useRepoAccess } from '@/data/repo-access';
import { useWorkspace, WorkspaceProvider } from '@/data/workspace';

/**
 * A project whose repository this person cannot push to is read only for them. Not being connected to GitHub
 * only warns, and a check that failed (offline, rate limit) changes nothing.
 */
export function RepoGate({ teamId, children }: { teamId: string; children: ReactNode }) {
  const ws = useWorkspace();
  const repo = projectRepo(useAgentRepos(ws).data, teamId);
  const { login, of } = useRepoAccess(ws.workspace.id, repo ? [repo.repoUrl] : []);
  const access = repo ? of(repo.repoUrl) : 'unknown';
  const locked = !!login && (access === 'read' || access === 'none');
  const value = useMemo(() => (locked ? { ...ws, can: (p: Parameters<typeof ws.can>[0]) => PAUSED_PERMISSIONS.has(p) && ws.can(p) } : ws), [ws, locked]);
  const name = repo?.repoUrl.replace('https://github.com/', '');
  return (
    <WorkspaceProvider value={value}>
      {(locked || (repo && login === null)) && (
        <p role="status" className="flex shrink-0 items-center gap-2 border-b border-border bg-hover px-4 py-2 text-sm">
          {locked ? <Lock size={14} className="shrink-0" /> : <TriangleAlert size={14} className="shrink-0" />}
          <span className="min-w-0 flex-1">{locked ? `Read only: ${login} has no push access to ${name}. Ask the repository owner for write access.` : `Connect GitHub to work on ${name}.`}</span>
          {!locked && <Link to="/profile/integrations" className="font-medium underline">Connect</Link>}
        </p>
      )}
      {children}
    </WorkspaceProvider>
  );
}
