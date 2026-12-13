import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { collection, doc, documentId, limit, query, where } from '@yg/localdb/client';
import {
  atLeast,
  can,
  PAUSED_PERMISSIONS,
  type CustomFieldDef,
  type Label,
  type Member,
  type Permission,
  type Project,
  type Team,
  type Workspace,
  type WorkflowStatus,
} from '@yg/domain';
import { db } from '@/lib/local';
import { useLiveDoc, useLiveQuery } from '@/hooks/useLive';
import { useSession } from '@/stores/session';

export interface WorkspaceData {
  workspace: Workspace;
  me: Member;
  members: Member[];
  memberById: Map<string, Member>;
  teams: Team[];
  teamById: Map<string, Team>;
  /** One team or none: teams are internal plumbing and the app shows no team controls. */
  singleTeam: boolean;
  statuses: WorkflowStatus[];
  statusById: Map<string, WorkflowStatus>;
  statusesByTeam: Map<string, WorkflowStatus[]>;
  labels: Label[];
  labelById: Map<string, Label>;
  projects: Project[];
  projectById: Map<string, Project>;
  /** Active custom field definitions, by position. */
  fields: CustomFieldDef[];
  can: (p: Permission) => boolean;
  isAdmin: boolean;
}

const Ctx = createContext<WorkspaceData | null>(null);

export function useWorkspace(): WorkspaceData {
  const v = useContext(Ctx);
  if (!v) throw new Error('useWorkspace outside WorkspaceProvider');
  return v;
}

const withId = <T,>(id: string, d: Record<string, unknown>) => ({ ...d, id }) as T;

export type WorkspaceLoadState = { status: 'loading' } | { status: 'missing' } | { status: 'ready'; data: WorkspaceData };

export function useWorkspaceLoader(workspaceId: string): WorkspaceLoadState {
  const uid = useSession((s) => s.user?.uid ?? null);
  const wsRef = `workspaces/${workspaceId}`;

  const me = useLiveDoc<Member>(uid ? doc(db, `${wsRef}/members/${uid}`) : null, (id, d) => ({ ...(d as unknown as Member), userId: id }), [wsRef, uid]);
  const ready = !!me.data && !me.data.deactivated;
  const admin = ready && atLeast(me.data!.role, 'admin');

  const ws = useLiveDoc<Workspace>(ready ? doc(db, wsRef) : null, withId, [wsRef, ready]);
  const members = useLiveQuery<Member>(ready ? query(collection(db, `${wsRef}/members`), limit(1000)) : null, (id, d) => ({ ...(d as unknown as Member), userId: id }), [wsRef, ready]);
  // Team visibility mirrors rules: admins all; members public + own; guests/viewers own only.
  const isMemberRank = ready && atLeast(me.data!.role, 'member');
  const myTeamKey = ready ? (me.data!.teamIds ?? []).slice(0, 30).join(',') : '';
  const teamsAll = useLiveQuery<Team>(
    ready && (admin || isMemberRank) ? query(collection(db, `${wsRef}/teams`), ...(admin ? [] : [where('private', '==', false)]), limit(200)) : null,
    withId,
    [wsRef, ready, admin, isMemberRank],
  );
  const teamsMine = useLiveQuery<Team>(
    ready && !admin && myTeamKey ? query(collection(db, `${wsRef}/teams`), where(documentId(), 'in', myTeamKey.split(','))) : null,
    withId,
    [wsRef, ready, admin, myTeamKey],
  );
  const teams = useMemo(() => {
    const m = new Map<string, Team>();
    for (const t of [...teamsAll.data, ...teamsMine.data]) m.set(t.id, t);
    return { data: [...m.values()], loading: teamsAll.loading || teamsMine.loading };
  }, [teamsAll, teamsMine]);
  const statuses = useLiveQuery<WorkflowStatus>(ready ? query(collection(db, `${wsRef}/statuses`), limit(1000)) : null, withId, [wsRef, ready]);
  const labels = useLiveQuery<Label>(ready ? query(collection(db, `${wsRef}/labels`), limit(500)) : null, withId, [wsRef, ready]);
  // Private projects: admins see all; others see public + those they're a member of.
  const projectsPublic = useLiveQuery<Project>(
    ready ? query(collection(db, `${wsRef}/projects`), ...(admin ? [] : [where('private', '==', false)]), limit(500)) : null,
    withId,
    [wsRef, ready, admin],
  );
  const projectsMine = useLiveQuery<Project>(
    ready && !admin && uid ? query(collection(db, `${wsRef}/projects`), where('memberIds', 'array-contains', uid), limit(200)) : null,
    withId,
    [wsRef, ready, admin, uid],
  );
  const fields = useLiveQuery<CustomFieldDef>(ready ? query(collection(db, `${wsRef}/fields`), limit(100)) : null, withId, [wsRef, ready]);

  return useMemo<WorkspaceLoadState>(() => {
    if (me.loading) return { status: 'loading' };
    if (!ready) return { status: 'missing' };
    if (!ws.data || members.loading || teams.loading || statuses.loading) return { status: 'loading' };
    const m = me.data!;
    const allLabels = labels.data.map(recolor);
    const visibleTeams = teams.data
      .filter((t) => !t.archivedAt)
      .sort((a, b) => a.name.localeCompare(b.name));
    const sortedStatuses = statuses.data.map(recolor).sort((a, b) => a.position - b.position);
    // Triage was removed: its states are no longer offered, but issues still in one keep their name (statusById).
    const activeStatuses = sortedStatuses.filter((s) => s.category !== 'triage');
    const statusesByTeam = new Map<string, WorkflowStatus[]>();
    for (const s of activeStatuses) statusesByTeam.set(s.teamId, [...(statusesByTeam.get(s.teamId) ?? []), s]);
    const projMap = new Map<string, Project>();
    for (const p of [...projectsPublic.data, ...projectsMine.data]) projMap.set(p.id, recolor(p));
    const projects = [...projMap.values()].filter((p) => !p.archivedAt).sort((a, b) => a.name.localeCompare(b.name));
    const activeMembers = members.data.filter((x) => !x.deactivated).sort((a, b) => a.displayName.localeCompare(b.displayName));
    return {
      status: 'ready',
      data: {
        workspace: ws.data,
        me: m,
        members: activeMembers,
        memberById: new Map(members.data.map((x) => [x.userId, x])),
        teams: visibleTeams,
        singleTeam: visibleTeams.length <= 1,
        teamById: new Map(teams.data.map((t) => [t.id, t])),
        statuses: activeStatuses,
        statusById: new Map(sortedStatuses.map((s) => [s.id, s])),
        statusesByTeam,
        labels: [...allLabels].sort((a, b) => a.name.localeCompare(b.name)),
        labelById: new Map(allLabels.map((l) => [l.id, l])),
        projects,
        projectById: projMap,
        fields: fields.data.filter((f) => f.archivedAt === null).sort((a, b) => a.position - b.position),
        can: (p) => can(m.role, p) && (!ws.data!.pausedAt || PAUSED_PERMISSIONS.has(p)),
        isAdmin: atLeast(m.role, 'admin'),
      },
    };
  }, [me, ready, ws, members, teams, statuses, labels, projectsPublic, projectsMine, fields]);
}

/** The old purple defaults are stored in existing workspaces; they show in the logo's blues. */
const OLD_COLORS: Record<string, string> = { '#6366F1': '#2D72BD', '#8B5CF6': '#38BDF8' };
function recolor<T extends { color?: string | null }>(item: T): T {
  const next = OLD_COLORS[item.color?.toUpperCase() ?? ''];
  return next ? { ...item, color: next } : item;
}

export function WorkspaceProvider({ value, children }: { value: WorkspaceData; children: ReactNode }) {
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
