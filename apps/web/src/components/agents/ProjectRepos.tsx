import { Link } from 'react-router';
import { agentRepoInputSchema, type AgentRepo } from '@yg/domain';
import { agentCall } from '@/data/agents';
import { useWorkspace } from '@/data/workspace';

/**
 * Saves which projects a repository belongs to (none = every project). The whole repository is sent:
 * a partial update would reset its other settings to their defaults.
 */
export function saveRepoProjects(workspaceId: string, repo: AgentRepo, teamIds: string[]) {
  // Older repositories lack newer fields; a callable would send those as null, which is rejected.
  const patch = Object.fromEntries(Object.keys(agentRepoInputSchema.shape).map((k) => [k, repo[k as keyof AgentRepo]]).filter(([, v]) => v !== undefined));
  return agentCall({ action: 'updateRepo', workspaceId, repoId: repo.id, patch: { ...patch, teamIds } });
}

/** The connected repositories as a checklist for one project. */
export function ProjectRepos({ repos, checked, onToggle, disabled }: {
  repos: AgentRepo[]; checked: (repo: AgentRepo) => boolean; onToggle: (repo: AgentRepo) => void; disabled?: boolean;
}) {
  const ws = useWorkspace();
  if (!repos.length) {
    return (
      <p className="text-sm text-fg-muted">
        No repositories connected yet. Connect one in <Link className="underline" to={`/${ws.workspace.id}/settings/integrations`}>Settings → Repositories</Link>.
      </p>
    );
  }
  return (
    <ul aria-label="Repositories" className="max-h-48 divide-y divide-border overflow-y-auto rounded-md border border-border">
      {repos.map((repo) => (
        <li key={repo.id}>
          <label className="flex cursor-pointer items-center gap-2 px-3 py-2 text-sm hover:bg-hover">
            <input type="checkbox" className="accent-[var(--yg-accent)]" checked={checked(repo)} disabled={disabled} onChange={() => onToggle(repo)} />
            <span className="min-w-0 flex-1 truncate">{repo.name}</span>
            {!repo.teamIds.length && <span className="shrink-0 text-xs text-fg-subtle">Every project</span>}
          </label>
        </li>
      ))}
    </ul>
  );
}
