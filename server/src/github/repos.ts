/**
 * The repositories of the signed-in GitHub account, and the calls that raise and merge pull requests on them.
 */
import type { RepoAccess, RunPullRequest } from '@brainiac/domain';
import { AppError } from '../core/errors.js';
import { githubToken } from './connect.js';
import { githubHeaders, githubHttp, type HttpRequest } from './http.js';

export interface GithubRepo { fullName: string; url: string; defaultBranch: string; private: boolean }

/** The 100 most recently pushed repositories this account can push to. */
export async function listGithubRepos(): Promise<GithubRepo[]> {
  const res = await githubHttp({ url: 'https://api.github.com/user/repos?per_page=100&sort=pushed', method: 'GET', headers: githubHeaders(await githubToken()) });
  if (res.status >= 400) throw new AppError('failed-precondition', `GitHub didn’t list your repositories (${res.status}). Connect GitHub again.`);
  const repos = JSON.parse(res.text) as { full_name: string; html_url: string; default_branch: string; private: boolean; permissions?: { push?: boolean } }[];
  return repos.filter((r) => r.permissions?.push).map((r) => ({ fullName: r.full_name, url: r.html_url, defaultBranch: r.default_branch, private: r.private }));
}

export interface GithubApi {
  slug: string;
  /** `path` is relative to the repository. */
  call<T>(path: string, method?: HttpRequest['method'] | 'PUT', body?: unknown): Promise<{ status: number; data: T }>;
}

/**
 * The repository's name today. A renamed or moved one answers its old name with a redirect, which the client never
 * follows by itself; calls that change something (raising, merging) would be refused.
 */
async function currentSlug(slug: string, token: string) {
  const get = (url: string) => githubHttp({ url, method: 'GET', headers: githubHeaders(token) });
  const first = await get(`https://api.github.com/repos/${slug}`);
  const moved = [301, 302, 307].includes(first.status) ? first.headers.location : undefined;
  if (!moved?.startsWith('https://api.github.com/')) return slug;
  const res = await get(moved);
  const name = res.status === 200 ? (JSON.parse(res.text) as { full_name?: string }).full_name : undefined;
  return name?.toLowerCase() ?? slug;
}

/** Calls on one repository, as the GitHub account signed in on this PC. */
export async function repositoryApi(slug: string): Promise<GithubApi> {
  const token = await githubToken();
  slug = await currentSlug(slug, token);
  return {
    slug,
    async call<T>(path: string, method: HttpRequest['method'] | 'PUT' = 'GET', body?: unknown) {
      const res = await githubHttp({
        url: `https://api.github.com/repos/${slug}${path}`, method: method as HttpRequest['method'], headers: githubHeaders(token),
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      let data: unknown = null;
      try { data = JSON.parse(res.text); } catch { /* empty body */ }
      return { status: res.status, data: data as T };
    },
  };
}

/** What the signed-in account may do on each repository. A failed check is `unknown`, never a refusal. */
export async function repositoryAccess(repoUrls: string[]): Promise<Record<string, RepoAccess>> {
  const token = await githubToken().catch(() => null);
  const check = async (url: string): Promise<RepoAccess> => {
    const slug = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/i.exec(url)?.[1];
    if (!token || !slug) return 'unknown';
    const res = await githubHttp({ url: `https://api.github.com/repos/${slug}`, method: 'GET', headers: githubHeaders(token) }).catch(() => null);
    if (res?.status === 404) return 'none';
    if (res?.status !== 200) return 'unknown';
    return (JSON.parse(res.text) as { permissions?: { push?: boolean } }).permissions?.push ? 'push' : 'read';
  };
  return Object.fromEntries(await Promise.all(repoUrls.map(async (url) => [url, await check(url)] as const)));
}

/** GitHub's own explanation, safe to show. */
export function githubError(what: string, res: { status: number; data: unknown }): AppError {
  const message = (res.data as { message?: unknown; errors?: { message?: string }[] } | null);
  const detail = message?.errors?.map((e) => e.message).filter(Boolean).join('; ') || (typeof message?.message === 'string' ? message.message : '');
  return new AppError('failed-precondition', `${what} (${res.status})${detail ? `: ${detail.slice(0, 300)}` : ''}`);
}

interface GithubPull {
  number: number; html_url: string; state: string; merge_commit_sha?: string | null; merged?: boolean; draft?: boolean; mergeable_state?: string;
  head: { ref: string; sha: string; repo: { full_name: string } | null }; base: { ref: string };
}

export type PullState = Omit<RunPullRequest, 'updatedAt'> & { headRef: string; headRepo: string };

/** The pull request with the result of its checks. */
export async function pullState(api: GithubApi, number: number): Promise<PullState> {
  // GitHub works out mergeability lazily: the first read of a pull request often has no mergeable_state yet.
  // Ask again a few times, otherwise the Merge button stays disabled as "still working out".
  let res = await api.call<GithubPull>(`/pulls/${number}`);
  for (let attempt = 0; attempt < 3 && res.status === 200 && !res.data.mergeable_state && !res.data.draft && res.data.state === 'open'; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    res = await api.call<GithubPull>(`/pulls/${number}`);
  }
  if (res.status !== 200) throw githubError('GitHub didn’t return the pull request', res);
  const pr = res.data;
  const [runs, statuses] = await Promise.all([
    api.call<{ check_runs?: { status: string; conclusion: string | null }[] }>(`/commits/${pr.head.sha}/check-runs?per_page=100`),
    api.call<{ state?: string; total_count?: number }>(`/commits/${pr.head.sha}/status`),
  ]);
  const checkRuns = runs.data?.check_runs ?? [];
  const contexts = statuses.data?.total_count ?? 0;
  const failing = checkRuns.some((c) => ['failure', 'timed_out', 'cancelled', 'action_required'].includes(c.conclusion ?? ''))
    || (contexts > 0 && ['failure', 'error'].includes(statuses.data?.state ?? ''));
  const pending = checkRuns.some((c) => c.status !== 'completed') || (contexts > 0 && statuses.data?.state === 'pending');
  return {
    number: pr.number, url: pr.html_url, base: pr.base.ref, headSha: pr.head.sha, headRef: pr.head.ref,
    headRepo: (pr.head.repo?.full_name ?? '').toLowerCase(),
    state: pr.merged ? 'merged' : pr.state === 'open' ? 'open' : 'closed',
    checks: failing ? 'failing' : pending ? 'pending' : checkRuns.length || contexts ? 'passing' : 'none',
    mergeableState: pr.draft ? 'draft' : pr.mergeable_state ?? 'unknown',
    ...(pr.merged && pr.merge_commit_sha ? { mergeSha: pr.merge_commit_sha } : {}),
  };
}

/** How the build of one commit on a base branch went. A cancelled job says nothing either way. */
export async function commitBuild(api: GithubApi, sha: string): Promise<NonNullable<RunPullRequest['build']>> {
  const [runs, statuses] = await Promise.all([
    api.call<{ check_runs?: { status: string; conclusion: string | null }[] }>(`/commits/${sha}/check-runs?per_page=100`),
    api.call<{ state?: string; total_count?: number }>(`/commits/${sha}/status`),
  ]);
  if (runs.status !== 200) throw githubError('GitHub didn’t return the build', runs);
  const checks = (runs.data?.check_runs ?? []).filter((c) => c.conclusion !== 'cancelled');
  const contexts = statuses.data?.total_count ?? 0;
  if (checks.some((c) => ['failure', 'timed_out'].includes(c.conclusion ?? '')) || (contexts > 0 && ['failure', 'error'].includes(statuses.data?.state ?? ''))) return 'failing';
  if (checks.some((c) => c.status !== 'completed') || (contexts > 0 && statuses.data?.state === 'pending')) return 'pending';
  return checks.length || contexts ? 'passing' : 'none';
}
