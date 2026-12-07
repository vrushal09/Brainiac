"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { use_devices } from "@/features/devices/device_context";
import { call_api } from "@/shared/api_client";
import type { project } from "@/shared/types";

type projects_state = {
  projects: project[];
  loaded: boolean;
  error: string;
  upsert: (item: project) => void;
  remove: (project_id: string) => Promise<void>;
};

const Projects_context = createContext<projects_state | null>(null);

// One shared project list for the sidebar and every page, so a rename or a new project shows up everywhere at once.
export function Projects_provider({ children }: { children: React.ReactNode }) {
  const { device_epoch } = use_devices();
  const [projects, set_projects] = useState<project[]>([]);
  const [loaded, set_loaded] = useState(false);
  const [error, set_error] = useState("");

  useEffect(() => {
    set_error("");
    call_api<project[]>("/api/projects")
      .then(set_projects)
      .catch((failure) => {
        set_error((failure as Error).message);
      })
      .finally(() => set_loaded(true));
  }, [device_epoch]);

  const upsert = useCallback((item: project) => {
    set_projects((list) => (list.some((entry) => entry.id === item.id) ? list.map((entry) => (entry.id === item.id ? item : entry)) : [...list, item]));
  }, []);

  const remove = useCallback(async (project_id: string) => {
    await call_api(`/api/projects?id=${project_id}`, "DELETE");
    set_projects((list) => list.filter((entry) => entry.id !== project_id));
  }, []);

  const value = useMemo(() => ({ projects, loaded, error, upsert, remove }), [projects, loaded, error, upsert, remove]);
  return <Projects_context.Provider value={value}>{children}</Projects_context.Provider>;
}

export function use_projects(): projects_state {
  const value = useContext(Projects_context);
  if (!value) throw new Error("use_projects needs Projects_provider");
  return value;
}
