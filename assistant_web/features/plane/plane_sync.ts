import { plane_get, plane_http_error, plane_send } from "./plane_api";
import { load_projects } from "./plane_tasks";
import type { plane_connection, task_item, task_status } from "@/shared/types";

type plane_state = { id: string; name: string; group: string; default?: boolean; sequence?: number };
type plane_ref = NonNullable<task_item["plane_ref"]>;

// Plane's state groups have no "blocked", so that status stays in this app only.
const GROUP_OF: Partial<Record<task_status, string>> = { todo: "unstarted", in_progress: "started", done: "completed" };

export const plane_group_of = (status: task_status) => GROUP_OF[status] ?? null;

// The project's own state for a group: the default one if marked, else the first by sequence.
async function pick_state(token: string, ref: plane_ref, group: string): Promise<plane_state> {
  const data = await plane_get<{ results?: plane_state[] } | plane_state[]>(token, `/workspaces/${ref.slug}/projects/${ref.project_id}/states/`);
  const states = (Array.isArray(data) ? data : data.results ?? []).filter((state) => state.group === group);
  const chosen = states.find((state) => state.default) ?? states.sort((a, b) => (a.sequence ?? 0) - (b.sequence ?? 0))[0];
  if (!chosen) throw new Error(`this Plane project has no "${group}" state`);
  return chosen;
}

// Plane renamed "issues" to "work-items"; try the new route and fall back for older servers.
async function patch_item(token: string, ref: plane_ref, item_id: string, body: object): Promise<void> {
  const base = `/workspaces/${ref.slug}/projects/${ref.project_id}`;
  try {
    await plane_send(token, "PATCH", `${base}/work-items/${item_id}/`, body);
  } catch (error) {
    if (!(error instanceof plane_http_error) || error.status !== 404) throw error;
    await plane_send(token, "PATCH", `${base}/issues/${item_id}/`, body);
  }
}

export type plane_change = { state_id?: string; status?: task_status; due_at?: string | null; assignee?: string };

// Older saved tasks do not know where they live in Plane; look the work item up in the connected projects.
export async function find_plane_ref(token: string, connection: plane_connection, task_id: string): Promise<plane_ref | null> {
  const item_id = task_id.replace(/^plane:/, "");
  for (const slug of connection.workspace_slugs) {
    for (const project of await load_projects(token, slug, connection.projects)) {
      for (const route of ["work-items", "issues"]) {
        try {
          await plane_get(token, `/workspaces/${slug}/projects/${project.id}/${route}/${item_id}/`);
          return { slug, project_id: project.id };
        } catch (error) {
          // Plane answers 403, not 404, when the work item belongs to a different project.
          if (!(error instanceof plane_http_error) || (error.status !== 403 && error.status !== 404)) throw error;
        }
      }
    }
  }
  return null;
}

// Pushes a status, due date and/or assignee edit to the Plane work item. Returns the Plane state name when the state changed.
export async function push_to_plane(token: string, ref: plane_ref, task_id: string, change: plane_change): Promise<string | null> {
  const body: Record<string, unknown> = {};
  let state_name: string | null = null;
  const group = change.status ? plane_group_of(change.status) : null;
  if (change.state_id) {
    body.state = change.state_id; // the exact state picked from Plane's own list
  } else if (group) {
    const state = await pick_state(token, ref, group);
    body.state = state.id;
    state_name = state.name;
  }
  if (change.due_at !== undefined) body.target_date = change.due_at;
  if (change.assignee) body.assignees = [change.assignee];
  if (!Object.keys(body).length) return null;
  await patch_item(token, ref, task_id.replace(/^plane:/, ""), body);
  return state_name;
}
