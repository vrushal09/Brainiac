import { MAX_PLANE_PAGES, MAX_PLANE_PROJECTS, PLANE_PAGE_SIZE, PLANE_WEB_URL } from "@/config/constants";
import { ask_claude_json } from "@/shared/claude_runner";
import { as_unavailable } from "@/shared/claude_pause";
import { as_day, as_list, as_priority, as_summary, as_text, as_title, sort_tasks, today_iso } from "@/features/tasks/task_parse";
import type { plane_connection, plane_state_option, task_item, task_owner, task_status } from "@/shared/types";
import { plane_get, plane_http_error } from "./plane_api";
import { load_states, status_of_group } from "./plane_states";

type plane_page<T> = { results?: T[]; next_cursor?: string; next_page_results?: boolean };
type plane_project = { id: string; identifier: string; name: string };
type plane_member = string | { id: string };

type plane_state = { id?: string; name?: string; group?: string };

type plane_item = {
  id: string;
  name: string | null;
  description_stripped?: string | null;
  priority?: string | null;
  sequence_id: number;
  assignees?: plane_member[];
  state?: plane_state | string | null;
  target_date?: string | null;
  completed_at?: string | null;
  created_at?: string;
  updated_at?: string;
};

type owned_item = { item: plane_item; project: plane_project; slug: string; owner: task_owner };
export type plane_load = { items: task_item[]; states: Record<string, plane_state_option[]> };

const DROPPED_GROUPS = ["cancelled"];
const PLANE_PRIORITY: Record<string, task_item["priority"]> = { urgent: "high", high: "high", medium: "medium", low: "low", none: "low" };
const SLUG_PATTERN = /^[\w-]+$/;

const INSTRUCTIONS = `You help one person ("me") work through their Plane work items.
Each item is either assigned to me or unassigned. For each, write a short summary of what needs doing and the next action, pick a priority, and say in "reason" why it is (or may be) mine to handle. For unassigned items, say whether it looks like something I should pick up.
If the title or description names a deadline ("by Friday", "next week", "end of the month"), give it as "due" in YYYY-MM-DD, resolved from today's date; otherwise null.
Reply with ONLY JSON, no prose, one entry per item id:
{"items":[{"id":"t1","summary":"...","priority":"high|medium|low","reason":"...","due":"YYYY-MM-DD or null"}]}`;

export const is_valid_slug = (value: string) => SLUG_PATTERN.test(value);

// PLANE_WORKSPACE_SLUG can hold several workspaces: "acme, side_project".
export function parse_slugs(raw: string): string[] {
  return raw
    .split(",")
    .map((slug) => slug.trim())
    .filter(Boolean);
}

export async function verify_plane(access_token: string, workspace_slugs: string[], projects: string[] = []): Promise<plane_connection> {
  const me = await plane_get<{ id: string; display_name?: string; email?: string }>(access_token, "/users/me/");
  await Promise.all(workspace_slugs.map((slug) => plane_get(access_token, `/workspaces/${slug}/projects/?per_page=1`))); // proves every slug is right
  return { workspace_slugs, user_id: me.id, user_name: me.display_name || me.email || "me", projects };
}

// Plane pages with a cursor (and some endpoints return a plain array); handle both cleanly.
async function get_pages<T>(api_key: string, route: string): Promise<T[]> {
  const all: T[] = [];
  let cursor = "";
  for (let page = 0; page < MAX_PLANE_PAGES; page++) {
    const separator = route.includes("?") ? "&" : "?";
    const data = await plane_get<plane_page<T> | T[]>(api_key, `${route}${separator}per_page=${PLANE_PAGE_SIZE}${cursor}`);
    if (Array.isArray(data)) {
      all.push(...data);
      break;
    }
    all.push(...(data.results ?? []));
    if (!data.next_page_results || !data.next_cursor) break;
    cursor = `&cursor=${encodeURIComponent(data.next_cursor)}`;
  }
  return all;
}

export type plane_workspace_project = { id: string; identifier: string; name: string; slug: string };

export async function list_workspace_projects(api_key: string, workspace_slugs: string[]): Promise<plane_workspace_project[]> {
  const per_slug = await Promise.all(
    workspace_slugs.map(async (slug) => {
      const all = await get_pages<plane_project>(api_key, `/workspaces/${slug}/projects/`);
      return all.map((p) => ({ id: p.id, identifier: p.identifier, name: p.name, slug }));
    }),
  );
  return per_slug.flat();
}

export async function load_projects(api_key: string, slug: string, project_filter: string[]): Promise<plane_project[]> {
  const all = await get_pages<plane_project>(api_key, `/workspaces/${slug}/projects/`);
  const wanted = project_filter.map((name) => name.toLowerCase());
  if (!wanted.length && all.length > 1) {
    throw new Error("Multiple Plane projects exist in this workspace. Select a specific Plane project in Sources so tasks do not overlap.");
  }
  const chosen = wanted.length ? all.filter((item) => wanted.includes(item.identifier.toLowerCase())) : all;
  return chosen.slice(0, MAX_PLANE_PROJECTS);
}

// Plane renamed "issues" to "work-items"; try the new route and fall back for older servers.
async function load_items(api_key: string, slug: string, project_id: string): Promise<plane_item[]> {
  const base = `/workspaces/${slug}/projects/${project_id}`;
  try {
    return await get_pages<plane_item>(api_key, `${base}/work-items/?expand=state`);
  } catch (error) {
    if (!(error instanceof plane_http_error) || error.status !== 404) throw error;
    return get_pages<plane_item>(api_key, `${base}/issues/?expand=state`);
  }
}

const state_of = (item: plane_item): plane_state => (typeof item.state === "object" && item.state ? item.state : {});
const member_id = (member: plane_member) => (typeof member === "string" ? member : member.id);
const is_kept = (item: plane_item) => !DROPPED_GROUPS.includes(state_of(item).group ?? "");
const status_of = (item: plane_item): task_status => status_of_group(state_of(item).group);
const state_id_of = (item: plane_item): string | undefined => (typeof item.state === "string" ? item.state : item.state?.id);

function owner_of(item: plane_item, user_id: string): task_owner | null {
  const ids = (item.assignees ?? []).map(member_id);
  if (!ids.length) return "unassigned";
  return ids.includes(user_id) ? "me" : null; // someone else's: not shown
}

async function collect_items(api_key: string, connection: plane_connection): Promise<{ entries: owned_item[]; states: Record<string, plane_state_option[]> }> {
  const states: Record<string, plane_state_option[]> = {};
  const per_workspace = await Promise.all(
    connection.workspace_slugs.map(async (slug) => {
      const projects = await load_projects(api_key, slug, connection.projects);
      const lists = await Promise.all(
        projects.map(async (project) => {
          states[project.id] = await load_states(api_key, slug, project.id);
          return (await load_items(api_key, slug, project.id)).map((item) => ({ item, project, slug }));
        }),
      );
      return lists.flat();
    }),
  );
  const entries = per_workspace
    .flat()
    .filter(({ item }) => is_kept(item))
    .map(({ item, project, slug }) => ({ item, project, slug, owner: owner_of(item, connection.user_id) }))
    .filter((entry): entry is owned_item => entry.owner !== null);
  return { entries, states };
}

const key_of = ({ item, project }: owned_item) => `${project.identifier}-${item.sequence_id}`;

function format_items(entries: owned_item[]): string {
  return entries
    .map((entry, index) => `[t${index + 1}] ${entry.owner} | ${key_of(entry)} | ${entry.item.name ?? "(no title)"}\n${entry.item.description_stripped ?? ""}`)
    .join("\n\n");
}

export async function load_plane_tasks(api_key: string, connection: plane_connection, previous_items: task_item[] = []): Promise<plane_load> {
  const { entries, states } = await collect_items(api_key, connection);
  if (!entries.length) return { items: [], states };

  const previous_by_id = new Map(previous_items.map((item) => [item.id, item]));
  const unchanged = (entry: owned_item): task_item | null => {
    const prev = previous_by_id.get(`plane:${entry.item.id}`);
    if (!prev || !prev.summary) return null;
    const same_time = (prev.updated_at ?? null) === (entry.item.updated_at ?? null);
    const same_title = prev.title === (as_title(entry.item.name) || "Untitled work item");
    return same_time && same_title ? prev : null;
  };

  // Ownership and state above are exact; Claude only adds the summary and a due day to open items that are new
  // or changed since the last refresh, so frequent Plane polling costs zero Claude tokens when nothing changed.
  const open = entries.filter((entry) => status_of(entry.item) !== "done" && !unchanged(entry));
  const notes = open.length
    ? await ask_claude_json(`${INSTRUCTIONS}\n\nTODAY: ${today_iso()}\n\nITEMS:\n\n${format_items(open)}`).catch((error) => {
        if (as_unavailable(error)) throw error; // wait for Claude rather than save tasks without summaries
        return null;
      })
    : null;
  const by_entry = new Map(as_list(notes, "items").map((note) => [open[Number(String(note.id).replace(/\D/g, "")) - 1], note]));

  const tasks = entries.map((entry): task_item => {
    const note = by_entry.get(entry);
    const prev = unchanged(entry);
    const own_priority = PLANE_PRIORITY[entry.item.priority ?? "none"] ?? "medium";
    return {
      id: `plane:${entry.item.id}`,
      source: "plane",
      title: as_title(entry.item.name) || "Untitled work item",
      summary: as_summary(note?.summary) || prev?.summary || as_summary(entry.item.description_stripped),
      priority: note ? as_priority(note.priority) : prev?.priority ?? own_priority,
      owner: entry.owner,
      status: status_of(entry.item),
      stage: state_of(entry.item).name ?? null,
      state_id: state_id_of(entry.item),
      plane_ref: { slug: entry.slug, project_id: entry.project.id },
      due_at: as_day(entry.item.target_date) ?? as_day(note?.due) ?? prev?.due_at ?? null,
      completed_at: as_day(entry.item.completed_at?.slice(0, 10)) ?? (status_of(entry.item) === "done" ? as_day(entry.item.updated_at?.slice(0, 10)) : null),
      created_at: entry.item.created_at ?? null,
      origin: `${key_of(entry)} · ${entry.project.name}`,
      reason: as_text(note?.reason, 300) || prev?.reason || "",
      url: `${PLANE_WEB_URL}/${entry.slug}/browse/${key_of(entry)}/`,
      updated_at: entry.item.updated_at ?? null,
    };
  });
  return { items: sort_tasks(tasks), states };
}
