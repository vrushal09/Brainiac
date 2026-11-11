"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { call_api } from "@/shared/api_client";
import type { queue_view } from "@/app/api/queue/route";
import type { project, task_cache, task_edit, task_source } from "@/shared/types";

const QUEUE_POLL_MS = 1500;
const AUTO_RELOAD_MS = 30_000;

// Slack and Plane when connected; otherwise the local sessions are the only source.
export function active_sources(item: project): task_source[] {
  const connected: task_source[] = [];
  if (item.slack) connected.push("slack");
  if (item.plane) connected.push("plane");
  return connected.length ? connected : ["sessions"];
}

export type undo_info = { count: number; at: string; source: "user" | "auto" | "undo"; note: string };

export type sync_state = { status: "queued" | "running" | "failed"; message: string | null };

const EMPTY_QUEUE: queue_view = { online: true, jobs: [] };

export function use_tasks(item: project, ready: boolean) {
  const [cache, set_cache] = useState<task_cache>({});
  const [queue, set_queue] = useState<queue_view>(EMPTY_QUEUE);
  const [loaded, set_loaded] = useState(false);
  const [error, set_error] = useState("");
  const [dismissed, set_dismissed] = useState<string[]>([]);
  const [history, set_history] = useState<Record<string, undo_info>>({});
  const started = useRef(new Set<string>());
  const seen_active = useRef(new Set<string>());

  const load_history = useCallback(() => call_api<Record<string, undo_info>>(`/api/tasks/history?project_id=${item.id}`).then(set_history).catch(() => undefined), [item.id]);
  const load_tasks = useCallback(() => {
    void load_history();
    return call_api<task_cache>(`/api/tasks?project_id=${item.id}`).then(set_cache).catch(() => undefined);
  }, [item.id, load_history]);
  const load_queue = useCallback(() => call_api<queue_view>(`/api/queue?project_id=${item.id}`).then(set_queue).catch(() => undefined), [item.id]);

  // The server does the work, so the page only follows the queue: poll while a job is waiting or running, and reload the
  // tasks whenever a refresh job finishes.
  const active = queue.jobs.some((job) => job.status === "queued" || job.status === "running");
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(load_queue, QUEUE_POLL_MS);
    return () => clearInterval(timer);
  }, [active, load_queue]);

  useEffect(() => {
    const now_active = new Set(queue.jobs.filter((job) => job.type === "analyze" && job.status !== "failed").map((job) => job.id));
    const finished = [...seen_active.current].some((id) => !now_active.has(id));
    seen_active.current = now_active;
    if (finished) void load_tasks();
  }, [queue, load_tasks]);

  const refresh = useCallback(
    async (source: task_source) => {
      try {
        await call_api(`/api/tasks?project_id=${item.id}&source=${source}`, "POST");
        set_error("");
        await load_queue();
      } catch (failure) {
        set_error((failure as Error).message);
      }
    },
    [item.id, load_queue],
  );

  // Saves a hand edit and shows it at once. The server then pushes Plane tasks to Plane in the background.
  const edit_task = useCallback(
    async (task_id: string, change: task_edit) => {
      const source = task_id.split(":")[0] as task_source;
      const apply = (changed: task_edit) =>
        set_cache((current) => {
          const result = current[source];
          if (!result) return current;
          return { ...current, [source]: { ...result, items: result.items.map((task) => (task.id === task_id ? { ...task, ...changed } : task)) } };
        });
      apply(change);
      set_error("");
      try {
        const saved = await call_api<{ edit: task_edit; sync: unknown }>(`/api/tasks?project_id=${item.id}&task_id=${encodeURIComponent(task_id)}`, "PATCH", change);
        apply(saved.edit);
        void load_history();
        if (saved.sync) await load_queue();
      } catch {
        void load_tasks();
      }
    },
    [item.id, load_queue, load_tasks, load_history],
  );

  // Puts back what the last change replaced (also in Plane), then shows the restored task.
  const undo = useCallback(
    async (task_id: string) => {
      try {
        await call_api(`/api/tasks?project_id=${item.id}&task_id=${encodeURIComponent(task_id)}&undo=1`, "PATCH", {});
        set_error("");
        await Promise.all([load_tasks(), load_queue()]);
      } catch (failure) {
        set_error((failure as Error).message);
      }
    },
    [item.id, load_queue, load_tasks],
  );

  // Automatic changes (a pull request opened or merged) happen on the server, so look for them now and then.
  useEffect(() => {
    const timer = setInterval(() => void load_tasks(), AUTO_RELOAD_MS);
    return () => clearInterval(timer);
  }, [load_tasks]);

  useEffect(() => {
    void load_queue();
    void load_history();
    call_api<task_cache>(`/api/tasks?project_id=${item.id}`)
      .then(set_cache)
      .catch(() => set_cache({}))
      .finally(() => set_loaded(true));
  }, [item.id, load_queue, load_history]);

  // First visit to a source analyses it automatically; later visits show the saved result.
  useEffect(() => {
    if (!ready || !loaded) return;
    for (const source of active_sources(item)) {
      const key = `${item.id}:${source}`;
      if (cache[source] || started.current.has(key)) continue;
      started.current.add(key);
      void refresh(source);
    }
  }, [ready, loaded, item, cache, refresh]);

  const busy = queue.jobs.filter((job) => job.type === "analyze" && job.status !== "failed").map((job) => String(job.payload.source) as task_source);
  const sync: Record<string, sync_state> = {};
  for (const job of queue.jobs) {
    if (job.type !== "sync_to_provider" || (job.status === "failed" && dismissed.includes(job.id))) continue;
    sync[String(job.payload.task_id)] = { status: job.status as sync_state["status"], message: job.message };
  }
  const failures = queue.jobs.filter((job) => job.status === "failed" && !dismissed.includes(job.id) && job.type !== "analyze");
  const notice = error || (failures[0] ? `Not updated in the source: ${failures[0].message ?? "unknown reason"}` : "");
  const waiting = !queue.online && active;

  const clear_notice = () => {
    set_error("");
    set_dismissed((current) => [...current, ...failures.map((job) => job.id)]);
  };

  return { cache, busy, loaded, refresh, reload: load_tasks, edit_task, undo, history, sync, notice, clear_notice, server_offline: waiting };
}
