import { ListFilter } from 'lucide-react';
import { useWorkspace } from '@/data/workspace';
import { useWorkspaceIssues } from '@/data/issues';
import { IssuesView } from '@/components/issue/IssuesView';
import { EmptyState } from '@/components/ui/misc';
import { TeamIssuesPage } from './IssuesPages';

/** Every project's issues together. With a single project it is that project's own list. */
export function WorkspaceIssuesPage() {
  const ws = useWorkspace();
  const only = ws.teams.length === 1 ? ws.teams[0] : undefined;
  return only ? <TeamIssuesPage teamId={only.id} /> : <AllIssues />;
}

function AllIssues() {
  const ws = useWorkspace();
  const { data, loading, error } = useWorkspaceIssues(ws);
  if (error) return <EmptyState title="Couldn't load issues" body={error.message} />;
  return <IssuesView title="Issues" icon={<ListFilter size={16} />} issues={data} loading={loading} viewKey={`${ws.workspace.id}.all`} />;
}
