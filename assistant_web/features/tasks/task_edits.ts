import { rm } from "node:fs/promises";
import path from "node:path";
import { get_data_dir, read_json, update_json } from "@/shared/data_store";
import { http_error } from "@/shared/route_helpers";
import type { source_result, task_cache, task_edit, task_edits, task_item } from "@/shared/types";
import { as_day, as_status, STATUSES, today_iso } from "./task_parse";

const STATE_ID_MAX = 100;
const PROVIDER_FIELDS: (keyof task_edit)[] = ["state_id", "status", "due_at", "owner", "completed_at", "synced_at"];

const edits_file = (project_id: string) => `task_edits/${project_id}.json`;

export const read_task_edits = (project_id: string) => read_json<task_edits>(edits_file(project_id), {});
export const delete_task_edits = (project_id: string) => rm(path.join(get_data_dir(), edits_file(project_id)), { force: true });

// Cached tasks from before the four statuses existed still say "open".
const normalized = (task: task_item): task_item => ({
  ...task,
  status: as_status(task.status),
  due_at: as_day(task.due_at),
  completed_at: as_day(task.completed_at),
});

// A Plane task moved to another state also shows that state's own name.
function with_state_name(task: task_item, edit: task_edit | undefined, result: source_result): task_item {
  if (!edit?.state_id) return task;
  const states = Object.values(result.states ?? {}).flat();
  const name = states.find((state) => state.id === edit.state_id)?.name;
  return name ? { ...task, stage: name } : task;
}

export function apply_edits(result: source_result, edits: task_edits): source_result {
  return {
    ...result,
    items: result.items.map((task) => with_state_name({ ...normalized(task), ...edits[task.id] }, edits[task.id], result)),
  };
}

export function apply_edits_to_cache(cache: task_cache, edits: task_edits): task_cache {
  const merged: task_cache = {};
  for (const source of Object.keys(cache) as (keyof task_cache)[]) {
    const result = cache[source];
    if (result) merged[source] = apply_edits(result, edits);
  }
  return merged;
}

// Setting a task done stamps today as its completion day unless one was given; moving it back clears the day.
export function build_edit(change: Record<string, unknown>): task_edit {
  const edit: task_edit = {};
  if (change.status !== undefined) {
    if (!STATUSES.includes(change.status as never)) throw new http_error("unknown status", 400);
    edit.status = change.status as task_edit["status"];
  }
  if (change.owner === "me") edit.owner = "me";
  if (change.state_id !== undefined) {
    if (typeof change.state_id !== "string" || !change.state_id || change.state_id.length > STATE_ID_MAX) throw new http_error("unknown state", 400);
    edit.state_id = change.state_id;
  }
  for (const field of ["due_at", "completed_at"] as const) {
    if (change[field] === undefined) continue;
    const day = change[field] === null || change[field] === "" ? null : as_day(change[field]);
    if (change[field] && !day) throw new http_error(`${field} must be a date like 2026-11-05`, 400);
    edit[field] = day;
  }
  if (edit.status === "done" && edit.completed_at === undefined) edit.completed_at = today_iso();
  if (edit.status && edit.status !== "done" && edit.completed_at === undefined) edit.completed_at = null;
  return edit;
}

// A new hand edit clears `synced_at`: Plane has not seen these values yet.
export async function store_edit(project_id: string, task_id: string, edit: task_edit): Promise<void> {
  await update_json<task_edits>(edits_file(project_id), {}, (all) => {
    const merged = { ...all[task_id], ...edit };
    delete merged.synced_at;
    return { ...all, [task_id]: merged };
  });
}

// Called by the server once Plane accepted an edit. If the task was edited again meanwhile, that newer edit is still waiting
// for its own sync, so nothing is marked.
export async function mark_synced(project_id: string, task_id: string, synced: task_edit): Promise<void> {
  await update_json<task_edits>(edits_file(project_id), {}, (all) => {
    const current = all[task_id];
    if (!current) return all;
    const same = (Object.keys(synced) as (keyof task_edit)[]).every((field) => current[field] === synced[field]);
    return same ? { ...all, [task_id]: { ...current, synced_at: new Date().toISOString() } } : all;
  });
}

// After a fresh fetch that started later than a sync, Plane's own values are in the saved tasks, so the local copies go.
// "Blocked" has no Plane state and stays.
export async function drop_synced_edits(project_id: string, fetch_started: string): Promise<void> {
  await update_json<task_edits>(edits_file(project_id), {}, (all) => {
    const kept: task_edits = {};
    for (const [task_id, current] of Object.entries(all)) {
      if (!current.synced_at || current.synced_at >= fetch_started) {
        kept[task_id] = current;
        continue;
      }
      const rest: task_edit = { ...current };
      for (const field of PROVIDER_FIELDS) delete rest[field];
      if (current.status === "blocked") rest.status = "blocked";
      if (Object.keys(rest).length) kept[task_id] = rest;
    }
    return kept;
  });
}
