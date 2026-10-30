import type { task_item, task_status } from "@/shared/types";

// The four statuses every task uses, whichever source it came from. Order is the order of the filter.
export const STATUS_ORDER: task_status[] = ["todo", "in_progress", "blocked", "done"];
export const STATUS_LABEL: Record<task_status, string> = { todo: "To do", in_progress: "In progress", blocked: "Blocked", done: "Completed" };

const DAY_MS = 86_400_000;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const day_number = (iso: string) => Math.round(new Date(`${iso}T00:00:00Z`).getTime() / DAY_MS);
const local_today = () => {
  const now = new Date();
  return Math.round(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) / DAY_MS);
};

export function format_day(iso: string): string {
  const [year, month, day] = iso.split("-").map(Number);
  const same_year = year === new Date().getFullYear();
  return `${MONTHS[month - 1]} ${day}${same_year ? "" : `, ${year}`}`;
}

export type due_info = { text: string; tone: "overdue" | "soon" | "later" | "done" };

// "Due tomorrow", "Overdue by 3 days", "Due Nov 5"; a finished task just shows when it was finished.
export function describe_due(task: Pick<task_item, "due_at" | "completed_at" | "status">): due_info | null {
  if (task.status === "done") return task.completed_at ? { text: `Completed ${format_day(task.completed_at)}`, tone: "done" } : null;
  if (!task.due_at) return null;
  const left = day_number(task.due_at) - local_today();
  if (left < 0) return { text: `Overdue by ${-left} ${left === -1 ? "day" : "days"}`, tone: "overdue" };
  if (left === 0) return { text: "Due today", tone: "soon" };
  if (left === 1) return { text: "Due tomorrow", tone: "soon" };
  if (left <= 7) return { text: `Due in ${left} days`, tone: "soon" };
  return { text: `Due ${format_day(task.due_at)}`, tone: "later" };
}

export const is_overdue = (task: task_item) => describe_due(task)?.tone === "overdue";

// Unfinished first, then by due day (soonest first, undated last); the fetched order breaks ties.
export function order_tasks(tasks: task_item[]): task_item[] {
  const rank = (task: task_item) => (task.status === "done" ? 1 : 0);
  const due = (task: task_item) => task.due_at ?? "9999-99-99";
  return tasks
    .map((task, index) => ({ task, index }))
    .sort((a, b) => rank(a.task) - rank(b.task) || due(a.task).localeCompare(due(b.task)) || a.index - b.index)
    .map(({ task }) => task);
}
