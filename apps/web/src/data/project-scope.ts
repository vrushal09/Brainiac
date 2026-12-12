import { useParams } from 'react-router';
import { useWorkspace } from './workspace';

/** Set under /:workspaceId/team/:teamId, where every page shows only that project. `base` prefixes their links. */
export function useProjectScope() {
  const ws = useWorkspace();
  const { teamId } = useParams();
  const project = teamId ? ws.teamById.get(teamId) : undefined;
  const home = `/${ws.workspace.id}`;
  return { project, base: project ? `${home}/team/${project.id}` : home };
}
