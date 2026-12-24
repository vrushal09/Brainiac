import { useMemo } from 'react';
import { collection, doc, limit, orderBy, query, where } from '@brainiac/localdb/client';
import { MAX_PROJECT_WORKFLOWS, type Workflow, type WorkflowAction, type WorkflowRun } from '@brainiac/domain';
import { useLiveDoc, useLiveQuery } from '@/hooks/useLive';
import { api } from '@/lib/api';
import { db } from '@/lib/local';
import type { WorkspaceData } from './workspace';

/** Workflows of a project, or of every project you can see (read only on the workspace page). Writes go through the `workflows` action. */
export function useWorkflows(ws: WorkspaceData, teamId?: string) {
  const col = collection(db, `workspaces/${ws.workspace.id}/workflows`);
  const found = useLiveQuery<Workflow>(
    teamId ? query(col, where('teamId', '==', teamId), limit(MAX_PROJECT_WORKFLOWS)) : query(col, limit(500)),
    (id, d) => ({ ...(d as unknown as Workflow), id }), [ws.workspace.id, teamId],
  );
  return useMemo(() => ({ ...found, data: found.data.filter((w) => !ws.archivedTeamIds.has(w.teamId)) }), [found, ws.archivedTeamIds]);
}

export function useWorkflowRuns(ws: WorkspaceData, workflowId: string | null, max = 10) {
  return useLiveQuery<WorkflowRun>(
    workflowId ? query(collection(db, `workspaces/${ws.workspace.id}/workflows/${workflowId}/runs`), orderBy('at', 'desc'), limit(max)) : null,
    (id, d) => ({ ...(d as unknown as WorkflowRun), id }), [ws.workspace.id, workflowId, max],
  );
}

export const workflowCall = <T = unknown>(input: WorkflowAction) => api.workflows(input) as Promise<T>;

/** One workflow, live: used to follow its test run. */
export function useWorkflow(ws: WorkspaceData, id: string | null) {
  return useLiveDoc<Workflow>(
    id ? doc(db, `workspaces/${ws.workspace.id}/workflows/${id}`) : null,
    (docId, d) => ({ ...(d as unknown as Workflow), id: docId }), [ws.workspace.id, id],
  );
}
