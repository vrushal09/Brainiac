import { load_plane_tasks } from "@/features/plane/plane_tasks";
import { status_of_group } from "@/features/plane/plane_states";
import { get_access_token } from "@/features/oauth/token_store";
import { get_project, read_task_cache, update_task_cache } from "@/features/projects/project_store";
import { enqueue_job, type queue_job } from "@/features/queue/job_queue";
import { load_session_tasks } from "@/features/sessions/session_tasks";
import { load_slack_tasks } from "@/features/slack/slack_tasks";
import { http_error } from "@/shared/route_helpers";
import type { plane_state_option, project, source_result, task_edit, task_item, task_source } from "@/shared/types";
import { build_edit, drop_synced_edits, store_edit } from "./task_edits";

type loaded = { items: task_item[]; states?: Record<string, plane_state_option[]> };

const running = new Set<string>();

async function load_source(item: project, source: task_source): Promise<loaded> {
  if (source === "sessions") return { items: await load_session_tasks(item.folder_path) };
  if (source === "slack" && item.slack) return { items: await load_slack_tasks(await get_access_token(item.id, "slack"), item.slack) };
  if (source === "plane" && item.plane) return load_plane_tasks(await get_access_token(item.id, "plane"), item.plane);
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
    try {
      const fresh = await load_source(item, source);
      result = { fetched_at: new Date().toISOString(), items: fresh.items, error: null, ...(fresh.states ? { states: fresh.states } : {}) };
    } catch (error) {
      if (error instanceof http_error) throw error;
      result = { ...cache[source], fetched_at: cache[source]?.fetched_at ?? started, items: cache[source]?.items ?? [], error: (error as Error).message };
    }
    await update_task_cache(project_id, (current) => ({ ...current, [source]: result }));
    if (source === "plane" && !result.error) await drop_synced_edits(project_id, started);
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
export async function update_task(project_id: string, task_id: string, change: Record<string, unknown>): Promise<task_update> {
  const is_plane = task_id.startsWith("plane:");
  const wanted = { ...change };
  if (is_plane && typeof change.state_id === "string") {
    const states = Object.values((await read_task_cache(project_id)).plane?.states ?? {}).flat();
    const state = states.find((candidate) => candidate.id === change.state_id);
    if (!state) throw new http_error("that is not one of the project's states", 400);
    wanted.status = status_of_group(state.group);
  }

  const edit = build_edit(wanted);
  await store_edit(project_id, task_id, edit);
  const push = is_plane ? plane_part(edit) : {};
  if (!Object.keys(push).length) return { edit, sync: null };
  const { job } = await enqueue_job({ type: "sync_to_provider", project_id, key: `${project_id}:${task_id}`, payload: { task_id, edit: push } });
  return { edit, sync: job };
}
