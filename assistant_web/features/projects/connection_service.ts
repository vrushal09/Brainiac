import { delete_secret } from "@/shared/secret_store";
import type { oauth_source, project } from "@/shared/types";
import { update_project, update_task_cache } from "./project_store";

export async function disconnect_source(project_id: string, source: oauth_source): Promise<project> {
  await delete_secret(`${project_id}:${source}`);
  await update_task_cache(project_id, (cache) => {
    const { [source]: _removed, ...rest } = cache;
    return rest;
  });
  return update_project(project_id, { [source]: null });
}
