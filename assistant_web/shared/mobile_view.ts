import { createHash } from "node:crypto";
import { matches_date, type date_filter } from "../features/tasks/task_filters.ts";
import type { pr_job, task_item } from "./types.ts";

// What the phone sees of the tasks: compact rows, filtered, ordered and cut into pages here on the computer, so the phone
// never downloads a whole project. Pure functions only (no files, no network), so they are quick and testable.

export const PAGE_DEFAULT = 30;
export const PAGE_MAX = 100;
const SOON_DAYS = 7;

export type tab = "mine" | "working" | "soon" | "done" | "assistant" | "all";
export const TABS: tab[] = ["mine", "working", "soon", "done", "assistant", "all"];

export type pr_brief = { status: string; step: string | null; message: string | null; waiting_for: string | null; pr_url: string | null; merged: boolean; gate: string | null; at: string | null };

export type row = {
  id: string; source: string; title: string; priority: string; status: string; owner: string;
  due_at: string | null; completed_at: string | null; assigned_at: string | null;
  origin: string; sub: string; state_name: string | null; state_group: string | null; pr: pr_brief | null;
};

export type query = { tab: tab; source: string; sub: string; date: date_filter; q: string; unassigned: boolean; cursor: number; limit: number };

export const is_active = (job: { status: string } | undefined | null): boolean => job?.status === "queued" || job?.status === "running" || job?.status === "needs_input";
export const needs_you = (row: Pick<row, "pr">): boolean => row.pr?.status === "needs_input";

// "APP-12 · Project name": the part after the dot is the Plane project the task lives in.
export const sub_of = (origin: string): string => {
  const at = origin.indexOf(" · ");
  return at < 0 ? "" : origin.slice(at + 3);
};

export const pr_of = (job: pr_job | undefined): pr_brief | null =>
  job ? { status: job.status, step: job.step ?? null, message: job.message ?? null, waiting_for: job.waiting_for ?? null, pr_url: job.pr_url ?? null, merged: Boolean(job.merged_at), gate: job.gate ?? null, at: job.finished_at ?? job.started_at ?? null } : null;

export function to_row(task: task_item, job: pr_job | undefined, state: { name: string; group: string } | undefined): row {
  return {
    id: task.id, source: task.source, title: task.title, priority: task.priority, status: task.status, owner: task.owner,
    due_at: task.due_at, completed_at: task.completed_at, assigned_at: task.assigned_at ?? null,
    origin: task.origin, sub: sub_of(task.origin), state_name: state?.name ?? null, state_group: state?.group ?? null, pr: pr_of(job),
  };
}

const local_day = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;

function in_tab(row: row, tab: tab, soon_until: string): boolean {
  if (tab === "all") return true;
  if (tab === "done") return row.status === "done";
  if (tab === "working") return is_active(row.pr);
  // Done by the Assistant: it raised a pull request for this task (open or merged), whatever the task's own status says.
  if (tab === "assistant") return Boolean(row.pr?.pr_url);
  if (row.status === "done") return false;
  if (tab === "soon") return row.due_at !== null && row.due_at <= soon_until; // overdue ones count as due soon too
  return true; // mine: the owner rule is applied with the other base filters
}

// Everything except the tab: owner, source, sub-project, date and search. Tab counts are taken on this set.
export function base_filter(rows: row[], query: Pick<query, "source" | "sub" | "date" | "q" | "unassigned">, now: Date = new Date()): row[] {
  const needle = query.q.trim().toLowerCase();
  return rows.filter((row) => {
    if (!query.unassigned && row.owner !== "me") return false;
    if (query.source !== "all" && row.source !== query.source) return false;
    if (query.sub !== "all" && row.sub !== query.sub) return false;
    if (query.date !== "any" && !matches_date({ due_at: row.due_at, completed_at: row.completed_at, status: row.status as task_item["status"], assigned_at: row.assigned_at }, query.date, now)) return false;
    if (needle && !(row.title.toLowerCase().includes(needle) || row.origin.toLowerCase().includes(needle))) return false;
    return true;
  });
}

export function tab_counts(base: row[], now: Date = new Date()): Record<tab, number> {
  const soon_until = local_day(new Date(now.getFullYear(), now.getMonth(), now.getDate() + SOON_DAYS));
  const counts: Record<tab, number> = { mine: 0, working: 0, soon: 0, done: 0, assistant: 0, all: base.length };
  for (const row of base) for (const name of TABS) if (name !== "all" && in_tab(row, name, soon_until)) counts[name] += 1;
  return counts;
}

// Waiting for you first, then Claude working, then by due day; finished ones by when they were finished.
export function order_rows(rows: row[], tab: tab): row[] {
  const rank = (row: row) => (needs_you(row) ? 0 : is_active(row.pr) ? 1 : row.status === "done" ? 3 : 2);
  return rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => {
      const by_rank = rank(a.row) - rank(b.row);
      if (by_rank) return by_rank;
      if (tab === "assistant") return (b.row.pr?.at ?? "").localeCompare(a.row.pr?.at ?? "") || a.index - b.index; // newest pull request first
      if (tab === "done" || a.row.status === "done") return (b.row.completed_at ?? "").localeCompare(a.row.completed_at ?? "") || a.index - b.index;
      return (a.row.due_at ?? "9999-99-99").localeCompare(b.row.due_at ?? "9999-99-99") || a.index - b.index;
    })
    .map(({ row }) => row);
}

export type page = { rows: row[]; total: number; next: number | null; counts: Record<tab, number>; subs: string[]; sources: string[] };

export function select_page(all: row[], query: query, now: Date = new Date()): page {
  const base = base_filter(all, query, now);
  const counts = tab_counts(base, now);
  const soon_until = local_day(new Date(now.getFullYear(), now.getMonth(), now.getDate() + SOON_DAYS));
  const in_this_tab = order_rows(base.filter((row) => in_tab(row, query.tab, soon_until)), query.tab);
  const limit = Math.min(Math.max(query.limit || PAGE_DEFAULT, 1), PAGE_MAX);
  const start = Math.max(query.cursor, 0);
  const rows = in_this_tab.slice(start, start + limit);
  // The choices for the Filters sheet come from the owner's own tasks, not from the narrowed list, so options never vanish.
  const mine = all.filter((row) => query.unassigned || row.owner === "me");
  return {
    rows, total: in_this_tab.length, next: start + limit < in_this_tab.length ? start + limit : null, counts,
    subs: [...new Set(mine.filter((row) => query.source === "all" || row.source === query.source).map((row) => row.sub).filter(Boolean))].sort(),
    sources: [...new Set(mine.map((row) => row.source))],
  };
}

export const version_of = (value: unknown): string => createHash("sha1").update(JSON.stringify(value)).digest("hex").slice(0, 16);

export function parse_query(params: URLSearchParams): query {
  const tab = params.get("tab") as tab;
  const date = params.get("date") as date_filter;
  return {
    tab: TABS.includes(tab) ? tab : "mine",
    source: params.get("source") || "all",
    sub: params.get("sub") || "all",
    date: ["any", "today", "yesterday", "assigned_today", "assigned_yesterday", "week", "remaining"].includes(date) ? date : "any",
    q: (params.get("q") ?? "").slice(0, 80),
    unassigned: params.get("unassigned") === "1",
    cursor: Math.max(Number(params.get("cursor")) || 0, 0),
    limit: Math.min(Math.max(Number(params.get("limit")) || PAGE_DEFAULT, 1), PAGE_MAX),
  };
}
