import type { task_item } from "@/shared/types";

// Date filters for the task list. Plain functions with no Node or browser APIs, so the web page, the phone API and tests share them.
export type date_filter = "any" | "today" | "yesterday" | "assigned_today" | "assigned_yesterday" | "week" | "remaining";

export const DATE_FILTERS: { id: date_filter; label: string; hint: string }[] = [
  { id: "any", label: "Any time", hint: "No date filter" },
  { id: "today", label: "Today", hint: "Due today, assigned today, or finished today" },
  { id: "yesterday", label: "Yesterday", hint: "Due yesterday, assigned yesterday, or finished yesterday" },
  { id: "assigned_today", label: "Assigned today", hint: "Became yours today" },
  { id: "assigned_yesterday", label: "Assigned yesterday", hint: "Became yours yesterday" },
  { id: "week", label: "Due this week", hint: "Not finished, due in the next 7 days" },
  { id: "remaining", label: "Remaining", hint: "Everything not completed yet" },
];

const pad = (value: number) => String(value).padStart(2, "0");
export const local_day = (date: Date): string => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
const shift_days = (date: Date, days: number) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);

// An ISO timestamp as the day it was on this computer's calendar.
const day_of_stamp = (iso: string | null | undefined): string | null => {
  if (!iso) return null;
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? null : local_day(date);
};

type dated = Pick<task_item, "due_at" | "completed_at" | "status"> & { assigned_at?: string | null };

export function matches_date(task: dated, filter: date_filter, now: Date = new Date()): boolean {
  if (filter === "any") return true;
  const today = local_day(now);
  const yesterday = local_day(shift_days(now, -1));
  const assigned = day_of_stamp(task.assigned_at);
  const finished = task.status === "done";
  if (filter === "remaining") return !finished;
  if (filter === "assigned_today") return assigned === today;
  if (filter === "assigned_yesterday") return assigned === yesterday;
  if (filter === "week") return !finished && task.due_at !== null && task.due_at >= today && task.due_at <= local_day(shift_days(now, 7));
  const day = filter === "today" ? today : yesterday;
  return task.due_at === day || assigned === day || (finished && task.completed_at === day);
}
