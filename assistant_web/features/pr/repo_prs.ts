import { get_project } from "@/features/projects/project_store";
import { emit_event } from "@/shared/events";
import { http_error } from "@/shared/route_helpers";
import { gh } from "./command_runner";
import { read_jobs } from "./pr_jobs";
import { merge_pr } from "./pr_service";
import { as_merge_method, number_of, order_prs, shape_pr, summarize_checks, type gh_pr, type merge_method, type repo_pr } from "./repo_pr_shape";

// Every pull request of a project's repository, whoever raised it and from whichever branch, with a way to merge them.
// The list comes from GitHub through the gh command on this PC, so it needs gh to be signed in (it already is for pull requests).

const FIELDS = "number,title,state,isDraft,headRefName,baseRefName,author,url,createdAt,updatedAt,mergedAt,closedAt,mergeable,mergeStateStatus,reviewDecision,statusCheckRollup,additions,deletions,changedFiles";
const OPEN_LIMIT = 100;
const FINISHED_LIMIT = 30;
const CACHE_MS = 20_000;

export type pr_list_state = "open" | "finished";
const cache = new Map<string, { at: number; rows: repo_pr[] }>();

const parse = (text: string): gh_pr[] => {
  try {
    return JSON.parse(text) as gh_pr[];
  } catch {
    throw new http_error("GitHub answered with something unreadable. Is the gh command signed in?", 502);
  }
};

export async function list_repo_prs(project_id: string, state: pr_list_state, fresh = false): Promise<repo_pr[]> {
  const key = `${project_id}:${state}`;
  const found = cache.get(key);
  if (!fresh && found && Date.now() - found.at < CACHE_MS) return found.rows;
  const item = await get_project(project_id);
  const ours = new Map<number, string>();
  for (const [task_id, job] of Object.entries(await read_jobs(project_id))) {
    const number = number_of(job.pr_url);
    if (number !== null) ours.set(number, task_id);
  }
  const repo_args = item.github?.repo ? ["--repo", item.github.repo] : [];
  let listed: gh_pr[];
  try {
    listed = state === "open"
      ? parse(await gh(item.folder_path, "pr", "list", ...repo_args, "--state", "open", "--limit", String(OPEN_LIMIT), "--json", FIELDS))
      : [...parse(await gh(item.folder_path, "pr", "list", ...repo_args, "--state", "merged", "--limit", String(FINISHED_LIMIT), "--json", FIELDS)), ...parse(await gh(item.folder_path, "pr", "list", ...repo_args, "--state", "closed", "--limit", String(FINISHED_LIMIT), "--json", FIELDS))];
  } catch (error) {
    if (error instanceof http_error) throw error;
    throw new http_error(`Could not read the pull requests: ${(error as Error).message.slice(0, 200)}`, 502);
  }
  const seen = new Set<number>();
  const rows = order_prs(listed.filter((pr) => !seen.has(pr.number) && seen.add(pr.number)).map((pr) => shape_pr(pr, ours.get(pr.number) ?? null)));
  cache.set(key, { at: Date.now(), rows });
  return rows;
}

export type merge_input = { project_id: string; number: number; method?: unknown; force?: boolean };

// Merges any open pull request. One of the Assistant's own goes through its normal merge (task status, branch clean-up).
// Someone else's is merged as it is: a draft is refused (it is theirs to mark ready), and failing checks need force.
export async function merge_repo_pr(input: merge_input): Promise<{ ok: true; number: number }> {
  const item = await get_project(input.project_id);
  if (!Number.isInteger(input.number) || input.number < 1) throw new http_error("pull request number is required", 400);
  const repo_args = item.github?.repo ? ["--repo", item.github.repo] : [];
  const method: merge_method = as_merge_method(input.method);
  const view = parse(`[${await gh(item.folder_path, "pr", "view", String(input.number), ...repo_args, "--json", FIELDS)}]`)[0];
  if (view.state !== "OPEN") throw new http_error("this pull request is not open", 409);
  if (view.mergeable === "CONFLICTING") throw new http_error("this pull request has merge conflicts. Resolve them first.", 409);
  if (summarize_checks(view.statusCheckRollup) === "failing" && !input.force) throw new http_error("some checks are failing on this pull request", 409);

  for (const [task_id, job] of Object.entries(await read_jobs(input.project_id))) {
    if (number_of(job.pr_url) === input.number && job.status === "done" && !job.merged_at) {
      await merge_pr(input.project_id, task_id);
      cache.clear();
      return { ok: true, number: input.number };
    }
  }
  if (view.isDraft) throw new http_error("this is a draft. Mark it ready for review on GitHub first.", 409);
  await gh(item.folder_path, "pr", "merge", String(input.number), ...repo_args, `--${method}`);
  cache.clear();
  emit_event({ kind: "merged", title: "Pull request merged", body: `#${input.number} ${view.title}`.slice(0, 200), project_id: input.project_id, url: view.url });
  return { ok: true, number: input.number };
}
