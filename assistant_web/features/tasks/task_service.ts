import { load_plane_tasks } from "@/features/plane/plane_tasks";
import { status_of_group } from "@/features/plane/plane_states";
import { get_access_token } from "@/features/oauth/token_store";
import { get_project, read_task_cache, update_task_cache } from "@/features/projects/project_store";
import { enqueue_job, type queue_job } from "@/features/queue/job_queue";
import { load_session_tasks } from "@/features/sessions/session_tasks";
import { load_slack_tasks } from "@/features/slack/slack_tasks";
import { http_error } from "@/shared/route_helpers";
import type { plane_state_option, project, source_result, task_edit, task_item, task_source } from "@/shared/types";
import { apply_edits_to_cache, build_edit, drop_synced_edits, read_task_edits, store_edit } from "./task_edits";
import { capture_before, pop_history, push_history } from "./task_history";
import { track_seen } from "./task_seen";
import { emit_event } from "@/shared/events";
import { as_unavailable } from "@/shared/claude_pause";

type loaded = { items: task_item[]; states?: Record<string, plane_state_option[]> };

const running = new Set<string>();

async function load_source(item: project, source: task_source, previous: task_item[] = []): Promise<loaded> {
  if (source === "sessions") return { items: await load_session_tasks(item.folder_path) };
  if (source === "slack" && item.slack) return { items: await load_slack_tasks(await get_access_token(item.id, "slack"), item.slack) };
  if (source === "plane" && item.plane) return load_plane_tasks(await get_access_token(item.id, "plane"), item.plane, previous);
  throw new http_error(`${source} is not connected for this project`, 400);
}

// Runs inside the Assistant server. A failed refresh keeps the last good tasks and records the error beside them.
export async function refresh_source(project_id: string, source: task_source): Promise<source_result> {
  const key = `${project_id}:${source}`;
  if (running.has(key)) throw new http_error("already refreshing", 409);
  running.add(key);
  try {
    const item = await get_project(project_id);
    const cache = await read_task_cache(project_id);
    const started = new Date().toISOString();
    let result: source_result;
    let new_tasks: task_item[] = [];
    try {
      const fresh = await load_source(item, source, cache[source]?.items ?? []);
      const seen = await track_seen(project_id, source, fresh.items);
      new_tasks = seen.new_tasks;
      result = { fetched_at: new Date().toISOString(), items: seen.items, error: null, ...(fresh.states ? { states: fresh.states } : {}) };
    } catch (error) {
      if (error instanceof http_error) throw error;
      const unavailable = as_unavailable(error);
      if (unavailable) throw unavailable; // the server keeps the job and refreshes once Claude works; the last tasks stay
      result = { ...cache[source], fetched_at: cache[source]?.fetched_at ?? started, items: cache[source]?.items ?? [], error: (error as Error).message };
    }
    await update_task_cache(project_id, (current) => ({ ...current, [source]: result }));
    if (source === "plane" && !result.error) await drop_synced_edits(project_id, started);
    for (const task of new_tasks) {
      emit_event({ kind: "task_assigned", title: "New task assigned to you", body: `${task.title} (${task.origin})`, project_id, task_id: task.id, url: task.url });
    }
    return result;
  } finally {
    running.delete(key);
  }
}

// Asks the server to refresh a source. The page does not wait: it follows the job and reloads the tasks when it is done.
export async function request_refresh(project_id: string, source: task_source): Promise<queue_job> {
  const item = await get_project(project_id);
  if ((source === "slack" && !item.slack) || (source === "plane" && !item.plane)) throw new http_error(`${source} is not connected for this project`, 400);
  return (await enqueue_job({ type: "analyze", project_id, key: `${project_id}:${source}`, payload: { source } })).job;
}

export type task_update = { edit: task_edit; sync: queue_job | null };
export type update_options = { source?: "user" | "auto" | "undo"; note?: string };

// The task as the page shows it: the fetched values with hand edits on top.
export async function find_task(project_id: string, task_id: string): Promise<task_item | null> {
  const cache = apply_edits_to_cache(await read_task_cache(project_id), await read_task_edits(project_id));
  return Object.values(cache).flatMap((result) => result?.items ?? []).find((candidate) => candidate.id === task_id) ?? null;
}

// What Plane should hear about. "Blocked" and the completion day have no Plane field, so they stay local.
function plane_part(edit: task_edit): task_edit {
  const part: task_edit = {};
  if (edit.state_id) {
    part.state_id = edit.state_id;
    part.status = edit.status;
  } else if (edit.status && edit.status !== "blocked") {
    part.status = edit.status;
  }
  if (edit.due_at !== undefined) part.due_at = edit.due_at;
  if (edit.owner === "me") part.owner = "me";
  return part;
}

// Saves a hand edit at once, then queues the matching update for Plane. The server pushes it in the background,
// retries if Plane is unreachable, and the page shows the progress. Slack and session tasks stay local.
export async function update_task(project_id: string, task_id: string, change: Record<string, unknown>, options: update_options = {}): Promise<task_update> {
  const is_plane = task_id.startsWith("plane:");
  const wanted = { ...change };
  if (is_plane && typeof change.state_id === "string") {
    const states = Object.values((await read_task_cache(project_id)).plane?.states ?? {}).flat();
    const state = states.find((candidate) => candidate.id === change.state_id);
    if (!state) throw new http_error("that is not one of the project's states", 400);
    // An undo puts back the exact status it saved (a Plane task can be "blocked" while its state says "started").
    if (options.source !== "undo" || wanted.status === undefined) wanted.status = status_of_group(state.group);
  }

  const edit = build_edit(wanted);
  const current = options.source === "undo" ? null : await find_task(project_id, task_id);
  if (current) {
    const before = capture_before(current, wanted);
    if (Object.keys(before).length) {
      await push_history(project_id, task_id, { at: new Date().toISOString(), source: options.source === "auto" ? "auto" : "user", note: options.note ?? "", to_status: edit.status ?? null, before });
    }
  }
  await store_edit(project_id, task_id, edit);
  const push = is_plane ? plane_part(edit) : {};
  if (!Object.keys(push).length) return { edit, sync: null };
  const { job } = await enqueue_job({ type: "sync_to_provider", project_id, key: `${project_id}:${task_id}`, payload: { task_id, edit: push } });
  return { edit, sync: job };
}

// Puts back what the last change replaced (hand edit or automatic), in the app and in Plane.
export async function undo_task(project_id: string, task_id: string): Promise<task_update> {
  const entry = await pop_history(project_id, task_id);
  if (!entry) throw new http_error("there is nothing to undo for this task", 409);
  try {
    return await update_task(project_id, task_id, { ...entry.before }, { source: "undo" });
  } catch (error) {
    await push_history(project_id, task_id, entry).catch(() => undefined);
    throw error;
  }
}
