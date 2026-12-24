/**
 * Live GitHub Issues sync: imports issues from a project's connected GitHub repository into Brainiac tasks,
 * maps their status (automatically by state/labels or via configured status mapping), and keeps status changes
 * synchronized in both directions.
 */
import { createHash } from 'node:crypto';
import {
  buildSearchTokens,
  githubStateForCategory,
  keyBetween,
  mapGithubIssueStatus,
  projectRepo,
  repoSlug,
  shouldSyncGithubStatusToBrainiac,
  statusTransitionPatch,
  type AgentRepo,
  type GithubIssueRef,
  type Issue,
  type WorkflowStatus,
} from '@brainiac/domain';
import { db, now } from '../core/admin.js';
import { isWorkspacePaused } from '../core/authz.js';
import { OWNER_UID } from '../platform/auth.js';
import { newIssueRecord } from '../services/issues.js';
import { githubError, repositoryApi, type GithubApi } from './repos.js';

interface RawGithubIssue {
  number: number;
  title: string;
  body?: string | null;
  html_url: string;
  state: 'open' | 'closed';
  state_reason?: 'completed' | 'not_planned' | 'reopened' | null;
  user?: { login?: string } | null;
  labels?: (string | { name?: string })[];
  pull_request?: unknown;
  updated_at?: string;
}

export interface RemoteGithubIssue {
  number: number;
  title: string;
  body: string;
  url: string;
  state: 'open' | 'closed';
  stateReason: 'completed' | 'not_planned' | 'reopened' | null;
  author: string | null;
  labels: string[];
  updatedAt: number;
}

export interface SyncIssuesResult {
  synced: number;
  created: number;
  updated: number;
  repos: string[];
}

const MAX_ISSUES_PER_SYNC = 100;
const INCREMENTAL_OVERLAP_MS = 120_000;

/** Deterministic document ID for a synced GitHub issue so concurrent syncs never create duplicates. */
export function githubIssueDocId(slug: string, teamId: string, number: number): string {
  const hash = createHash('sha256').update(`${slug.toLowerCase()}:${teamId}`).digest('hex').slice(0, 12);
  return `gh_${hash}_${number}`;
}

function parseLabels(labels: RawGithubIssue['labels']): string[] {
  if (!Array.isArray(labels)) return [];
  return labels
    .map((l) => (typeof l === 'string' ? l : l?.name ?? '').trim())
    .filter(Boolean)
    .slice(0, 30);
}

function inferIssueType(labels: readonly string[]): string {
  const lower = labels.map((l) => l.toLowerCase());
  if (lower.some((l) => l === 'bug' || l.includes('bug'))) return 'bug';
  if (lower.some((l) => l === 'enhancement' || l === 'feature' || l.includes('feature'))) return 'feature';
  return 'task';
}

function githubSlugOf(repoUrl: string): string | null {
  return /^https:\/\/github\.com\//i.test(repoUrl) ? repoSlug(repoUrl) : null;
}

/** Fetches issues (excluding pull requests) from a GitHub repository. */
export async function listRepoGithubIssues(api: GithubApi, since?: number): Promise<RemoteGithubIssue[]> {
  const qs = new URLSearchParams({
    state: 'all',
    sort: 'updated',
    direction: 'desc',
    per_page: String(MAX_ISSUES_PER_SYNC),
  });
  if (since && since > 0) qs.set('since', new Date(Math.max(0, since - INCREMENTAL_OVERLAP_MS)).toISOString());
  const res = await api.call<RawGithubIssue[]>(`/issues?${qs.toString()}`);
  if (res.status !== 200) throw githubError('GitHub didn’t list the repository’s issues', res);
  if (!Array.isArray(res.data)) return [];
  return res.data
    .filter((item) => !item.pull_request && typeof item.number === 'number')
    .map((item) => ({
      number: item.number,
      title: (item.title ?? '').trim().slice(0, 255) || `GitHub issue #${item.number}`,
      body: (item.body ?? '').slice(0, 100_000),
      url: item.html_url,
      state: item.state === 'closed' ? 'closed' : 'open',
      stateReason: item.state_reason === 'completed' || item.state_reason === 'not_planned' || item.state_reason === 'reopened'
        ? item.state_reason
        : null,
      author: item.user?.login ?? null,
      labels: parseLabels(item.labels),
      updatedAt: item.updated_at ? Date.parse(item.updated_at) || now() : now(),
    }));
}

function labelsEqual(a?: readonly string[], b?: readonly string[]): boolean {
  const aa = a ?? [];
  const bb = b ?? [];
  return aa.length === bb.length && aa.every((v, i) => v === bb[i]);
}

/** Syncs GitHub issues from one repository into one Brainiac project (team). */
export async function syncRepoIssuesForTeam(
  wsId: string,
  repo: AgentRepo,
  teamId: string,
  actorUid: string,
  options: { full?: boolean; api?: GithubApi } = {},
): Promise<{ synced: number; created: number; updated: number; slug: string } | null> {
  if (repo.githubIssueSync?.enabled === false) return null;
  if (await isWorkspacePaused(wsId)) return null;
  const rawSlug = githubSlugOf(repo.repoUrl);
  if (!rawSlug) return null;

  const teamRef = db.doc(`workspaces/${wsId}/teams/${teamId}`);
  const [teamSnap, statusSnap] = await Promise.all([
    teamRef.get(),
    db.collection(`workspaces/${wsId}/statuses`).where('teamId', '==', teamId).limit(100).get(),
  ]);
  if (!teamSnap.exists || teamSnap.get('archivedAt')) return null;

  const statuses: WorkflowStatus[] = statusSnap.docs
    .map((d) => ({ ...(d.data() as WorkflowStatus), id: d.id }))
    .sort((a, b) => a.position - b.position);
  if (!statuses.length) return null;

  const api = options.api ?? await repositoryApi(rawSlug);
  const slug = api.slug.toLowerCase();
  const since = options.full ? undefined : (repo.githubIssueSync?.lastSyncedAt ?? undefined);
  const remoteIssues = await listRepoGithubIssues(api, since);
  const statusMap = repo.githubIssueSync?.statusMap ?? {};

  const issuesCol = db.collection(`workspaces/${wsId}/issues`);
  const lastSnap = await issuesCol.where('teamId', '==', teamId).orderBy('sortOrder', 'desc').limit(1).get();
  let lastSortOrder: string | null = (lastSnap.docs[0]?.get('sortOrder') as string | undefined) ?? null;

  let created = 0;
  let updated = 0;
  const syncTime = now();

  // Process oldest-updated first so sortOrder reflects creation/update order naturally.
  for (const gh of [...remoteIssues].reverse()) {
    const docId = githubIssueDocId(slug, teamId, gh.number);
    const issueRef = issuesCol.doc(docId);
    const existingSnap = await issueRef.get();
    const ghRef: GithubIssueRef = {
      repo: slug,
      number: gh.number,
      url: gh.url,
      state: gh.state,
      stateReason: gh.stateReason,
      author: gh.author,
      labels: gh.labels,
      syncedAt: syncTime,
      githubUpdatedAt: gh.updatedAt,
    };

    if (!existingSnap.exists) {
      const targetStatus = mapGithubIssueStatus(gh, statuses, statusMap) ?? statuses[0]!;
      const sortOrder = keyBetween(lastSortOrder, null);
      const didCreate = await db.runTransaction(async (tx) => {
        if ((await tx.get(issueRef)).exists) return false;
        const freshTeam = await tx.get(teamRef);
        if (!freshTeam.exists || freshTeam.get('archivedAt')) return false;
        const number = (freshTeam.get('issueCounter') as number) + 1;
        const record = newIssueRecord(
          docId,
          { uid: actorUid, email: null, via: 'web' },
          {
            teamId,
            title: gh.title,
            description: gh.body,
            type: inferIssueType(gh.labels),
            statusId: targetStatus.id,
            priority: 0,
            assigneeIds: [],
            labelIds: [],
            projectId: null,
            milestoneId: null,
            parentId: null,
            estimate: null,
            startDate: null,
            dueDate: null,
            customFields: {},
            draft: false,
          },
          { key: String(freshTeam.get('key')), private: freshTeam.get('private') === true },
          number,
          targetStatus,
          sortOrder,
          'github',
        );
        tx.update(teamRef, { issueCounter: number });
        tx.set(issueRef, { ...record, githubIssue: ghRef });
        return true;
      });
      if (didCreate) {
        lastSortOrder = sortOrder;
        created += 1;
      }
      continue;
    }

    const existing = { ...(existingSnap.data() as Issue), id: existingSnap.id };
    if (existing.deletedAt != null) continue;

    const patch: Record<string, unknown> = {};
    if (existing.title !== gh.title) {
      patch.title = gh.title;
      patch.searchTokens = buildSearchTokens(gh.title, existing.identifier);
    }
    if (existing.description !== gh.body) {
      patch.description = gh.body;
    }
    if (shouldSyncGithubStatusToBrainiac(existing.githubIssue, gh)) {
      const targetStatus = mapGithubIssueStatus(gh, statuses, statusMap);
      if (targetStatus && targetStatus.id !== existing.statusId) {
        patch.statusId = targetStatus.id;
        Object.assign(patch, statusTransitionPatch(existing, targetStatus.category, syncTime, { statusName: targetStatus.name }));
      }
    }

    const prevGh = existing.githubIssue;
    const metaChanged = !prevGh
      || prevGh.repo !== ghRef.repo
      || prevGh.number !== ghRef.number
      || prevGh.url !== ghRef.url
      || prevGh.state !== ghRef.state
      || (prevGh.stateReason ?? null) !== (ghRef.stateReason ?? null)
      || (prevGh.author ?? null) !== (ghRef.author ?? null)
      || !labelsEqual(prevGh.labels, ghRef.labels)
      || (prevGh.githubUpdatedAt ?? 0) !== (ghRef.githubUpdatedAt ?? 0);

    if (Object.keys(patch).length > 0 || metaChanged) {
      await issueRef.update({
        ...patch,
        githubIssue: ghRef,
        updatedAt: syncTime,
        lastActorId: actorUid,
        lastVia: 'github',
      });
      updated += 1;
    }
  }

  // Record lastSyncedAt on the repo so subsequent polls are incremental.
  const nextSync = {
    enabled: repo.githubIssueSync?.enabled ?? true,
    statusMap,
    lastSyncedAt: syncTime,
  };
  await db.doc(`workspaces/${wsId}/agentRepos/${repo.id}`).update({
    githubIssueSync: nextSync,
  }).catch(() => undefined);

  return { synced: remoteIssues.length, created, updated, slug };
}

/** Syncs GitHub issues for one team (if given) or all connected repositories in a workspace. */
export async function syncWorkspaceGithubIssues(
  wsId: string,
  actorUid: string,
  teamId?: string,
  options: { full?: boolean } = {},
): Promise<SyncIssuesResult> {
  const repoSnap = await db.collection(`workspaces/${wsId}/agentRepos`).limit(50).get();
  const allRepos = repoSnap.docs.map((d) => ({ ...(d.data() as AgentRepo), id: d.id }));
  const result: SyncIssuesResult = { synced: 0, created: 0, updated: 0, repos: [] };

  if (teamId) {
    const repo = projectRepo(allRepos, teamId);
    if (!repo) return result;
    const one = await syncRepoIssuesForTeam(wsId, repo, teamId, actorUid, { full: options.full ?? true });
    if (one) {
      result.synced += one.synced;
      result.created += one.created;
      result.updated += one.updated;
      result.repos.push(one.slug);
    }
    return result;
  }

  const teamSnap = await db.collection(`workspaces/${wsId}/teams`).limit(100).get();
  const activeTeamIds = teamSnap.docs.filter((d) => !d.get('archivedAt')).map((d) => d.id);
  for (const repo of allRepos) {
    if (repo.githubIssueSync?.enabled === false) continue;
    const rawSlug = githubSlugOf(repo.repoUrl);
    if (!rawSlug) continue;
    const targetTeams = repo.teamIds.length ? repo.teamIds.filter((id) => activeTeamIds.includes(id)) : activeTeamIds;
    if (!targetTeams.length) continue;
    let api: GithubApi;
    try {
      api = await repositoryApi(rawSlug);
    } catch {
      continue;
    }
    for (const tid of targetTeams) {
      try {
        const one = await syncRepoIssuesForTeam(wsId, repo, tid, actorUid, { full: options.full, api });
        if (one) {
          result.synced += one.synced;
          result.created += one.created;
          result.updated += one.updated;
          if (!result.repos.includes(one.slug)) result.repos.push(one.slug);
        }
      } catch (e) {
        console.warn(`GitHub issue sync failed for ${rawSlug} (team ${tid})`, e instanceof Error ? e.message : e);
      }
    }
  }
  return result;
}

/** Background periodic sync across all workspaces with GitHub repositories connected. */
export async function sweepGithubIssues(limit = 50): Promise<{ synced: number; created: number; updated: number }> {
  const snap = await db.collectionGroup('agentRepos').limit(limit).get();
  const actorUid = db.engine.meta('user') || OWNER_UID;
  let synced = 0;
  let created = 0;
  let updated = 0;

  // Group repos by workspace so we can reuse team lists and API clients.
  const byWorkspace = new Map<string, AgentRepo[]>();
  for (const doc of snap.docs) {
    const wsId = doc.ref.parent.parent?.id;
    if (!wsId) continue;
    const repo = { ...(doc.data() as AgentRepo), id: doc.id };
    if (repo.githubIssueSync?.enabled === false) continue;
    if (!githubSlugOf(repo.repoUrl)) continue;
    byWorkspace.set(wsId, [...(byWorkspace.get(wsId) ?? []), repo]);
  }

  for (const [wsId, repos] of byWorkspace) {
    if (await isWorkspacePaused(wsId)) continue;
    const teamSnap = await db.collection(`workspaces/${wsId}/teams`).limit(100).get();
    const activeTeamIds = teamSnap.docs.filter((d) => !d.get('archivedAt')).map((d) => d.id);
    for (const repo of repos) {
      const rawSlug = githubSlugOf(repo.repoUrl);
      if (!rawSlug) continue;
      const targetTeams = repo.teamIds.length ? repo.teamIds.filter((id) => activeTeamIds.includes(id)) : activeTeamIds;
      if (!targetTeams.length) continue;
      let api: GithubApi;
      try {
        api = await repositoryApi(rawSlug);
      } catch {
        // GitHub CLI not signed in or token unavailable: skip quietly.
        continue;
      }
      for (const teamId of targetTeams) {
        try {
          const one = await syncRepoIssuesForTeam(wsId, repo, teamId, actorUid, { api });
          if (one) {
            synced += one.synced;
            created += one.created;
            updated += one.updated;
          }
        } catch (e) {
          console.warn(`GitHub issue sync failed for ${rawSlug}`, e instanceof Error ? e.message : e);
        }
      }
    }
  }
  return { synced, created, updated };
}

/**
 * Two-way sync: when a person (or agent/automation) changes a synced task's status category in Brainiac,
 * push the corresponding open/closed state back to GitHub.
 */
export async function syncBrainiacStatusToGithub(
  wsId: string,
  issueId: string,
  before: Partial<Issue> & { lastVia?: string } | undefined,
  after: Partial<Issue> & { lastVia?: string; lastActorId?: string } | undefined,
): Promise<void> {
  if (!before || !after || !after.githubIssue) return;
  if (after.lastVia === 'github') return;
  if (!after.statusCategory || before.statusCategory === after.statusCategory) return;
  if (await isWorkspacePaused(wsId)) return;

  const gh = after.githubIssue;
  const desired = githubStateForCategory(after.statusCategory);
  const currentReason = gh.stateReason ?? (gh.state === 'closed' ? 'completed' : null);
  if (gh.state === desired.state && (desired.state === 'open' || currentReason === desired.state_reason)) return;

  try {
    const api = await repositoryApi(gh.repo);
    const res = await api.call<{ state?: string; state_reason?: string | null; updated_at?: string }>(
      `/issues/${gh.number}`,
      'PATCH',
      desired,
    );
    if (res.status !== 200) {
      console.warn(`GitHub issue #${gh.number} status update failed (${res.status})`);
      return;
    }
    const t = now();
    const updatedGh: GithubIssueRef = {
      ...gh,
      state: desired.state,
      stateReason: desired.state_reason,
      syncedAt: t,
      ...(res.data?.updated_at ? { githubUpdatedAt: Date.parse(res.data.updated_at) || t } : {}),
    };
    await db.doc(`workspaces/${wsId}/issues/${issueId}`).update({
      githubIssue: updatedGh,
      updatedAt: t,
      lastActorId: after.lastActorId ?? OWNER_UID,
      lastVia: 'github',
    });
  } catch (e) {
    console.warn(`GitHub issue #${gh.number} status push failed`, e instanceof Error ? e.message : e);
  }
}
