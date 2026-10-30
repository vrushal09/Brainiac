import type { plane_state_option, task_status } from "@/shared/types";
import { plane_get } from "./plane_api";

type raw_state = { id: string; name: string; group: string; color?: string | null; sequence?: number };

const GROUP_ORDER = ["backlog", "unstarted", "started", "completed", "cancelled"];
const GROUP_STATUS: Record<string, task_status> = { backlog: "todo", unstarted: "todo", started: "in_progress", completed: "done", cancelled: "done" };

export const status_of_group = (group: string | undefined): task_status => GROUP_STATUS[group ?? ""] ?? "todo";

// A project's states in the order Plane shows them: by group, then by its own sequence.
export async function load_states(token: string, slug: string, project_id: string): Promise<plane_state_option[]> {
  const data = await plane_get<{ results?: raw_state[] } | raw_state[]>(token, `/workspaces/${slug}/projects/${project_id}/states/`);
  const states = Array.isArray(data) ? data : data.results ?? [];
  return states
    .map((state) => ({ ...state, rank: GROUP_ORDER.indexOf(state.group) }))
    .sort((a, b) => a.rank - b.rank || (a.sequence ?? 0) - (b.sequence ?? 0))
    .map((state) => ({ id: state.id, name: state.name, group: state.group, color: state.color ?? null }));
}
