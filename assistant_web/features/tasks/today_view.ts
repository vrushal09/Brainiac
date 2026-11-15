import { list_pr_jobs } from "@/features/pr/pr_service";
import { list_projects, read_task_cache } from "@/features/projects/project_store";
import { apply_edits_to_cache, read_task_edits } from "@/features/tasks/task_edits";
import { local_day, matches_date } from "@/features/tasks/task_filters";
import { to_row, type row } from "@/shared/mobile_view";
import { needs_you_state, progress_of, phase_of, state_of, type task_state } from "@/shared/task_state";
import type { plane_state_option, pr_job, task_item } from "@/shared/types";

// What the Today page shows, gathered from every project: what needs you, what is planned for today, and what is still open
// from earlier. It is the same idea as the phone's Today screen, built from the same task lists.

export type today_item = {
  project_id: string;
  project_name: string;
  id: string;
  title: string;
  state: task_state;
  phase: string;
  progress: number;
  source: string;
  due_at: string | null;
  note: string | null;
};

export type today_view = {
  needs: today_item[];
  today: today_item[];
  earlier: today_item[];
  done_today: number;
  projects: { id: string; name: string; logo: string | null; needs: number; working: number; open: number }[];
};

const NEEDS_RANK: Record<string, number> = { needs: 0, stuck: 1, ready: 2 };

async function rows_of(project_id: string): Promise<{ rows: row[]; tasks: Map<string, task_item> }> {
  const cache = apply_edits_to_cache(await read_task_cache(project_id), await read_task_edits(project_id));
  const jobs = await list_pr_jobs(project_id).catch(() => ({}) as Record<string, pr_job>);
  const states: Record<string, plane_state_option[]> = Object.assign({}, ...Object.values(cache).map((result) => result?.states ?? {}));
  const tasks = new Map<string, task_item>();
  for (const result of Object.values(cache)) for (const task of result?.items ?? []) tasks.set(task.id, task);
  const rows = [...tasks.values()].map((task) => to_row(task, jobs[task.id], task.state_id && task.plane_ref ? states[task.plane_ref.project_id]?.find((candidate) => candidate.id === task.state_id) : undefined));
  return { rows, tasks };
}

// Every task of one project (or of all), as short items, for answering a question about them: open ones, and the ones finished today.
export async function list_items(project_id: string | null, now: Date = new Date(), cap = 150): Promise<today_item[]> {
  const out: today_item[] = [];
  for (const project of await list_projects()) {
    if (project_id && project.id !== project_id) continue;
    const { rows, tasks } = await rows_of(project.id);
    for (const entry of rows) {
      if (entry.owner !== "me") continue;
      const state = state_of(entry.status, entry.pr);
      const task = tasks.get(entry.id);
      if (state === "done" && !(task && matches_date(task, "today", now))) continue;
      out.push({ project_id: project.id, project_name: project.name, id: entry.id, title: entry.title, state, phase: phase_of(state, entry.pr), progress: state === "working" ? progress_of(entry.pr) : 0, source: entry.source, due_at: entry.due_at, note: entry.pr?.message ?? null });
    }
  }
  const rank: Record<string, number> = { needs: 0, stuck: 1, ready: 2, working: 3, todo: 4, done: 5 };
  return out.sort((a, b) => rank[a.state] - rank[b.state]).slice(0, cap);
}

export async function build_today(now: Date = new Date()): Promise<today_view> {
  const day = local_day(now);
  const needs: today_item[] = [];
  const today: today_item[] = [];
  const earlier: today_item[] = [];
  const summary: today_view["projects"] = [];
  let done_today = 0;

  for (const project of await list_projects()) {
    const { rows, tasks } = await rows_of(project.id);
    const mine = rows.filter((entry) => entry.owner === "me");
    const item_of = (entry: row): today_item => {
      const job = entry.pr;
      const state = state_of(entry.status, job);
      return { project_id: project.id, project_name: project.name, id: entry.id, title: entry.title, state, phase: phase_of(state, job), progress: state === "working" ? progress_of(job) : 0, source: entry.source, due_at: entry.due_at, note: job?.message ?? null };
    };
    const planned = new Set<string>();
    for (const entry of mine) {
      const task = tasks.get(entry.id);
      if (!task || !matches_date(task, "today", now)) continue;
      planned.add(entry.id);
      const item = item_of(entry);
      if (item.state === "done") done_today += 1;
      else if (needs_you_state(item.state)) needs.push(item);
      else today.push(item);
    }
    let working = 0;
    let need_count = 0;
    let open = 0;
    for (const entry of mine) {
      const item = item_of(entry);
      if (item.state === "done") continue;
      open += 1;
      if (item.state === "working") working += 1;
      if (needs_you_state(item.state)) {
        need_count += 1;
        if (!planned.has(entry.id)) needs.push(item);
      } else if (!planned.has(entry.id) && (item.state === "working" || (entry.due_at !== null && entry.due_at < day))) earlier.push(item);
    }
    summary.push({ id: project.id, name: project.name, logo: project.logo ?? null, needs: need_count, working, open });
  }

  needs.sort((a, b) => NEEDS_RANK[a.state] - NEEDS_RANK[b.state]);
  today.sort((a, b) => Number(b.state === "working") - Number(a.state === "working"));
  return { needs, today, earlier, done_today, projects: summary };
}

