import { read_json, update_json } from "@/shared/data_store";
import { emit_event } from "@/shared/events";
import { read_task_cache } from "@/features/projects/project_store";
import { auto_move, mentions_key, task_key } from "@/features/tasks/auto_status";
import type { pr_job, project, task_item } from "@/shared/types";
import { gh } from "./command_runner";
import { read_jobs, update_job } from "./pr_jobs";
import { stop_preview } from "./pr_service";

// Watches the project's GitHub repository (through the signed-in `gh`) for pull requests, and keeps task progress in step:
// a pull request that mentions a task key (PROJ-12 in the title or branch) puts that task in progress when it opens
// and completes it when it is merged. Pull requests the Assistant made are matched by their link.

type gh_state = "OPEN" | "MERGED" | "CLOSED";
export type gh_pr = { number: number; title: string; headRefName: string; state: gh_state; url: string; mergedAt?: string | null };
type watch_store = { baselined: boolean; states: Record<string, gh_state>; reviews: string[] };

const watch_file = (project_id: string) => `pr_watch/${project_id}.json`;
const LIST_FIELDS = "number,title,headRefName,state,url,mergedAt";
const PR_LIMIT = "40";

// The task a pull request belongs to: the Assistant's own job for it, else the task whose key the title or branch mentions.
export function match_task(pr: Pick<gh_pr, "url" | "title" | "headRefName">, tasks: task_item[], jobs: Record<string, pr_job>): task_item | null {
  const by_job = Object.entries(jobs).find(([, job]) => job.pr_url === pr.url);
  if (by_job) return tasks.find((task) => task.id === by_job[0]) ?? null;
  return tasks.find((task) => {
    const key = task_key(task.origin);
    return key !== null && (mentions_key(pr.title, key) || mentions_key(pr.headRefName, key));
  }) ?? null;
}

async function list_prs(folder: string, ...extra: string[]): Promise<gh_pr[]> {
  const out = await gh(folder, "pr", "list", "--limit", PR_LIMIT, "--json", LIST_FIELDS, ...extra);
  return JSON.parse(out || "[]") as gh_pr[];
}

export async function watch_project(item: project): Promise<void> {
  if (!item.plane && !item.slack) return;
  let mine: gh_pr[];
  let to_review: gh_pr[] = [];
  const repo_args = item.github?.repo ? ["--repo", item.github.repo] : [];
  try {
    mine = await list_prs(item.folder_path, ...repo_args, "--state", "all", "--author", "@me");
    to_review = await list_prs(item.folder_path, ...repo_args, "--state", "open", "--search", "review-requested:@me").catch(() => []);
  } catch {
    return; // no GitHub remote, or gh is not signed in: nothing to watch
  }

  const tasks = Object.values(await read_task_cache(item.id)).flatMap((result) => result?.items ?? []).filter((task) => task.owner === "me");
  const jobs = await read_jobs(item.id);
  const store = await read_json<watch_store>(watch_file(item.id), { baselined: false, states: {}, reviews: [] });
  const loud = store.baselined; // the first sweep only learns what exists, it announces nothing

  for (const pr of mine) {
    const previous = store.states[pr.url];
    const task = match_task(pr, tasks, jobs);
    const made_here = Object.values(jobs).some((job) => job.pr_url === pr.url);
    if (previous === undefined && loud && !made_here) {
      emit_event({ kind: "pr_new", title: `New pull request #${pr.number}`, body: pr.title, project_id: item.id, task_id: task?.id, url: pr.url });
    }
    if (!task) continue;
    if (pr.state === "OPEN" && previous !== "OPEN") {
      const moved = await auto_move(item.id, task.id, "in_progress", `Pull request #${pr.number} opened`);
      if (moved && loud && !made_here) emit_event({ kind: "working", title: "Work started", body: `${task.title}: pull request #${pr.number}`, project_id: item.id, task_id: task.id, url: pr.url });
    }
    if (pr.state === "MERGED" && previous !== "MERGED") {
      const finished = await auto_move(item.id, task.id, "done", `Pull request #${pr.number} merged`);
      const job = jobs[task.id];
      const own = Boolean(job && job.pr_url === pr.url);
      const handled = own && Boolean(job?.merged_at); // merged from the Assistant's own button, which already told you
      if (own && job && !job.merged_at) {
        await update_job(item.id, task.id, { merged_at: pr.mergedAt ?? new Date().toISOString() });
        if (job.preview) await stop_preview(item.id, task.id).catch(() => undefined);
      }
      if (loud && !handled) {
        emit_event({ kind: "merged", title: "Pull request merged", body: `${task.title}: #${pr.number}`, project_id: item.id, task_id: task.id, url: pr.url });
        if (finished) emit_event({ kind: "done", title: "Task completed", body: task.title, project_id: item.id, task_id: task.id, url: task.url });
      }
    }
  }

  for (const pr of to_review) {
    if (loud && !store.reviews.includes(pr.url)) emit_event({ kind: "pr_new", title: `Review requested: #${pr.number}`, body: pr.title, project_id: item.id, url: pr.url });
  }

  await update_json<watch_store>(watch_file(item.id), { baselined: false, states: {}, reviews: [] }, () => ({
    baselined: true,
    states: Object.fromEntries(mine.map((pr) => [pr.url, pr.state])),
    reviews: to_review.map((pr) => pr.url),
  }));
}
