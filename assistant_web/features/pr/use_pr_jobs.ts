"use client";

import { useCallback, useEffect, useState } from "react";
import { PR_POLL_MS } from "@/config/constants";
import { call_api } from "@/shared/api_client";
import type { pr_job } from "@/shared/types";

type job_map = Record<string, pr_job>;

export function use_pr_jobs(project_id: string) {
  const [jobs, set_jobs] = useState<job_map>({});
  const [merging, set_merging] = useState<Record<string, boolean>>({});
  const [merge_errors, set_merge_errors] = useState<Record<string, string>>({});

  const load = useCallback(
    () => call_api<job_map>(`/api/pr?project_id=${project_id}`).then(set_jobs).catch(() => undefined),
    [project_id],
  );

  useEffect(() => {
    void load();
  }, [load]);

  // Poll only while something is running or waiting for you, so an idle page makes no requests.
  const any_active = Object.values(jobs).some((job) => job.status === "running" || job.status === "queued" || job.status === "needs_input" || job.preview?.status === "building");
  useEffect(() => {
    if (!any_active) return;
    const timer = setInterval(load, PR_POLL_MS);
    return () => clearInterval(timer);
  }, [any_active, load]);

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

  // Merges the pull request into the main branch. Only called from the confirm button.
  const merge = async (task_id: string) => {
    set_merging((current) => ({ ...current, [task_id]: true }));
    set_merge_errors((current) => ({ ...current, [task_id]: "" }));
    try {
      const job = await call_api<pr_job>("/api/pr/merge", "POST", { project_id, task_id });
      set_jobs((current) => ({ ...current, [task_id]: job }));
    } catch (failure) {
      set_merge_errors((current) => ({ ...current, [task_id]: (failure as Error).message }));
    } finally {
      set_merging((current) => ({ ...current, [task_id]: false }));
    }
  };

  // Starts or stops the preview of a pull request. A failure shows in the same place as a failed merge.
  const call_preview = async (task_id: string, method: "POST" | "DELETE") => {
    set_merge_errors((current) => ({ ...current, [task_id]: "" }));
    try {
      const job = await call_api<pr_job>("/api/pr/preview", method, { project_id, task_id });
      set_jobs((current) => ({ ...current, [task_id]: job }));
    } catch (failure) {
      set_merge_errors((current) => ({ ...current, [task_id]: (failure as Error).message }));
    }
  };
  const preview = (task_id: string) => call_preview(task_id, "POST");
  const stop_preview = (task_id: string) => call_preview(task_id, "DELETE");

  return { jobs, start, merge, merging, merge_errors, preview, stop_preview };
}
