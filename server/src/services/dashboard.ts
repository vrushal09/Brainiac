/**
 * "All workspaces" dashboard: the caller's open work and projects across every workspace they belong to,
 * including teams mirrored from Linear/Plane. Every workspace goes through loadWorkspaceContext and the
 * same team/project visibility rules as the rest of the app. Bounded: ≤ 20 workspaces × 200 issues / 100 projects.
 */
import { memberCanSeeTeam, type DashboardIssue, type DashboardWorkspace, type ExternalRef } from '@yg/domain';
import { db } from '../core/admin.js';
import { loadWorkspaceContext, type Actor } from '../core/authz.js';
import { AppError } from '../core/errors.js';

const MAX_WORKSPACES = 20;
const ISSUES_PER_WORKSPACE = 200;
const PROJECTS_PER_WORKSPACE = 100;

async function workspaceDashboard(actor: Actor, workspaceId: string): Promise<DashboardWorkspace> {
  const ctx = await loadWorkspaceContext(actor, workspaceId);
  const ws = db.doc(`workspaces/${workspaceId}`);
  const [wsSnap, teamSnap, issueSnap, projectSnap] = await Promise.all([
    ws.get(),
    ws.collection('teams').limit(200).get(),
    ws.collection('issues').where('assigneeIds', 'array-contains', actor.uid).where('archivedAt', '==', null)
      .orderBy('updatedAt', 'desc').limit(ISSUES_PER_WORKSPACE).get(),
    ws.collection('projects').where('archivedAt', '==', null).limit(PROJECTS_PER_WORKSPACE).get(),
  ]);
  const visible = (teamId: string, priv: unknown) => memberCanSeeTeam(ctx.member, teamId, priv !== false);
  const teams = teamSnap.docs.filter((t) => !t.get('archivedAt') && visible(t.id, t.get('private')));
  const teamIds = new Set(teams.map((t) => t.id));
  const issues = issueSnap.docs
    .filter((d) => !d.get('deletedAt') && d.get('draft') !== true && teamIds.has(d.get('teamId') as string) && visible(d.get('teamId') as string, d.get('teamPrivate')))
    .map((d): DashboardIssue => {
      const x = d.data();
      const ext = x.external as ExternalRef | null | undefined;
      return {
        id: d.id, identifier: x.identifier, title: x.title, teamId: x.teamId, statusId: x.statusId, statusCategory: x.statusCategory,
        priority: x.priority ?? 0, dueDate: x.dueDate ?? null, projectId: x.projectId ?? null, updatedAt: x.updatedAt,
        startedAt: x.startedAt ?? null, completedAt: x.completedAt ?? null, canceledAt: x.canceledAt ?? null,
        external: ext ? { provider: ext.provider, identifier: ext.identifier, url: ext.url } : null,
      };
    });
  // Statuses only for teams the caller has issues in (status pickers on the dashboard).
  const usedTeams = [...new Set(issues.map((i) => i.teamId))];
  const statuses: DashboardWorkspace['statuses'] = [];
  for (let i = 0; i < usedTeams.length; i += 30) {
    const snap = await ws.collection('statuses').where('teamId', 'in', usedTeams.slice(i, i + 30)).limit(500).get();
    for (const s of snap.docs) statuses.push({ id: s.id, teamId: s.get('teamId'), name: s.get('name'), category: s.get('category'), color: s.get('color'), position: s.get('position') ?? 0 });
  }
  const admin = ctx.permissions.has('members.manage');
  const projects = projectSnap.docs
    .filter((p) => admin || p.get('private') !== true || p.get('leadId') === actor.uid || ((p.get('memberIds') as string[] | undefined) ?? []).includes(actor.uid))
    .map((p) => ({
      id: p.id, name: p.get('name'), state: p.get('state'), color: p.get('color') ?? '#6366F1', targetDate: p.get('targetDate') ?? null,
      issueCount: p.get('issueCount') ?? 0, completedIssueCount: p.get('completedIssueCount') ?? 0, leadId: p.get('leadId') ?? null,
      provider: (p.get('external.provider') as string | undefined) ?? null,
    }));
  return {
    id: workspaceId, name: wsSnap.get('name'), kind: wsSnap.get('kind') ?? 'organization', role: ctx.role,
    teams: teams.map((t) => ({ id: t.id, key: t.get('key'), name: t.get('name'), provider: (t.get('integration.provider') as string | undefined) ?? null })),
    statuses, issues, projects,
  };
}

export async function myDashboard(actor: Actor) {
  if (actor.token) throw new AppError('permission-denied', 'The dashboard is available in the app only');
  const memberships = await db.collection(`users/${actor.uid}/memberships`).limit(MAX_WORKSPACES).get();
  const results = await Promise.all(memberships.docs.map((m) => workspaceDashboard(actor, m.id).catch((e: unknown): DashboardWorkspace => ({
    id: m.id, name: (m.get('name') as string) ?? m.id, kind: 'organization', role: (m.get('role') as string) ?? 'member',
    teams: [], statuses: [], issues: [], projects: [],
    error: e instanceof AppError ? e.message : 'Could not load this workspace',
  }))));
  return { workspaces: results.sort((a, b) => (a.kind === 'personal' ? -1 : 0) - (b.kind === 'personal' ? -1 : 0) || a.name.localeCompare(b.name)) };
}
