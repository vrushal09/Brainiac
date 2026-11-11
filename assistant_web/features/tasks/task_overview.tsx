"use client";

import { useRef, useState } from "react";
import { use_pr_jobs } from "@/features/pr/use_pr_jobs";
import { Icon, type icon_name } from "@/shared/icons";
import { Brand_logo, SOURCES, source_label } from "@/shared/sources";
import type { project, task_edit, task_item, task_source, task_status } from "@/shared/types";
import { is_overdue, order_tasks, STATUS_LABEL, STATUS_ORDER } from "./task_meta";
import { DATE_FILTERS, matches_date, type date_filter } from "./task_filters";
import { call_api } from "@/shared/api_client";
import { Chat_panel } from "@/features/chat/chat_panel";
import { Report_panel } from "@/features/pr/report_panel";
import { Code_check_panel } from "./code_check_panel";
import { Task_row } from "./task_row";
import { active_sources, use_tasks } from "./use_tasks";

const UNDO_TOAST_MS = 8000;

type status_filter = "all" | task_status | "overdue" | "working" | "assistant";

// Claude is on this task right now: a pull request that is queued, running, or waiting for you.
// The Assistant raised a pull request for this task, whatever the task's own status says.
const is_assisted = (job: { pr_url: string | null } | undefined) => Boolean(job?.pr_url);
const is_working = (job: { status: string } | undefined) => job?.status === "queued" || job?.status === "running" || job?.status === "needs_input";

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
  const { cache, busy, loaded, refresh, reload, edit_task, undo, history, sync, notice, clear_notice, server_offline } = use_tasks(item, true);
  const { jobs, start: start_pr, merge, merging, merge_errors, preview, stop_preview } = use_pr_jobs(item.id);
  const [chat_task_id, set_chat_task_id] = useState<string | null>(null);
  const [report_task_id, set_report_task_id] = useState<string | null>(null);
  const [filter, set_filter] = useState<"all" | task_source>("all");
  const [show_unassigned, set_show_unassigned] = useState(false);
  const [status, set_status] = useState<status_filter>("all");
  const [when, set_when] = useState<date_filter>("any");
  const [toast, set_toast] = useState<{ task_id: string; text: string } | null>(null);
  const [auto_pr, set_auto_pr] = useState(item.auto_pr?.enabled === true);
  const toast_timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const shown_sources = SOURCES.filter((source) => active_sources(item).includes(source) || cache[source]);
  const pool = shown_sources.flatMap((source) => cache[source]?.items ?? []);
  const unassigned_total = pool.filter((task) => task.owner === "unassigned").length;
  // Only tasks assigned to me by default; the Unassigned button adds the rest to the list and the numbers.
  const all_tasks = show_unassigned ? pool : pool.filter((task) => task.owner === "me");
  const by_source = filter === "all" ? all_tasks : all_tasks.filter((task) => task.source === filter);
  const in_source = by_source.filter((task) => matches_date(task, when));
  const date_count = (name: date_filter) => by_source.filter((task) => matches_date(task, name)).length;
  const matches = (task: task_item) => (status === "all" ? true : status === "working" ? is_working(jobs[task.id]) : status === "assistant" ? is_assisted(jobs[task.id]) : status === "overdue" ? is_overdue(task) : task.status === status);
  const visible = order_tasks(in_source.filter(matches));
  const count_of = (name: status_filter) => in_source.filter((task) => (name === "all" ? true : name === "working" ? is_working(jobs[task.id]) : name === "assistant" ? is_assisted(jobs[task.id]) : name === "overdue" ? is_overdue(task) : task.status === name)).length;
  const overdue_count = count_of("overdue");
  const errors = shown_sources.filter((source) => cache[source]?.error);
  const is_busy = busy.length > 0;
  const chat_task = chat_task_id ? pool.find((task) => task.id === chat_task_id) : undefined;

  // A status change shows a short "Undo" bar, so a slip of the mouse is one click to take back.
  const change_task = (task: task_item, change: task_edit) => {
    void edit_task(task.id, change);
    if (!change.status && !change.state_id) return;
    const label = change.status ? STATUS_LABEL[change.status].toLowerCase() : "updated";
    set_toast({ task_id: task.id, text: `“${task.title.slice(0, 40)}” ${change.status === "done" ? "marked completed" : `set to ${label}`}` });
    if (toast_timer.current) clearTimeout(toast_timer.current);
    toast_timer.current = setTimeout(() => set_toast(null), UNDO_TOAST_MS);
  };

  // Marked completed from the code check: show the new status and the same Undo bar as a hand edit.
  const completed_from_check = (task_id: string) => {
    void reload();
    const task = pool.find((candidate) => candidate.id === task_id);
    set_toast({ task_id, text: `“${(task?.title ?? "Task").slice(0, 40)}” marked completed` });
    if (toast_timer.current) clearTimeout(toast_timer.current);
    toast_timer.current = setTimeout(() => set_toast(null), UNDO_TOAST_MS);
  };

  const toggle_auto_pr = (enabled: boolean) => {
    set_auto_pr(enabled);
    void call_api(`/api/projects?id=${item.id}`, "PATCH", { auto_pr: enabled }).catch(() => set_auto_pr(!enabled));
  };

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
          <label className="switch_label" title="Start a pull request by itself for tasks assigned to you from now on">
            <input type="checkbox" checked={auto_pr} onChange={(event) => toggle_auto_pr(event.target.checked)} />
            Auto PR
          </label>
          {SOURCES.filter((source) => !active_sources(item).includes(source) && source === "sessions").map((source) => (
            <button key={source} className="btn btn_secondary btn_sm" disabled={is_busy} onClick={() => refresh(source)}>
              Analyze sessions
            </button>
          ))}
          <Code_check_panel project_id={item.id} on_completed={completed_from_check} />
          <button className={`btn btn_secondary btn_sm ${is_busy ? "loading" : ""}`} disabled={is_busy} onClick={() => shown_sources.forEach((source) => refresh(source))}>
            {!is_busy && <Icon name="refresh" />}
            {is_busy ? "Claude is analyzing" : "Refresh"}
          </button>
        </div>
      </div>

      <div className="pills status_pills date_pills" role="tablist" aria-label="Date">
        {DATE_FILTERS.map((option) => (
          <button key={option.id} className="pill" role="tab" title={option.hint} aria-selected={when === option.id} onClick={() => set_when(option.id)}>
            {option.label}
            {option.id !== "any" && <span className="pill_count">{date_count(option.id)}</span>}
          </button>
        ))}
      </div>

      <div className="pills status_pills" role="tablist" aria-label="Status">
        {(["all", "working", ...STATUS_ORDER, "assistant", ...(overdue_count ? (["overdue"] as const) : [])] as status_filter[]).map((name) => (
          <button key={name} className="pill" role="tab" aria-selected={status === name} onClick={() => set_status(name)}>
            {name === "all" ? "All" : name === "working" ? "Working" : name === "assistant" ? "By Assistant" : name === "overdue" ? "Overdue" : STATUS_LABEL[name]}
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
          <div className="empty"><p>No tasks found</p><p>{status === "all" ? "Nothing" : status === "working" ? "Claude is not working on anything" : status === "assistant" ? "The Assistant has not raised a pull request for any task yet" : `Nothing marked ${status === "overdue" ? "overdue" : STATUS_LABEL[status].toLowerCase()}`} for you in {filter === "all" ? "these sources" : source_label(filter)} right now.</p></div>
        ) : (
          <div className="divide">{visible.map((task: task_item) => <Task_row key={task.id} task={task} job={jobs[task.id]} states={task.plane_ref ? cache.plane?.states?.[task.plane_ref.project_id] : undefined} sync={sync[task.id]} on_create_pr={() => { set_chat_task_id(task.id); void start_pr(task.id); }} on_report={() => set_report_task_id(task.id)} on_chat={() => set_chat_task_id(task.id)} on_merge={() => void merge(task.id)} on_preview={() => void preview(task.id)} on_stop_preview={() => void stop_preview(task.id)} merging={merging[task.id]} merge_error={merge_errors[task.id]} on_edit={(change) => change_task(task, change)} undo={history[task.id]} on_undo={() => void undo(task.id)} />)}</div>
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
