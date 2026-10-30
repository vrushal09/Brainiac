import { read_json, update_json } from "@/shared/data_store";
import type { pr_job } from "@/shared/types";

type job_map = Record<string, pr_job>;

const jobs_file = (project_id: string) => `pr_jobs/${project_id}.json`;

// Only the Assistant server writes these while a pull request is made; the web app just reads them.
export async function update_job(project_id: string, task_id: string, patch: Partial<pr_job>): Promise<pr_job> {
  let next = {} as pr_job;
  await update_json<job_map>(jobs_file(project_id), {}, (jobs) => {
    next = { ...jobs[task_id], ...patch, task_id } as pr_job;
    return { ...jobs, [task_id]: next };
  });
  return next;
}

export const read_jobs = (project_id: string) => read_json<job_map>(jobs_file(project_id), {});
