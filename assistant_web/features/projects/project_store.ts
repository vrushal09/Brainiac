import { randomUUID } from "node:crypto";
import { rm, stat } from "node:fs/promises";
import path from "node:path";
import { get_data_dir, read_json, update_json, write_json } from "@/shared/data_store";
import { delete_all_project_secrets } from "@/features/projects/project_secrets";
import { delete_secret } from "@/shared/secret_store";
import { delete_task_edits } from "@/features/tasks/task_edits";
import { http_error } from "@/shared/route_helpers";
import type { project, task_cache } from "@/shared/types";

const PROJECTS_FILE = "projects.json";
const tasks_file = (project_id: string) => `tasks/${project_id}.json`;

export const list_projects = () => read_json<project[]>(PROJECTS_FILE, []);

export async function get_project(project_id: string): Promise<project> {
  const found = (await list_projects()).find((item) => item.id === project_id);
  if (!found) throw new http_error("project not found", 404);
  return found;
}

export async function update_project(project_id: string, change: Partial<project>): Promise<project> {
  const all = await list_projects();
  const index = all.findIndex((item) => item.id === project_id);
  if (index < 0) throw new http_error("project not found", 404);
  all[index] = { ...all[index], ...change };
  await write_json(PROJECTS_FILE, all);
  return all[index];
}

// Auto PR covers tasks assigned from the moment it is switched on, never the backlog; switching it off and on moves that moment.
export async function set_auto_pr(project_id: string, enabled: boolean): Promise<project> {
  const already = (await get_project(project_id)).auto_pr;
  return update_project(project_id, { auto_pr: { enabled, since: enabled && already?.enabled ? already.since : new Date().toISOString() } });
}

export async function create_project(name: string, folder_path: string, description = "", logo: string | null = null): Promise<project> {
  const resolved = path.resolve(folder_path);
  const info = await stat(resolved).catch(() => null);
  if (!info?.isDirectory()) throw new http_error("that folder does not exist", 400);

  const created: project = {
    id: randomUUID(),
    name,
    description,
    logo,
    folder_path: resolved,
    created_at: new Date().toISOString(),
    setup_done: false,
    slack: null,
    plane: null,
  };
  await write_json(PROJECTS_FILE, [...(await list_projects()), created]);
  return created;
}

export async function delete_project(project_id: string): Promise<void> {
  const remaining = (await list_projects()).filter((item) => item.id !== project_id);
  await write_json(PROJECTS_FILE, remaining);
  await rm(path.join(get_data_dir(), tasks_file(project_id)), { force: true });
  await delete_task_edits(project_id);
  await Promise.all([delete_secret(`${project_id}:slack`), delete_secret(`${project_id}:plane`), delete_all_project_secrets(project_id)]);
}

export const read_task_cache = (project_id: string) => read_json<task_cache>(tasks_file(project_id), {});
// Both the web app and the server change the saved tasks, so every change goes through the shared lock.
export const update_task_cache = (project_id: string, change: (cache: task_cache) => task_cache | Promise<task_cache>) =>
  update_json<task_cache>(tasks_file(project_id), {}, change);
