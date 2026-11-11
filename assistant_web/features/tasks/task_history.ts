import { read_json, update_json } from "@/shared/data_store";
import type { task_status } from "@/shared/types";

// The values a change replaced, so it can be put back. Only the fields the change touched are kept.
export type history_before = { status?: task_status; state_id?: string; due_at?: string | null; completed_at?: string | null };
export type history_entry = { at: string; source: "user" | "auto"; note: string; to_status: task_status | null; before: history_before };
type history_map = Record<string, history_entry[]>;

const KEEP_PER_TASK = 30;
const history_file = (project_id: string) => `task_history/${project_id}.json`;

export const read_history = (project_id: string) => read_json<history_map>(history_file(project_id), {});

export async function push_history(project_id: string, task_id: string, entry: history_entry): Promise<void> {
  await update_json<history_map>(history_file(project_id), {}, (all) => ({ ...all, [task_id]: [...(all[task_id] ?? []), entry].slice(-KEEP_PER_TASK) }));
}

// Takes the newest entry off the task's history and returns it.
export async function pop_history(project_id: string, task_id: string): Promise<history_entry | null> {
  let popped: history_entry | null = null;
  await update_json<history_map>(history_file(project_id), {}, (all) => {
    const list = all[task_id] ?? [];
    popped = list[list.length - 1] ?? null;
    return popped ? { ...all, [task_id]: list.slice(0, -1) } : all;
  });
  return popped;
}

type current_values = { status: task_status; state_id?: string; due_at: string | null; completed_at: string | null };

// What was current just before a change, limited to the fields the change touches.
export function capture_before(current: current_values, change: Record<string, unknown>): history_before {
  const before: history_before = {};
  if (change.status !== undefined || change.state_id !== undefined) {
    before.status = current.status;
    before.completed_at = current.completed_at;
    if (current.state_id) before.state_id = current.state_id;
  }
  if (change.due_at !== undefined) before.due_at = current.due_at;
  if (change.completed_at !== undefined) before.completed_at = current.completed_at;
  return before;
}
