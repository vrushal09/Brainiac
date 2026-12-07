import { read_json, update_json } from "@/shared/data_store";
import type { task_item, task_source } from "@/shared/types";

// When each task first became yours, and when it entered In Progress while yours.
// Sources do not say when an assignment or state move happened, so the first refresh of a source
// is a baseline (taken from the source's own dates) and later sightings are "now".
export type seen_store = {
  baselined: Partial<Record<task_source, true>>;
  first_seen: Record<string, string>;
  in_progress_seen?: Record<string, string>;
};

const seen_file = (project_id: string) => `task_seen/${project_id}.json`;
const EMPTY: seen_store = { baselined: {}, first_seen: {}, in_progress_seen: {} };

export function compute_seen(store: seen_store, source: task_source, items: task_item[], now: string): { store: seen_store; new_ids: string[] } {
  const baseline = !store.baselined[source];
  const first_seen = { ...store.first_seen };
  const in_progress_seen = { ...(store.in_progress_seen ?? {}) };
  const new_ids: string[] = [];
  for (const task of items) {
    if (task.owner === "me" && !first_seen[task.id]) {
      first_seen[task.id] = baseline ? task.created_at ?? task.updated_at ?? now : now;
      if (!baseline && task.status !== "done") new_ids.push(task.id);
    }
    if (task.owner === "me" && task.status === "in_progress") {
      if (!in_progress_seen[task.id]) {
        in_progress_seen[task.id] = baseline ? task.updated_at ?? task.created_at ?? now : now;
      }
    } else {
      delete in_progress_seen[task.id];
    }
  }
  return { store: { baselined: { ...store.baselined, [source]: true }, first_seen, in_progress_seen }, new_ids };
}

// Stamps `assigned_at` and `in_progress_at` on the items and returns the ones that are new to you since the last refresh.
export async function track_seen(project_id: string, source: task_source, items: task_item[]): Promise<{ items: task_item[]; new_tasks: task_item[] }> {
  let new_ids: string[] = [];
  let stamped: Record<string, string> = {};
  let stamped_in_progress: Record<string, string> = {};
  await update_json<seen_store>(seen_file(project_id), EMPTY, (store) => {
    const computed = compute_seen(store, source, items, new Date().toISOString());
    new_ids = computed.new_ids;
    stamped = computed.store.first_seen;
    stamped_in_progress = computed.store.in_progress_seen ?? {};
    return computed.store;
  });
  const with_dates = items.map((task) => ({
    ...task,
    assigned_at: stamped[task.id] ?? null,
    in_progress_at: stamped_in_progress[task.id] ?? null,
  }));
  return { items: with_dates, new_tasks: with_dates.filter((task) => new_ids.includes(task.id)) };
}

export const read_seen = (project_id: string) => read_json<seen_store>(seen_file(project_id), EMPTY);
