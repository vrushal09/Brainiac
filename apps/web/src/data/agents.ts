import { useEffect, useState, useMemo } from 'react';
import { collection, doc, getDoc, limit, orderBy, query, where } from '@brainiac/localdb/client';
import {
  atLeast, MAX_AGENT_REPOS, MAX_DEVICES,
  type AgentAction, type AgentPref, type AgentRepo, type AgentRun, type AgentRunEvent, type Device, type Issue,
} from '@brainiac/domain';
import { useLiveDoc, useLiveQuery } from '@/hooks/useLive';
import { api } from '@/lib/api';
import { db } from '@/lib/local';
import type { WorkspaceData } from './workspace';

/** Agent-run reads go straight to the database; every write goes through the `agents` callable. */
export const agentCall = <T>(input: AgentAction) => api.agents(input) as Promise<T>;

const wsPath = (ws: WorkspaceData) => `workspaces/${ws.workspace.id}`;

/** Devices (members and above; rules hide machine details from guests and viewers). */
export function useDevices(ws: WorkspaceData) {
  const allowed = atLeast(ws.me.role, 'member');
  return useLiveQuery<Device>(
    allowed ? query(collection(db, `${wsPath(ws)}/devices`), limit(MAX_DEVICES)) : null,
    (id, d) => ({ ...(d as unknown as Device), id }), [ws.workspace.id, allowed],
  );
}

export function useAgentRepos(ws: WorkspaceData) {
  return useLiveQuery<AgentRepo>(
    query(collection(db, `${wsPath(ws)}/agentRepos`), limit(MAX_AGENT_REPOS)),
    (id, d) => ({ ...(d as unknown as AgentRepo), id }), [ws.workspace.id],
  );
}

/** Whether tasks assigned to me start an agent. */
export function useAutoStart(ws: WorkspaceData) {
  return useLiveDoc<AgentPref>(doc(db, `${wsPath(ws)}/agentPrefs/${ws.me.userId}`), (_id, d) => d as unknown as AgentPref, [ws.workspace.id, ws.me.userId]);
}

/** Runs for one issue. The team filters let the rules prove visibility for members and guests. */
export function useIssueRuns(ws: WorkspaceData, issue: Pick<Issue, 'id' | 'teamId'>) {
  const team = ws.teamById.get(issue.teamId);
  return useLiveQuery<AgentRun>(
    team ? query(collection(db, `${wsPath(ws)}/agentRuns`), where('issueId', '==', issue.id), where('teamId', '==', team.id), where('teamPrivate', '==', team.private), orderBy('createdAt', 'desc'), limit(20)) : null,
    (id, d) => ({ ...(d as unknown as AgentRun), id }), [ws.workspace.id, issue.id, team?.id, team?.private],
  );
}

/** Recent runs in the workspace: admins see all; others see public teams plus their own teams. */
export function useWorkspaceRuns(ws: WorkspaceData, max = 100) {
  const col = collection(db, `${wsPath(ws)}/agentRuns`);
  const map = (id: string, d: Record<string, unknown>) => ({ ...(d as unknown as AgentRun), id });
  const admin = ws.isAdmin;
  const canSeePublic = ws.me.role === 'member' || ws.me.role === 'owner';
  const myTeams = ws.me.teamIds.filter((t) => ws.teamById.has(t)).slice(0, 30);
  const all = useLiveQuery<AgentRun>(admin ? query(col, orderBy('createdAt', 'desc'), limit(max)) : null, map, [ws.workspace.id, admin, max]);
  const pub = useLiveQuery<AgentRun>(!admin && canSeePublic ? query(col, where('teamPrivate', '==', false), orderBy('createdAt', 'desc'), limit(max)) : null, map, [ws.workspace.id, admin, canSeePublic, max]);
  const mine = useLiveQuery<AgentRun>(!admin && myTeams.length ? query(col, where('teamId', 'in', myTeams), orderBy('createdAt', 'desc'), limit(max)) : null, map, [ws.workspace.id, admin, myTeams.join(','), max]);
  // Memoized: a new list on every render would make "My tasks" reload forever and block navigation.
  return useMemo(() => {
    const present = (r: AgentRun) => !ws.archivedTeamIds.has(r.teamId);
    if (admin) return { ...all, data: all.data.filter(present) };
    const byId = new Map([...pub.data, ...mine.data].map((r) => [r.id, r]));
    return {
      data: [...byId.values()].filter(present).sort((a, b) => b.createdAt - a.createdAt).slice(0, max),
      loading: pub.loading || mine.loading,
      error: pub.error ?? mine.error,
    };
  }, [admin, all, pub, mine, ws.archivedTeamIds, max]);
}

export function useRunEvents(ws: WorkspaceData, runId: string | null) {
  return useLiveQuery<AgentRunEvent>(
    runId ? query(collection(db, `${wsPath(ws)}/agentRuns/${runId}/events`), orderBy('at', 'asc'), limit(100)) : null,
    (id, d) => ({ ...(d as unknown as AgentRunEvent), id }), [ws.workspace.id, runId],
  );
}

/** The exact prompt the device received (loaded on demand). */
export function useRunPrompt(ws: WorkspaceData, runId: string | null) {
  const [prompt, setPrompt] = useState<string | null>(null);
  useEffect(() => {
    setPrompt(null);
    if (!runId) return;
    let live = true;
    void getDoc(doc(db, `${wsPath(ws)}/agentRuns/${runId}/prompt/current`))
      .then((s) => { if (live) setPrompt((s.get('prompt') as string | undefined) ?? ''); })
      .catch(() => { if (live) setPrompt(''); });
    return () => { live = false; };
  }, [ws.workspace.id, runId]); // eslint-disable-line react-hooks/exhaustive-deps
  return prompt;
}
