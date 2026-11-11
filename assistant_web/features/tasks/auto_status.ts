import type { task_status } from "@/shared/types";
import { find_task, update_task } from "./task_service";

// Progress only moves forward by itself: to do -> in progress -> completed. A task you completed is never reopened,
// and "blocked" is only set on work that is not finished. `resume` lets in-progress take a blocked task back.
// `reopen` is for rework on a pull request: a completed task goes back to in progress while Claude works on it again.
export function should_move(current: task_status, to: task_status, resume = false, reopen = false): boolean {
  if (current === to) return false;
  if (to === "in_progress") return current === "todo" || (resume && current === "blocked") || (reopen && current === "done");
  if (to === "blocked") return current === "todo" || current === "in_progress";
  if (to === "done") return true;
  return false;
}

// Moves a task's status on its own, with a note that explains why. The move is saved like a hand edit (so it reaches
// Plane too) and recorded in the task's history, so Undo takes it back. Returns whether anything changed.
export async function auto_move(project_id: string, task_id: string, to: task_status, note: string, resume = false, reopen = false): Promise<boolean> {
  try {
    const task = await find_task(project_id, task_id);
    if (!task || !should_move(task.status, to, resume, reopen)) return false;
    await update_task(project_id, task_id, { status: to }, { source: "auto", note });
    return true;
  } catch {
    return false; // progress is a convenience: it must never fail the work that triggered it
  }
}

// "PROJ-12" out of "PROJ-12 · Project name", the key a pull request title or branch can mention.
export function task_key(origin: string): string | null {
  return /^([A-Za-z][A-Za-z0-9_]*-\d+)\b/.exec(origin.trim())?.[1] ?? null;
}

export function mentions_key(text: string, key: string): boolean {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^A-Za-z0-9])${escaped}($|[^0-9])`, "i").test(text);
}
