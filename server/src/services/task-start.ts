/**
 * "Move a task to In progress and the agent takes it": which code a project uses, the branch the work is merged
 * into, and starting the run on the caller's own PC.
 */
import { agentRepoInputSchema, projectRepo, repoSlug, statusTransitionPatch, type AgentKind, type AgentRepo, type Issue } from '@brainiac/domain';
import { db, now } from '../core/admin.js';
import { audit } from '../core/audit.js';
import { assertCanSeeTeam, authorize, type Actor } from '../core/authz.js';
import { AppError } from '../core/errors.js';
import { githubError, repositoryApi } from '../github/repos.js';
import { syncWorkspaceGithubIssues } from '../github/issues.js';
import { devicesCol, prepareDispatch, publicRun, reposCol } from './agents.js';

const repos = async (ws: string): Promise<AgentRepo[]> =>
  (await reposCol(ws).limit(50).get()).docs.map((d) => ({ ...(d.data() as AgentRepo), id: d.id }));

function slugOf(repoUrl: string) {
  const slug = /^https:\/\/github\.com\//i.test(repoUrl) ? repoSlug(repoUrl) : null;
  if (!slug) throw new AppError('invalid-argument', 'Choose a GitHub repository');
  return slug;
}

/** The repository a project's tasks are worked on in. */
export async function setProjectCode(actor: Actor, ws: string, input: { teamId: string; repoUrl: string; defaultBranch: string; agent: AgentKind }) {
  const ctx = await authorize(actor, ws, 'agents.run');
  const team = await db.doc(`workspaces/${ws}/teams/${input.teamId}`).get();
  if (!team.exists) throw new AppError('not-found', 'Project not found');
  assertCanSeeTeam(ctx, input.teamId, team.get('private') === true);
  const slug = slugOf(input.repoUrl);
  const all = await repos(ws);
  const found = all.find((r) => repoSlug(r.repoUrl) === slug);
  const others = all.filter((r) => r !== found && r.teamIds.includes(input.teamId));
  const t = now();
  const batch = db.batch();
  // A repository for every project stays that way unless this project has to move off another one.
  const teamIds = found && !found.teamIds.length && !others.length ? [] : [...new Set([...(found?.teamIds ?? []), input.teamId])];
  const ref = found ? reposCol(ws).doc(found.id) : reposCol(ws).doc();
  if (found) batch.update(ref, { teamIds, defaultBranch: input.defaultBranch, agent: input.agent, updatedAt: t });
  else {
    const fields = agentRepoInputSchema.parse({
      name: slug.split('/')[1]!, repoUrl: `https://github.com/${slug}`, defaultBranch: input.defaultBranch, agent: input.agent, teamIds,
      githubIssueSync: { enabled: true, statusMap: {} },
    });
    batch.create(ref, { id: ref.id, ...fields, createdBy: actor.uid, createdAt: t, updatedAt: t });
  }
  await batch.commit();
  await audit(ws, actor, 'agent_repo.project_set', 'agentRepo', ref.id, { teamId: input.teamId });
  // Immediately import GitHub issues from the newly connected repository in the background.
  void syncWorkspaceGithubIssues(ws, actor.uid, input.teamId, { full: true }).catch((e: unknown) =>
    console.warn(`Initial GitHub issue sync failed for ${slug}`, e instanceof Error ? e.message : e),
  );
  return { repoId: ref.id };
}

/** The branches work can start from and be merged into. */
export async function listRepoBranches(actor: Actor, ws: string, repoUrl: string) {
  await authorize(actor, ws, 'agents.run');
  const api = await repositoryApi(slugOf(repoUrl));
  const [list, repo] = await Promise.all([api.call<{ name: string }[]>('/branches?per_page=100'), api.call<{ default_branch?: string }>('')]);
  if (list.status !== 200) throw githubError('GitHub didn’t list the branches', list);
  const branches = list.data.map((b) => b.name);
  return { branches, default: repo.data?.default_branch ?? branches[0] ?? 'main' };
}

/** Starts the project's agent on the caller's PC. When it finishes, Brainiac raises the pull request. */
export async function startTask(actor: Actor, ws: string, input: { issueId: string; fromStatusId?: string | null; agent?: AgentKind | undefined }) {
  const ctx = await authorize(actor, ws, 'agents.run');
  const mine = (await devicesCol(ws).where('createdBy', '==', actor.uid).limit(10).get()).docs.find((d) => d.get('adapter') === 'command');
  if (!mine) throw new AppError('failed-precondition', 'Connect this PC first: open the task in the Brainiac desktop app');
  const list = await repos(ws);
  const run = await db.runTransaction(async (tx) => {
    const issueRef = db.doc(`workspaces/${ws}/issues/${input.issueId}`);
    const data = (await tx.get(issueRef)).data() as (Issue & { teamPrivate?: boolean }) | undefined;
    if (!data || data.deletedAt != null) throw new AppError('not-found', 'Issue not found');
    const issue = { ...data, id: input.issueId };
    assertCanSeeTeam(ctx, issue.teamId, issue.teamPrivate !== false);
    const repo = projectRepo(list, issue.teamId);
    if (!repo) throw new AppError('failed-precondition', 'Choose this project’s code first');
    // A task that wasn't being worked on moves to In progress with its agent; canceling puts it back.
    const waiting = ['backlog', 'unstarted', 'blocked'].includes(issue.statusCategory);
    const next = waiting ? (await tx.get(db.collection(`workspaces/${ws}/statuses`).where('teamId', '==', issue.teamId).limit(100))).docs
      .filter((d) => d.get('category') === 'started').sort((a, b) => (a.get('position') as number) - (b.get('position') as number))[0] : undefined;
    const plan = await prepareDispatch(tx, ctx, issue, {
      via: 'web', requestedBy: actor.uid, runAsUserId: actor.uid, deviceId: mine.id, repoId: repo.id, agent: input.agent,
      autoPr: true, fromStatusId: input.fromStatusId ?? null,
    });
    plan.write();
    if (next) {
      const t = now();
      tx.update(issueRef, { statusId: next.id, ...statusTransitionPatch(issue, 'started', t), updatedAt: t, lastActorId: actor.uid, lastVia: 'web' });
    }
    return plan.run;
  });
  await audit(ws, actor, 'agent_run.started', 'agentRun', run.id, { issueId: run.issueId, inProgress: true });
  return publicRun(run);
}
