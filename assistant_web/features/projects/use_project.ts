"use client";

import { useParams, useRouter } from "next/navigation";
import { useState } from "react";
import { use_projects } from "@/features/shell/projects_context";
import { call_api } from "@/shared/api_client";
import type { project } from "@/shared/types";

// The project the address points at, read from the shared list, plus the one change every project screen needs.
export function use_project() {
  const { project_id } = useParams<{ project_id: string }>();
  const router = useRouter();
  const { projects, upsert } = use_projects();
  const [finishing, set_finishing] = useState(false);
  const [finish_error, set_finish_error] = useState("");

  const item = projects.find((entry) => entry.id === project_id) ?? null;

  // Marks the connect step done (connected or skipped) and goes to the tasks.
  const finish_setup = async () => {
    set_finishing(true);
    set_finish_error("");
    try {
      upsert(await call_api<project>(`/api/projects?id=${project_id}`, "PATCH", { setup_done: true }));
      router.push(`/projects/${project_id}`);
    } catch (failure) {
      set_finish_error((failure as Error).message);
    } finally {
      set_finishing(false);
    }
  };

  return { item, upsert, finish_setup, finishing, finish_error };
}
