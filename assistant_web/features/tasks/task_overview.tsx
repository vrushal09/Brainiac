"use client";

import { useState } from "react";
import { use_pr_jobs } from "@/features/pr/use_pr_jobs";
import { Icon, type icon_name } from "@/shared/icons";
import { Brand_logo, SOURCES, source_label } from "@/shared/sources";
import type { project, task_item, task_source, task_status } from "@/shared/types";
import { is_overdue, order_tasks, STATUS_LABEL, STATUS_ORDER } from "./task_meta";
import { Chat_panel } from "@/features/chat/chat_panel";
import { Task_row } from "./task_row";
import { active_sources, use_tasks } from "./use_tasks";

type status_filter = "all" | task_status | "overdue";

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
  const { cache, busy, loaded, refresh, edit_task, sync, notice, clear_notice, server_offline } = use_tasks(item, true);
  const { jobs, start: start_pr, merge, merging, merge_errors, preview, stop_preview } = use_pr_jobs(item.id);
  const [chat_task_id, set_chat_task_id] = useState<string | null>(null);
  const [filter, set_filter] = useState<"all" | task_source>("all");
  const [show_unassigned, set_show_unassigned] = useState(false);
  const [status, set_status] = useState<status_filter>("all");

  const shown_sources = SOURCES.filter((source) => active_sources(item).includes(source) || cache[source]);
  const pool = shown_sources.flatMap((source) => cache[source]?.items ?? []);
  const unassigned_total = pool.filter((task) => task.owner === "unassigned").length;
  // Only tasks assigned to me by default; the Unassigned button adds the rest to the list and the numbers.
  const all_tasks = show_unassigned ? pool : pool.filter((task) => task.owner === "me");
  const in_source = filter === "all" ? all_tasks : all_tasks.filter((task) => task.source === filter);
  const matches = (task: task_item) => (status === "all" ? true : status === "overdue" ? is_overdue(task) : task.status === status);
  const visible = order_tasks(in_source.filter(matches));
  const count_of = (name: status_filter) => in_source.filter((task) => (name === "all" ? true : name === "overdue" ? is_overdue(task) : task.status === name)).length;
  const overdue_count = count_of("overdue");
  const errors = shown_sources.filter((source) => cache[source]?.error);
  const is_busy = busy.length > 0;
  const chat_task = chat_task_id ? pool.find((task) => task.id === chat_task_id) : undefined;

  return (
    <div className="stack" style={{ gap: 20 }}>
      <div className="metric_strip">
        <Metric title="All tasks" value={all_tasks.length} icon="tasks" hint="Every task found in your sources" />
        <Metric title="Assigned to me" value={all_tasks.filter((task) => task.owner === "me").length} icon="user" hint="Assigned to you, or Slack messages that ask you to act" />
        <Metric title="Unassigned" value={unassigned_total} icon="hash" hint="Plane items nobody owns yet. Use the Unassigned button to list them and assign them to yourself" />
        <Metric title="High priority" value={all_tasks.filter((task) => task.priority === "high").length} icon="alert" hint="Tasks marked high priority" />
      </div>

      <div className="row" style={{ justifyContent: "space-between" }}>
        <div className="pills" role="tablist">
          {(["all", ...shown_sources] as const).map((name) => (
            <button key={name} className="pill" role="tab" aria-selected={filter === name} onClick={() => set_filter(name)}>
              {name === "all" ? "All" : <><Brand_logo brand={name} size={14} />{source_label(name)}</>}
            </button>
          ))}
        </div>
        <div className="row">
          {(unassigned_total > 0 || show_unassigned) && (
            <button className="btn btn_secondary btn_sm" aria-pressed={show_unassigned} onClick={() => set_show_unassigned((value) => !value)} title={show_unassigned ? "Hide unassigned tasks" : "Show unassigned tasks too"}>
              <Icon name="user" />
              Unassigned
              <span className="pill_count">{unassigned_total}</span>
            </button>
          )}
          {SOURCES.filter((source) => !active_sources(item).includes(source) && source === "sessions").map((source) => (
            <button key={source} className="btn btn_secondary btn_sm" disabled={is_busy} onClick={() => refresh(source)}>
              Analyze sessions
            </button>
          ))}
          <button className={`btn btn_secondary btn_sm ${is_busy ? "loading" : ""}`} disabled={is_busy} onClick={() => shown_sources.forEach((source) => refresh(source))}>
            {!is_busy && <Icon name="refresh" />}
            {is_busy ? "Claude is analyzing" : "Refresh"}
          </button>
        </div>
      </div>

      <div className="pills status_pills" role="tablist" aria-label="Status">
        {(["all", ...STATUS_ORDER, ...(overdue_count ? (["overdue"] as const) : [])] as status_filter[]).map((name) => (
          <button key={name} className="pill" role="tab" aria-selected={status === name} onClick={() => set_status(name)}>
            {name === "all" ? "All" : name === "overdue" ? "Overdue" : STATUS_LABEL[name]}
            <span className="pill_count">{count_of(name)}</span>
          </button>
        ))}
      </div>

      {server_offline && (
        <div className="notice" role="status">
          <Icon name="alert" />
          <div className="m">The Assistant server is not running. Your changes are saved and will be sent as soon as it starts.</div>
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
          <span>{filter === "all" ? "All sources" : source_label(filter)}<b>{visible.length}</b> {visible.length === 1 ? "task" : "tasks"}</span>
        </div>
        {!loaded || (is_busy && visible.length === 0) ? (
          <div className="panel_body" aria-busy="true" aria-label="Loading">
            <div className="skel" /><div className="skel" style={{ width: "75%" }} /><div className="skel" style={{ width: "55%" }} />
          </div>
        ) : visible.length === 0 ? (
          <div className="empty"><p>No tasks found</p><p>{status === "all" ? "Nothing" : `Nothing marked ${status === "overdue" ? "overdue" : STATUS_LABEL[status].toLowerCase()}`} for you in {filter === "all" ? "these sources" : source_label(filter)} right now.</p></div>
        ) : (
          <div className="divide">{visible.map((task: task_item) => <Task_row key={task.id} task={task} job={jobs[task.id]} states={task.plane_ref ? cache.plane?.states?.[task.plane_ref.project_id] : undefined} sync={sync[task.id]} on_create_pr={() => { set_chat_task_id(task.id); void start_pr(task.id); }} on_chat={() => set_chat_task_id(task.id)} on_merge={() => void merge(task.id)} on_preview={() => void preview(task.id)} on_stop_preview={() => void stop_preview(task.id)} merging={merging[task.id]} merge_error={merge_errors[task.id]} on_edit={(change) => void edit_task(task.id, change)} />)}</div>
        )}
      </section>
      {chat_task && <Chat_panel key={chat_task.id} project_id={item.id} task={chat_task} job={jobs[chat_task.id]} on_close={() => set_chat_task_id(null)} />}
    </div>
  );
}
