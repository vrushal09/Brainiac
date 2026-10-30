"use client";

import { useCallback, useEffect, useState } from "react";
import { PR_POLL_MS } from "@/config/constants";
import { call_api } from "@/shared/api_client";
import type { pr_job } from "@/shared/types";

type job_map = Record<string, pr_job>;

export function use_pr_jobs(project_id: string) {
  const [jobs, set_jobs] = useState<job_map>({});

  const load = useCallback(
    () => call_api<job_map>(`/api/pr?project_id=${project_id}`).then(set_jobs).catch(() => undefined),
    [project_id],
  );

  useEffect(() => {
    void load();
  }, [load]);

  // Poll only while something is running, so an idle page makes no requests.
  const any_running = Object.values(jobs).some((job) => job.status === "running" || job.status === "queued");
  useEffect(() => {
    if (!any_running) return;
    const timer = setInterval(load, PR_POLL_MS);
    return () => clearInterval(timer);
  }, [any_running, load]);

  const start = async (task_id: string) => {
    try {
      const job = await call_api<pr_job>("/api/pr", "POST", { project_id, task_id });
      set_jobs((current) => ({ ...current, [task_id]: job }));
    } catch (failure) {
      const now = new Date().toISOString();
      const failed: pr_job = { task_id, status: "failed", step: null, message: (failure as Error).message, pr_url: null, branch: null, started_at: now, finished_at: now };
      set_jobs((current) => ({ ...current, [task_id]: failed }));
    }
  };

  return { jobs, start };
}
