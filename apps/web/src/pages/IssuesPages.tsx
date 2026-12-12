import { useParams } from 'react-router';
import { useWorkspace } from '@/data/workspace';
import { ProjectIcon } from '@/components/ui/ProjectIcon';
import { useTeamIssues } from '@/data/issues';
import { FavoriteButton } from '@/data/recents';
import { IssuesView } from '@/components/issue/IssuesView';
import { EmptyState } from '@/components/ui/misc';

export function TeamIssuesPage({ teamId: fixed }: { teamId?: string }) {
  const { teamId = fixed } = useParams();
  const ws = useWorkspace();
  const team = teamId ? ws.teamById.get(teamId) : undefined;
  const { data, loading, error } = useTeamIssues(ws, team?.id);
  if (!team) return <EmptyState title="Project not found" body="It may be private or archived." />;
  if (error) return <EmptyState title="Couldn't load issues" body={error.message} />;
  return (
    <IssuesView
      title={ws.singleTeam ? 'Issues' : team.name}
      icon={ws.singleTeam ? undefined : team.icon ? <ProjectIcon project={team} size={20} /> : <span className="flex h-5 w-5 items-center justify-center rounded bg-accent-soft text-[10px] font-bold text-accent-text">{team.key.slice(0, 2)}</span>}
      issues={data}
      loading={loading}
      teamId={team.id}
      viewKey={`${ws.workspace.id}.team.${team.id}`}
      defaults={{ teamId: team.id }}
      actions={
        <>
        {data.length >= 1000 && (
          <span className="mr-2 text-xs text-warning" title="Large teams load the 1,000 most recently updated open issues. Use filters, search (⌘K) or archive old issues.">
            Showing latest 1,000
          </span>
        )}
        {!ws.singleTeam && <FavoriteButton kind="team" targetId={team.id} label={team.name} />}
        </>
      }
    />
  );
}
