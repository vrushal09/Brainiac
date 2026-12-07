"use client";

import { useSearchParams } from "next/navigation";
import { useRef, useState } from "react";
import { use_pr_jobs } from "@/features/pr/use_pr_jobs";
import { Icon, type icon_name } from "@/shared/icons";
import { SOURCES, source_label } from "@/shared/sources";
import type { project, task_edit, task_item } from "@/shared/types";
import { order_tasks, STATUS_LABEL } from "./task_meta";
import { Chat_panel } from "@/features/chat/chat_panel";
import { Report_panel } from "@/features/pr/report_panel";
import { Task_row } from "./task_row";
import { active_sources, use_tasks } from "./use_tasks";

const UNDO_TOAST_MS = 8000;

type tab_id = "todo" | "in_progress" | "done";

const TABS: { id: tab_id; label: string }[] = [
  { id: "todo", label: "To do" },
  { id: "in_progress", label: "In progress" },
  { id: "done", label: "Finished" },
];

const is_working = (job: { status: string } | undefined) =>
  job?.status === "queued" || job?.status === "running" || job?.status === "needs_input";

function Metric({ title, value, icon, hint }: { title: string; value: number; icon: icon_name; hint: string }) {
  return (
    <div className="metric metric_icon" title={hint}>
      <span className="icon_tile"><Icon name={icon} /></span>
      <div>
        <p className="t">{title}</p>
        <p className="v">{value}</p>
      </div>
    </div>
  );
}

export function Task_overview({ item }: { item: project }) {
  const { cache, busy, loaded, refresh, edit_task, undo, history, sync, notice, clear_notice, server_offline } = use_tasks(item, true);
  const { jobs, start: start_pr, merge, merging, merge_errors, preview, stop_preview } = use_pr_jobs(item.id);
  const [chat_task_id, set_chat_task_id] = useState<string | null>(useSearchParams().get("chat"));
  const [report_task_id, set_report_task_id] = useState<string | null>(null);
  const [show_unassigned, set_show_unassigned] = useState(false);
  const [tab, set_tab] = useState<tab_id>("todo");
  const [toast, set_toast] = useState<{ task_id: string; text: string } | null>(null);
  const toast_timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const shown_sources = SOURCES.filter((source) => active_sources(item).includes(source) || cache[source]);
  const pool = shown_sources.flatMap((source) => cache[source]?.items ?? []);
  const unassigned_total = pool.filter((task) => task.owner === "unassigned").length;
  const all_tasks = show_unassigned ? pool : pool.filter((task) => task.owner === "me");

  const in_tab = (task: task_item, target: tab_id): boolean => {
    if (target === "done") return task.status === "done";
    if (target === "in_progress") return task.status === "in_progress" || task.status === "blocked" || is_working(jobs[task.id]);
    return task.status === "todo" && !is_working(jobs[task.id]);
  };

  const visible = order_tasks(all_tasks.filter((task) => in_tab(task, tab)));
  const count_of = (target: tab_id) => all_tasks.filter((task) => in_tab(task, target)).length;
  const errors = shown_sources.filter((source) => cache[source]?.error);
  const is_busy = busy.length > 0;
  const chat_task = chat_task_id ? pool.find((task) => task.id === chat_task_id) : undefined;

  const change_task = (task: task_item, change: task_edit) => {
    void edit_task(task.id, change);
    if (!change.status && !change.state_id) return;
    const label = change.status ? STATUS_LABEL[change.status].toLowerCase() : "updated";
    set_toast({ task_id: task.id, text: `“${task.title.slice(0, 40)}” ${change.status === "done" ? "marked finished" : `set to ${label}`}` });
    if (toast_timer.current) clearTimeout(toast_timer.current);
    toast_timer.current = setTimeout(() => set_toast(null), UNDO_TOAST_MS);
  };

  const tab_label = TABS.find((t) => t.id === tab)?.label ?? "Tasks";

  return (
    <div className="stack" style={{ gap: 20 }}>
      <div className="metric_strip">
        <Metric title="To do" value={count_of("todo")} icon="tasks" hint="Assigned tasks not started yet" />
        <Metric title="In progress" value={count_of("in_progress")} icon="clock" hint="Plane tasks assigned to you & In Progress start automatically" />
        <Metric title="Finished" value={count_of("done")} icon="ok" hint="Completed tasks ready to raise or merge PR" />
        <Metric title="Unassigned" value={unassigned_total} icon="hash" hint="Plane items nobody owns yet" />
      </div>

      <div className="row" style={{ justifyContent: "space-between" }}>
        <div className="pills status_pills" role="tablist" aria-label="Status">
          {TABS.map((t) => (
            <button key={t.id} className="pill" role="tab" aria-selected={tab === t.id} onClick={() => set_tab(t.id)}>
              {t.label}
              <span className="pill_count">{count_of(t.id)}</span>
            </button>
          ))}
        </div>
        <div className="row">
          {(unassigned_total > 0 || show_unassigned) && (
            <button
              className="btn btn_secondary btn_sm"
              aria-pressed={show_unassigned}
              onClick={() => set_show_unassigned((value) => !value)}
              title={show_unassigned ? "Hide unassigned tasks" : "Show unassigned tasks too"}
            >
              <Icon name="user" />
              Unassigned
              <span className="pill_count">{unassigned_total}</span>
            </button>
          )}
          <button
            className={`btn btn_secondary btn_sm ${is_busy ? "loading" : ""}`}
            disabled={is_busy}
            onClick={() => shown_sources.forEach((source) => refresh(source))}
          >
            {!is_busy && <Icon name="refresh" />}
            {is_busy ? "Syncing Plane" : "Refresh"}
          </button>
        </div>
      </div>

      {server_offline && (
        <div className="notice" role="status">
          <Icon name="alert" />
          <div className="m">The Assistant Build server is not running. Your changes are saved and will be sent as soon as it starts.</div>
        </div>
      )}

      {notice && (
        <div className="notice notice_error" role="alert">
          <Icon name="alert" />
          <div className="m">{notice}</div>
          <button className="icon_btn" style={{ width: 24, height: 24 }} onClick={clear_notice} aria-label="Dismiss"><Icon name="x" /></button>
        </div>
      )}

      {errors.map((source) => (
        <div className="notice notice_error" role="alert" key={source}>
          <Icon name="alert" />
          <div className="m"><b>{source_label(source)}:</b> {cache[source]?.error}</div>
        </div>
      ))}

      <section className="panel">
        <div className="group_bar">
          <span>{tab_label}<b>{visible.length}</b> {visible.length === 1 ? "task" : "tasks"}</span>
        </div>
        {!loaded || (is_busy && visible.length === 0) ? (
          <div className="panel_body" aria-busy="true" aria-label="Loading">
            <div className="skel" /><div className="skel" style={{ width: "75%" }} /><div className="skel" style={{ width: "55%" }} />
          </div>
        ) : visible.length === 0 ? (
          <div className="empty">
            <p>No {tab_label.toLowerCase()} tasks</p>
            <p>
              {tab === "in_progress"
                ? "Move a Plane task assigned to you to In Progress and Assistant will start working on it automatically."
                : `Nothing in ${tab_label.toLowerCase()} right now.`}
            </p>
          </div>
        ) : (
          <div className="divide">
            {visible.map((task: task_item) => (
              <Task_row
                key={task.id}
                task={task}
                job={jobs[task.id]}
                states={task.plane_ref ? cache.plane?.states?.[task.plane_ref.project_id] : undefined}
                sync={sync[task.id]}
                on_create_pr={() => { set_chat_task_id(task.id); void start_pr(task.id); }}
                on_report={() => set_report_task_id(task.id)}
                on_chat={() => set_chat_task_id(task.id)}
                on_merge={() => void merge(task.id)}
                on_preview={() => void preview(task.id)}
                on_stop_preview={() => void stop_preview(task.id)}
                merging={merging[task.id]}
                merge_error={merge_errors[task.id]}
                on_edit={(change) => change_task(task, change)}
                undo={history[task.id]}
                on_undo={() => void undo(task.id)}
              />
            ))}
          </div>
        )}
      </section>

      {toast && (
        <div className="undo_toast" role="status">
          <span>{toast.text}</span>
          <button className="btn btn_sm" onClick={() => { set_toast(null); void undo(toast.task_id); }}><Icon name="undo" />Undo</button>
        </div>
      )}
      {report_task_id && <Report_panel project_id={item.id} task_id={report_task_id} job={jobs[report_task_id]} on_preview={() => void preview(report_task_id)} on_close={() => set_report_task_id(null)} />}
      {chat_task && <Chat_panel key={chat_task.id} project_id={item.id} task={chat_task} job={jobs[chat_task.id]} on_close={() => set_chat_task_id(null)} />}
    </div>
  );
}
