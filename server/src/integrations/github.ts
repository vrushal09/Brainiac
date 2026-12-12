/**
 * "Connect with Git": the repositories the signed-in person can see through vBot's GitHub App. The app only needs
 * read access to repository metadata; the user token is used for this one listing and then dropped.
 *
 * Raising and merging pull requests uses the app's own short-lived installation tokens, limited to one
 * repository. A workspace may only use a repository that one of its admins proved access to here (grant).
 */
import { createSign } from 'node:crypto';
import type { RunPullRequest } from '@yg/domain';
import { db, now } from '../core/admin.js';
import { AppError } from '../core/errors.js';
import { sha256 } from './crypto.js';
import { publicHttps, type Http, type HttpRequest } from './http.js';
import { oauthConfig } from './oauth.js';

export interface GithubRepo { fullName: string; url: string; defaultBranch: string; private: boolean }
interface SharedRepo extends GithubRepo { installationId: number; canPush: boolean }

const MAX_INSTALLATIONS = 10;

let httpImpl: Http = publicHttps;
/** Test hook. */
export function setGithubHttpForTests(h: Http) { httpImpl = h; }

export async function listGithubRepos(token: string): Promise<SharedRepo[]> {
  const get = async <T>(path: string): Promise<T> => {
    const res = await httpImpl({
      url: `https://api.github.com${path}`, method: 'GET',
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'vBot' },
    });
    if (res.status >= 400) throw new AppError('failed-precondition', `GitHub didn't share your repositories (${res.status})`);
    return JSON.parse(res.text) as T;
  };
  const { installations } = await get<{ installations: { id: number }[] }>(`/user/installations?per_page=${MAX_INSTALLATIONS}`);
  const pages = await Promise.all(installations.slice(0, MAX_INSTALLATIONS).map(async (i) => {
    const page = await get<{ repositories: { full_name: string; html_url: string; default_branch: string; private: boolean; permissions?: { push?: boolean; admin?: boolean } }[] }>(
      `/user/installations/${Number(i.id)}/repositories?per_page=100`,
    );
    return page.repositories.map((r) => ({
      fullName: r.full_name, url: r.html_url, defaultBranch: r.default_branch, private: r.private,
      installationId: Number(i.id), canPush: r.permissions?.push === true || r.permissions?.admin === true,
    }));
  }));
  return pages.flat().sort((a, b) => a.fullName.localeCompare(b.fullName));
}

// ---------------------------------------------------------------- grants

const grants = db.collection('_server/githubGrants/items');
const grantRef = (ws: string, slug: string) => grants.doc(sha256(`${ws}|${slug.toLowerCase()}`).slice(0, 40));

/** Remembers which repositories this workspace may raise pull requests on: ones its admin can push to. */
export async function saveGrants(ws: string, uid: string, repos: SharedRepo[]) {
  const mine = repos.filter((r) => r.canPush).slice(0, 400);
  if (!mine.length) return;
  const batch = db.batch();
  for (const r of mine) batch.set(grantRef(ws, r.fullName), { workspaceId: ws, slug: r.fullName.toLowerCase(), installationId: r.installationId, grantedBy: uid, createdAt: now() });
  await batch.commit();
}

// ---------------------------------------------------------------- app calls

const b64 = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');

function appJwt(): string {
  const app = oauthConfig().github;
  if (!app?.appId || !app.privateKey) throw new AppError('failed-precondition', 'Pull requests are not set up on this server (GitHub App id and private key)');
  const t = Math.floor(Date.now() / 1000);
  const unsigned = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({ iat: t - 60, exp: t + 540, iss: app.appId })}`;
  return `${unsigned}.${createSign('RSA-SHA256').update(unsigned).sign(app.privateKey).toString('base64url')}`;
}

export interface GithubApi {
  slug: string;
  /** `path` is relative to the repository. */
  call<T>(path: string, method?: HttpRequest['method'] | 'PUT', body?: unknown): Promise<{ status: number; data: T }>;
}

/** Calls scoped to one repository this workspace was granted. */
export async function repositoryApi(ws: string, slug: string): Promise<GithubApi> {
  const grant = await grantRef(ws, slug).get();
  if (!grant.exists || grant.get('workspaceId') !== ws) {
    throw new AppError('failed-precondition', 'Connect this repository with GitHub (Settings → Integrations) to raise pull requests');
  }
  const headers = (token: string) => ({
    Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'vBot', 'Content-Type': 'application/json',
  });
  const minted = await httpImpl({
    url: `https://api.github.com/app/installations/${Number(grant.get('installationId'))}/access_tokens`, method: 'POST', headers: headers(appJwt()),
    body: JSON.stringify({ repositories: [slug.split('/')[1]], permissions: { contents: 'write', pull_requests: 'write', checks: 'read', statuses: 'read' } }),
  });
  const token = minted.status < 300 ? (JSON.parse(minted.text) as { token?: string }).token : undefined;
  if (!token) throw new AppError('failed-precondition', 'GitHub refused access to this repository. Approve the new permissions for vBot’s GitHub App, then connect it again.');
  return {
    slug,
    async call<T>(path: string, method: HttpRequest['method'] | 'PUT' = 'GET', body?: unknown) {
      const res = await httpImpl({
        url: `https://api.github.com/repos/${slug}${path}`, method: method as HttpRequest['method'], headers: headers(token),
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      let data: unknown = null;
      try { data = JSON.parse(res.text); } catch { /* empty body */ }
      return { status: res.status, data: data as T };
    },
  };
}

/** GitHub's own explanation, safe to show. */
export function githubError(what: string, res: { status: number; data: unknown }): AppError {
  const message = (res.data as { message?: unknown; errors?: { message?: string }[] } | null);
  const detail = message?.errors?.map((e) => e.message).filter(Boolean).join('; ') || (typeof message?.message === 'string' ? message.message : '');
  return new AppError('failed-precondition', `${what} (${res.status})${detail ? `: ${detail.slice(0, 300)}` : ''}`);
}

interface GithubPull {
  number: number; html_url: string; state: string; merged?: boolean; draft?: boolean; mergeable_state?: string;
  head: { ref: string; sha: string; repo: { full_name: string } | null }; base: { ref: string };
}

export type PullState = Omit<RunPullRequest, 'updatedAt'> & { headRef: string; headRepo: string };

/** The pull request with the result of its checks. */
export async function pullState(api: GithubApi, number: number): Promise<PullState> {
  const res = await api.call<GithubPull>(`/pulls/${number}`);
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
  };
}
