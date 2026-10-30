import type { task_item, task_priority, task_status } from "@/shared/types";

const PRIORITIES: task_priority[] = ["high", "medium", "low"];
export const STATUSES: task_status[] = ["todo", "in_progress", "blocked", "done"];
const STATUS_ALIASES: Record<string, task_status> = { open: "todo", completed: "done", complete: "done", closed: "done", stuck: "blocked" };
const TITLE_MAX = 140;
const SUMMARY_MAX = 400;

export const as_priority = (value: unknown): task_priority =>
  PRIORITIES.includes(value as task_priority) ? (value as task_priority) : "medium";

export const as_status = (value: unknown): task_status => {
  if (STATUSES.includes(value as task_status)) return value as task_status;
  return STATUS_ALIASES[String(value)] ?? "todo";
};

// A calendar day as YYYY-MM-DD, or null. Rejects shapes like 2026-02-31 that Date would silently roll over.
export const as_day = (value: unknown): string | null => {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value ? null : value;
};

export const today_iso = () => new Date().toISOString().slice(0, 10);

export const as_text = (value: unknown, limit: number): string =>
  (typeof value === "string" ? value.trim() : "").slice(0, limit);

export const as_title = (value: unknown) => as_text(value, TITLE_MAX);
export const as_summary = (value: unknown) => as_text(value, SUMMARY_MAX);

// Only https links are kept, so a task can never carry a script or file link into the UI.
export const as_safe_url = (value: unknown): string | null => {
  if (typeof value !== "string") return null;
  try {
    return new URL(value).protocol === "https:" ? value : null;
  } catch {
    return null;
  }
};

export function as_list(value: unknown, key: string): Record<string, any>[] {
  const list = (value as Record<string, unknown> | null)?.[key];
  return Array.isArray(list) ? list.filter((item) => item && typeof item === "object") : [];
}

export const sort_tasks = (items: task_item[]): task_item[] => {
  const rank = (item: task_item) => PRIORITIES.indexOf(item.priority);
  return [...items].sort((a, b) => rank(a) - rank(b));
};
