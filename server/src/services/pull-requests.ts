/**
 * Pull requests for agent runs (docs/AGENT_RUNS.md): a person raises one into the branch they choose,
 * follows its checks and merges it. Brainiac acts on GitHub only for the workspace's repositories, only
 * on the run's own branch, and never around branch protection.
 */
import type { AgentRepo, AgentRun, FollowUpKind, MergeMethod, RunPullRequest } from '@brainiac/domain';
import { CHECKS_SETTLE_MS, mergeBlocker, prNumberFromUrl, repoSlug, statusTransitionPatch, type Issue, type WorkflowStatus } from '@brainiac/domain';
import { db, now } from '../core/admin.js';
import { audit } from '../core/audit.js';
import { isOthers } from '../platform/auth.js';
import { assertCanSeeTeam, authorize, isWorkspacePaused, type Actor, type WorkspaceContext } from '../core/authz.js';
import { AppError } from '../core/errors.js';
import { commitBuild, githubError, pullState, repositoryApi, type GithubApi, type PullState } from '../github/repos.js';
import {
  AGENT_ACTOR_ID, addEvent, agentComment, briefsCol, findBacklogStatus, findBlockedStatus, findReviewStatus, notify, prepareDispatch, reposCol, runsCol, publicRun,
} from './agents.js';

interface Loaded { ctx: WorkspaceContext; run: AgentRun; api: GithubApi; slug: string }

/** `write`: raising and merging are for the developer the run worked for, and admins. */
async function load(actor: Actor, ws: string, runId: string, write: boolean): Promise<Loaded> {
  if (write && actor.token) throw new AppError('permission-denied', 'Pull requests are raised and merged from a signed-in Brainiac session');
  const ctx = await authorize(actor, ws, write ? 'agents.merge' : 'issues.read');
  const run = (await runsCol(ws).doc(runId).get()).data() as AgentRun | undefined;
  if (!run) throw new AppError('not-found', 'Run not found');
  assertCanSeeTeam(ctx, run.teamId, run.teamPrivate);
  if (write && run.runAsUserId !== actor.uid && !ctx.permissions.has('members.manage')) {
    throw new AppError('permission-denied', 'Only the developer this run worked for, or an admin, can do that');
  }
  const repo = (await reposCol(ws).doc(run.repoId).get()).data() as AgentRepo | undefined;
  const slug = repo && /^https:\/\/github\.com\//i.test(repo.repoUrl) ? repoSlug(repo.repoUrl) : null;
  if (!slug) throw new AppError('failed-precondition', 'Pull requests from Brainiac work with GitHub repositories only');
  const api = await repositoryApi(slug);
  return { ctx, run, slug: api.slug, api };
}

const requireReady = (run: AgentRun) => {
  if (run.status !== 'review') throw new AppError('failed-precondition', 'The agent has not finished this run');
};

export async function listBranches(actor: Actor, ws: string, runId: string) {
  const { api, run } = await load(actor, ws, runId, false);
  const res = await api.call<{ name: string }[]>('/branches?per_page=100');
  if (res.status !== 200) throw githubError('GitHub didn’t list the branches', res);
  const names = res.data.map((b) => b.name).filter((n) => n !== run.branch);
  if (!names.includes(run.baseBranch)) names.unshift(run.baseBranch);
  return { branches: names, default: run.baseBranch };
}

/** What choosing another base would add: commits on the branch the agent started from that the base lacks. */
export async function compareBranch(actor: Actor, ws: string, runId: string, base: string) {
  const { api, run } = await load(actor, ws, runId, false);
  if (base === run.baseBranch) return { extra: 0, commits: [] as string[] };
  const res = await api.call<{ ahead_by?: number; commits?: { commit: { message: string } }[] }>(`/compare/${encodeURIComponent(base)}...${encodeURIComponent(run.baseBranch)}`);
  if (res.status !== 200) throw githubError('GitHub couldn’t compare the branches', res);
  return {
    extra: res.data.ahead_by ?? 0,
    commits: (res.data.commits ?? []).slice(-10).map((c) => c.commit.message.split('\n')[0]!.slice(0, 120)),
  };
}

export async function raisePr(actor: Actor, ws: string, input: { runId: string; base: string; title: string; body: string }) {
  const loaded = await load(actor, ws, input.runId, true);
  const { api, run, slug } = loaded;
  requireReady(run);
  if (input.base === run.branch) throw new AppError('invalid-argument', 'Choose a different base branch');
  if (run.pr?.state === 'open') throw new AppError('already-exists', 'This run already has an open pull request');
  const created = await api.call<{ number?: number }>('/pulls', 'POST', { title: input.title, body: input.body, head: run.branch, base: input.base });
  let number = created.status === 201 ? created.data.number : undefined;
  if (!number) {
    // GitHub answers 422 when one is already open for the branch (raised outside Brainiac): adopt it.
    const open = await api.call<{ number: number }[]>(`/pulls?state=open&head=${encodeURIComponent(`${slug.split('/')[0]}:${run.branch}`)}`);
    number = open.status === 200 ? open.data[0]?.number : undefined;
    if (!number) throw githubError('GitHub didn’t open the pull request', created);
  }
  const state = await pullState(api, number);
  await apply(ws, run.id, slug, state, actor.uid);
  await audit(ws, actor, 'agent_run.pr_raised', 'agentRun', run.id, { number: state.number, base: state.base });
  return { number: state.number, url: state.url, base: state.base };
}

/** Which PR the run has: the one Brainiac raised, or one the agent reported for the run's own branch. */
function prNumber(run: AgentRun): number | null {
  return run.pr?.number ?? (run.prUrl ? prNumberFromUrl(run.prUrl) : null);
}

async function current(api: GithubApi, run: AgentRun, slug: string): Promise<PullState> {
  const number = prNumber(run);
  if (!number) throw new AppError('failed-precondition', 'This run has no pull request yet');
  const state = await pullState(api, number);
  // A reported URL is only a hint: it must be a pull request of this repository from this run's branch.
  if (state.headRef !== run.branch || state.headRepo !== slug) throw new AppError('failed-precondition', 'That pull request is not from this run’s branch');
  return state;
}

export async function refreshPr(actor: Actor, ws: string, runId: string) {
  const { api, run, slug } = await load(actor, ws, runId, false);
  await apply(ws, run.id, slug, await current(api, run, slug), null);
  return { ok: true as const };
}

export async function mergePr(actor: Actor, ws: string, input: { runId: string; method: MergeMethod; headSha: string }) {
  const { api, run, slug } = await load(actor, ws, input.runId, true);
  const state = await current(api, run, slug);
  if (state.headSha !== input.headSha) {
    await apply(ws, run.id, slug, state, null);
    throw new AppError('failed-precondition', 'The branch changed since you looked. Check it and merge again.');
  }
  const blocker = mergeBlocker(state);
  if (blocker) {
    await apply(ws, run.id, slug, state, null);
    throw new AppError('failed-precondition', blocker);
  }
  const res = await api.call<{ sha?: string }>(`/pulls/${state.number}/merge`, 'PUT', { merge_method: input.method, sha: input.headSha });
  if (res.status !== 200) throw githubError('GitHub didn’t merge it', res);
  await audit(ws, actor, 'agent_run.pr_merged', 'agentRun', run.id, { number: state.number, base: state.base, method: input.method });
  await apply(ws, run.id, slug, { ...state, state: 'merged', ...(res.data?.sha ? { mergeSha: res.data.sha } : {}) }, actor.uid);
  // The pull request closes with the merge; its branch is no longer needed on GitHub.
  if (run.branch !== state.base) {
    const del = await api.call(`/git/refs/heads/${run.branch.split('/').map(encodeURIComponent).join('/')}`, 'DELETE').catch(() => null);
    // 404/422: already gone (automatic branch deletion on the repository).
    if (del && ![204, 404, 422].includes(del.status)) console.warn(`${run.identifier}: the branch ${run.branch} could not be deleted (${del.status})`);
  }
  return { ok: true as const };
}

/** A task put into a completed status by a person merges its open pull request. */
export async function mergeOnDone(
  ws: string, issueId: string,
  before: { statusCategory?: string } | undefined, after: { statusCategory?: string; lastVia?: string } | undefined,
) {
  if (!before || !after || after.statusCategory !== 'completed' || before.statusCategory === 'completed' || after.lastVia === 'agent') return;
  const brief = await briefsCol(ws).doc(issueId).get();
  const runId = brief.get('lastRunId') as string | undefined;
  if (!runId) return;
  const run = (await runsCol(ws).doc(runId).get()).data() as AgentRun | undefined;
  if (!run || run.issueId !== issueId || run.pr?.state === 'merged' || run.pr?.state === 'closed' || (!run.pr && !run.prUrl)) return;
  const actor: Actor = { uid: run.runAsUserId, email: null, via: 'web' };
  try {
    if (await isWorkspacePaused(ws)) return;
    const { api, run: fresh, slug } = await load(actor, ws, runId, true);
    const state = await current(api, fresh, slug);
    await apply(ws, runId, slug, state, null);
    if (state.state === 'open') await mergePr(actor, ws, { runId, method: 'squash', headSha: state.headSha });
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    await db.runTransaction(async (tx) => {
      agentComment(tx, ws, issueId, `**The pull request was not merged.** ${why}\nThe task is Done, but its branch \`${run.branch}\` is still open: merge it from the task's agent panel.`, now());
    });
  }
}

/** Looks at open pull requests again, so failing or passing checks move the task without anyone opening it. */
export async function sweepOpenPrs(limit = 50) {
  const open = await db.collectionGroup('agentRuns').where('pr.state', '==', 'open').limit(limit).get();
  for (const doc of open.docs) {
    const ws = doc.ref.parent.parent!.id;
    const run = doc.data() as AgentRun;
    if (isOthers(run.requestedBy)) continue; // a teammate's PC checks its own
    if (run.status !== 'review') continue;
    try {
      if (await isWorkspacePaused(ws)) continue;
      const repo = (await reposCol(ws).doc(run.repoId).get()).data() as AgentRepo | undefined;
      const slug = repo ? repoSlug(repo.repoUrl) : null;
      if (!slug) continue;
      const api = await repositoryApi(slug);
      await apply(ws, run.id, api.slug, await current(api, run, api.slug), null);
    } catch (e) {
      console.warn(`${run.identifier}: the pull request could not be checked`, e instanceof Error ? e.message : e);
    }
  }
}

/** A build that passes this soon may still have a queued job to come. */
const BUILD_SETTLE = 30 * 60_000;
const BUILD_GIVE_UP = 24 * 60 * 60_000;

/** Watches the build of merged commits; a failing one sends its task back to the Backlog. */
export async function sweepMergedBuilds(limit = 50) {
  const merged = await db.collectionGroup('agentRuns').where('pr.build', '==', 'pending').limit(limit).get();
  for (const doc of merged.docs) {
    const ws = doc.ref.parent.parent!.id;
    const run = doc.data() as AgentRun;
    if (isOthers(run.requestedBy)) continue;
    try {
      if (await isWorkspacePaused(ws)) continue;
      const repo = (await reposCol(ws).doc(run.repoId).get()).data() as AgentRepo | undefined;
      const slug = repo ? repoSlug(repo.repoUrl) : null;
      if (!slug || !run.pr?.mergeSha) continue;
      const api = await repositoryApi(slug);
      let build = await commitBuild(api, run.pr.mergeSha);
      const age = now() - (run.pr.mergedAt ?? 0);
      if (build !== 'failing') {
        if (age > BUILD_GIVE_UP) build = build === 'passing' ? 'passing' : 'none';
        else if (age < BUILD_SETTLE || build !== 'passing') continue;
        await doc.ref.update({ 'pr.build': build });
        continue;
      }
      // A base branch that was already broken is not this task's doing.
      const commit = await api.call<{ parents?: { sha: string }[] }>(`/commits/${run.pr.mergeSha}`);
      const parent = commit.data?.parents?.[0]?.sha;
      await buildFailed(ws, run.id, !!parent && await commitBuild(api, parent) === 'failing');
    } catch (e) {
      console.warn(`${run.identifier}: the build could not be checked`, e instanceof Error ? e.message : e);
    }
  }
}

async function buildFailed(ws: string, runId: string, brokenBefore: boolean) {
  const ref = runsCol(ws).doc(runId);
  await db.runTransaction(async (tx) => {
    const run = (await tx.get(ref)).data() as AgentRun | undefined;
    if (!run?.pr || run.pr.build !== 'pending') return;
    const t = now();
    const issueRef = db.doc(`workspaces/${ws}/issues/${run.issueId}`);
    const issue = (await tx.get(issueRef)).data() as Issue | undefined;
    const brief = await tx.get(briefsCol(ws).doc(run.issueId));
    // A newer run on the task has it now.
    const mine = brief.get('lastRunId') === run.id && !brokenBefore && !!issue && (issue.statusCategory === 'completed' || issue.statusCategory === 'started');
    const backlog = mine ? await findBacklogStatus(tx, ws, issue.teamId) : undefined;
    tx.update(ref, { 'pr.build': 'failing', updatedAt: t });
    const where = `\`${run.pr.base}\` after merging pull request #${run.pr.number}`;
    const message = brokenBefore ? `The build on ${where} is failing, as it already was before this merge` : `The build failed on ${where}`;
    addEvent(tx, ref, { kind: 'error', message }, t);
    agentComment(tx, ws, run.issueId, `**${message}.**\n${run.pr.url}`, t);
    notify(tx, ws, [run.requestedBy, run.runAsUserId], run, `Build failed after merging ${run.identifier}`, t);
    if (issue && backlog) tx.update(issueRef, { statusId: backlog, ...statusTransitionPatch(issue, 'backlog', t), updatedAt: t, lastActorId: AGENT_ACTOR_ID, lastVia: 'agent' });
  });
}

/** Records the pull request on the run; merging closes the task. */
async function apply(ws: string, runId: string, slug: string, state: PullState, actorUid: string | null) {
  const ref = runsCol(ws).doc(runId);
  const { headRef: _r, headRepo: _h, ...fields } = state;
  await db.runTransaction(async (tx) => {
    const run = (await tx.get(ref)).data() as AgentRun | undefined;
    if (!run) return;
    const t = now();
    const before = run.pr ?? null;
    const changed = before?.number !== state.number || before.state !== state.state;
    const issueRef = db.doc(`workspaces/${ws}/issues/${run.issueId}`);
    let done: WorkflowStatus | undefined;
    let issue: Issue | undefined;
    if (changed && state.state === 'merged') {
      issue = (await tx.get(issueRef)).data() as Issue | undefined;
      if (issue && issue.statusCategory !== 'completed' && issue.statusCategory !== 'canceled') {
        const statuses = await tx.get(db.collection(`workspaces/${ws}/statuses`).where('teamId', '==', issue.teamId).limit(100));
        done = statuses.docs.map((d) => ({ ...(d.data() as WorkflowStatus), id: d.id }))
          .filter((s) => s.category === 'completed').sort((a, b) => a.position - b.position)[0];
      }
    }
    // A merge starts watching the build of the commit it made; later reads keep what was found.
    const sha = before?.mergeSha ?? fields.mergeSha;
    const headSeenAt = before?.headSha === state.headSha && before.headSeenAt ? before.headSeenAt : t;
    const pr: RunPullRequest = {
      ...fields, updatedAt: t, headSeenAt,
      ...(state.state === 'open' && state.checks === 'none' && t - headSeenAt < CHECKS_SETTLE_MS ? { settling: true } : {}),
      ...(state.state === 'merged' && sha ? { mergeSha: sha, mergedAt: before?.mergedAt ?? t, build: before?.build ?? 'pending' } : {}),
    };
    // The task goes to the review status only once the Merge button is on: checks done, no conflicts, nothing GitHub still waits for.
    let review: Awaited<ReturnType<typeof findReviewStatus>> = null;
    if (!mergeBlocker(pr) && run.status === 'review'
      // A newer run on the task (still working, or failed and Blocked) decides its status.
      && (await tx.get(briefsCol(ws).doc(run.issueId))).get('lastRunId') === run.id) {
      issue ??= (await tx.get(issueRef)).data() as Issue | undefined;
      const repo = (await tx.get(reposCol(ws).doc(run.repoId))).data() as AgentRepo | undefined;
      if (issue && issue.statusCategory !== 'completed' && issue.statusCategory !== 'canceled') review = await findReviewStatus(tx, ws, issue, repo?.reviewStatusName);
    }
    // Tests that fail on the pull request block the task, once per push: moving it back by hand sticks.
    // So does closing it without merging.
    const failing = state.state === 'open' && state.checks === 'failing' && (before?.checks !== 'failing' || before.headSha !== state.headSha);
    let blocked: string | undefined;
    if (failing || (changed && state.state === 'closed')) {
      issue ??= (await tx.get(issueRef)).data() as Issue | undefined;
      // Last read: it writes the status for a team that has none yet.
      if (issue && (issue.statusCategory === 'started' || issue.statusCategory === 'unstarted')) blocked = await findBlockedStatus(tx, ws, issue.teamId);
    }
    tx.update(ref, { pr, prUrl: state.url, updatedAt: t, ...(changed && state.state === 'merged' ? { cleanupWorktree: true } : {}) });
    if (review && issue) {
      tx.update(issueRef, { statusId: review.id, ...statusTransitionPatch(issue, review.category, t, { statusName: review.name, isReview: true }), updatedAt: t, lastActorId: AGENT_ACTOR_ID, lastVia: 'agent' });
    }
    if (issue && blocked) tx.update(issueRef, { statusId: blocked, ...statusTransitionPatch(issue, 'blocked', t), updatedAt: t, lastActorId: AGENT_ACTOR_ID, lastVia: 'agent' });
    if (failing) {
      agentComment(tx, ws, run.issueId, `**Tests are failing** on pull request #${state.number}. Open the task to have the agent fix it.\n${state.url}`, t);
      notify(tx, ws, [run.requestedBy, run.runAsUserId], run, `Tests are failing on ${run.identifier}`, t);
    }
    if (!changed) return;
    const word = state.state === 'open' ? `opened into \`${state.base}\`` : state.state === 'merged' ? `merged into \`${state.base}\`` : 'closed without merging';
    addEvent(tx, ref, { kind: 'pr', message: `Pull request #${state.number} ${word}` }, t);
    const headline = state.state === 'merged' ? `**Done** · pull request #${state.number} ${word}` : `Pull request #${state.number} ${word}`;
    const changes = state.state === 'merged' && run.summary ? `\n\n**What changed**\n${run.summary.slice(0, 3000)}` : '';
    agentComment(tx, ws, run.issueId, `${headline}\n${state.url}${changes}`, t);
    notify(tx, ws, [run.requestedBy, run.runAsUserId].filter((u) => u !== actorUid), run, `Pull request ${state.state === 'open' ? 'opened' : state.state} on ${run.identifier}`, t);
    if (done && issue) {
      tx.update(issueRef, { statusId: done.id, ...statusTransitionPatch(issue, done.category, t), updatedAt: t, lastActorId: AGENT_ACTOR_ID, lastVia: 'agent' });
    }
  });
}

/** A second agent pass over the run's branch: move it to another base, or fix checks and conflicts. */
export async function followUpRun(actor: Actor, ws: string, input: { runId: string; kind: FollowUpKind; base?: string }) {
  const ctx = await authorize(actor, ws, 'agents.run');
  const previous = (await runsCol(ws).doc(input.runId).get()).data() as AgentRun | undefined;
  if (!previous) throw new AppError('not-found', 'Run not found');
  assertCanSeeTeam(ctx, previous.teamId, previous.teamPrivate);
  requireReady(previous);
  const open = previous.pr?.state === 'open';
  if (input.kind === 'fix' && !open) throw new AppError('failed-precondition', 'There is no open pull request to fix');
  if (input.kind === 'rebase' && (open || !input.base)) throw new AppError('failed-precondition', 'Choose the new base branch before raising the pull request');
  const run = await db.runTransaction(async (tx) => {
    const issue = (await tx.get(db.doc(`workspaces/${ws}/issues/${previous.issueId}`))).data() as Issue | undefined;
    if (!issue) throw new AppError('not-found', 'Issue not found');
    const plan = await prepareDispatch(tx, ctx, { ...issue, id: previous.issueId }, {
      via: 'web', requestedBy: actor.uid,
      followUp: { kind: input.kind, previous, baseBranch: input.kind === 'rebase' ? input.base! : previous.pr!.base },
    });
    plan.write();
    return plan.run;
  });
  await audit(ws, actor, 'agent_run.started', 'agentRun', run.id, { issueId: run.issueId, followUp: input.kind });
  return publicRun(run);
}
