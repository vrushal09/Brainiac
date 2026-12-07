"use client";

import { useState } from "react";
import { Markdown_text } from "@/shared/markdown_text";
import { Pr_action, Pr_icon } from "@/features/pr/pr_action";
import { Icon } from "@/shared/icons";
import { Brand_logo, source_label } from "@/shared/sources";
import type { plane_state_option, pr_job, task_edit, task_item, task_status } from "@/shared/types";
import { status_of_group } from "@/features/plane/plane_states";
import type { sync_state, undo_info } from "./use_tasks";
import { describe_due, format_day, STATUS_LABEL, STATUS_ORDER } from "./task_meta";
import { STATE_LABEL, state_of } from "@/shared/task_state";

type task_row_props = {
  task: task_item;
  job: pr_job | undefined;
  states: plane_state_option[] | undefined; // the project's own states, when the task comes from Plane
  sync: sync_state | undefined;
  on_create_pr: () => void;
  on_chat: () => void;
  on_report: () => void;
  on_merge: () => void;
  on_preview: () => void;
  on_stop_preview: () => void;
  merging?: boolean;
  merge_error?: string;
  on_edit: (change: task_edit) => void;
  undo?: undo_info;
  on_undo: () => void;
};

const PRIORITY_LABEL = { high: "High", medium: "Medium", low: "Low" } as const;

function Date_field({ label, value, on_change }: { label: string; value: string | null; on_change: (value: string | null) => void }) {
  return (
    <label className="date_field">
      <span>{label}</span>
      <input type="date" value={value ?? ""} onChange={(event) => on_change(event.target.value || null)} />
      {value && <button type="button" className="icon_btn" onClick={() => on_change(null)} aria-label={`Clear ${label.toLowerCase()}`}><Icon name="x" /></button>}
    </label>
  );
}

// One line per task: source logo, title, status, date, arrow. The detail opens under it.
export function Task_row({ task, job, states, sync, on_create_pr, on_chat, on_report, on_merge, on_preview, on_stop_preview, merging, merge_error, on_edit, undo, on_undo }: task_row_props) {
  const [open, set_open] = useState(false);
  const due = describe_due(task);
  // The colour follows the label you read. A Plane task shows its Plane state's name, so the colour comes from that state,
  // never from a separate local status; "Blocked" is its own badge.
  const shown_state = task.state_id ? states?.find((state) => state.id === task.state_id) : undefined;
  const shown_status: task_status = shown_state ? status_of_group(shown_state.group) : task.status;
  const blocked_over_state = Boolean(shown_state) && task.status === "blocked";
  const plain = state_of(task.status, job ? { status: job.status, waiting_for: job.waiting_for, pr_url: job.pr_url, merged: Boolean(job.merged_at), step: job.step, message: job.message } : null);

  return (
    <div className={`task_row ${open ? "open" : ""} ${task.status === "done" ? "is_done" : ""}`}>
      <div className="task_line">
        <button type="button" className={`icon_btn expand_btn ${open ? "open" : ""}`} onClick={() => set_open((value) => !value)} aria-expanded={open} aria-label={open ? "Hide summary" : "Show summary"} title={open ? "Hide summary" : "Show summary"}>
          <Icon name="chev_right" />
        </button>
        <span className="task_logo" title={source_label(task.source)}><Brand_logo brand={task.source} size={20} /></span>
        <div className="task_main">
          <button type="button" className="task_title task_title_btn" onClick={() => set_open((value) => !value)} aria-expanded={open}>{task.title}</button>
          <p className="task_sub">
            <span className={`state_line state_${plain}`}><i /><b>{STATE_LABEL[plain]}</b></span>
            <span title="Where it came from"><Icon name="hash" />{task.origin}</span>
            <span title="Assigned to"><Icon name="user" />{task.owner === "me" ? "Assigned to you" : "Unassigned"}</span>
            {task.updated_at && <span title="Date"><Icon name="calendar" />{format_day(task.updated_at.slice(0, 10))}</span>}
          </p>
        </div>
        <div className="task_state">
          {states?.length && task.state_id && states.some((state) => state.id === task.state_id) ? (
            <select className={`status_select status_${shown_status}`} value={task.state_id} aria-label={`Status of ${task.title}`} onChange={(event) => {
              const state = states.find((candidate) => candidate.id === event.target.value);
              if (state) on_edit({ state_id: state.id, status: status_of_group(state.group) });
            }}>
              {states.map((state) => <option key={state.id} value={state.id}>{state.name}</option>)}
            </select>
          ) : (
            <select className={`status_select status_${task.status}`} value={task.status} aria-label={`Status of ${task.title}`} onChange={(event) => on_edit({ status: event.target.value as task_status })}>
              {STATUS_ORDER.map((status) => <option key={status} value={status}>{STATUS_LABEL[status]}</option>)}
            </select>
          )}
          {blocked_over_state && <span className="blocked_badge" title="Blocked in the Assistant. Plane has no blocked state, so Plane still shows the state on the left.">Blocked</span>}
          {undo && (
            <button type="button" className="icon_btn" onClick={on_undo} title={`Undo the last change${undo.note ? `: ${undo.note}` : ""}${undo.source === "auto" ? " (made automatically)" : ""}`} aria-label={`Undo the last change to ${task.title}`}>
              <Icon name="undo" />
            </button>
          )}
          {sync && sync.status !== "failed" && <span className="icon_btn" role="status" title="Updating in Plane" aria-label="Updating in Plane"><span className="mini_spin" /></span>}
          {sync?.status === "failed" && <span className="icon_btn pr_failed" title={`Not updated in Plane: ${sync.message ?? ""}`}><Icon name="alert" /></span>}
          {due && <span className={`due due_${due.tone}`}><Icon name="calendar" />{due.text}</span>}
          {task.owner === "unassigned" && (
            <button type="button" className="icon_btn" onClick={() => on_edit({ owner: "me" })} title="Assign to me" aria-label={`Assign ${task.title} to me`}>
              <Icon name="user_plus" />
            </button>
          )}
          {task.status === "done" ? (
            job?.status === "running" || job?.status === "queued" || job?.status === "needs_input" ? (
              <Pr_icon job={job} on_create={on_create_pr} on_chat={on_chat} on_merge={on_merge} />
            ) : job?.status === "done" && job.pr_url ? (
              job.merged_at ? (
                <a className="btn btn_secondary btn_sm" href={job.pr_url} target="_blank" rel="noopener noreferrer">
                  <Icon name="merge" />
                  Merged
                </a>
              ) : (
                <button
                  type="button"
                  className={`btn btn_primary btn_sm ${merging ? "loading" : ""}`}
                  disabled={merging}
                  onClick={on_merge}
                  title={merge_error || "Merge pull request"}
                >
                  <Icon name="merge" />
                  {merging ? "Merging" : "Merge PR"}
                </button>
              )
            ) : (
              <button type="button" className="btn btn_primary btn_sm" onClick={on_create_pr} title="Raise pull request">
                <Icon name="pull_request" />
                Raise PR
              </button>
            )
          ) : (
            <Pr_icon job={job} on_create={on_create_pr} on_chat={on_chat} on_merge={on_merge} />
          )}
        </div>
      </div>

      {open && (
        <div className="task_detail">
          {task.summary ? <Markdown_text text={task.summary} class_name="text_sm c_secondary" /> : <p className="text_sm c_secondary">No summary for this task.</p>}
          {task.reason && <p className="text_xs c_quaternary">Why: {task.reason}</p>}
          <div className="task_facts">
            <span className={`kind kind_${task.priority}`}><i />{PRIORITY_LABEL[task.priority]} priority</span>
            {task.stage && <span className="badge badge_gray">{task.stage}</span>}
            {task.url && <a className="text_xs link_inline" href={task.url} target="_blank" rel="noopener noreferrer">Open in {source_label(task.source)} <Icon name="arrow_up_right" /></a>}
          </div>
          {shown_state && task.status !== "done" && (
            <button type="button" className="btn btn_secondary btn_sm" onClick={() => on_edit(blocked_over_state ? { state_id: shown_state.id, status: shown_status } : { status: "blocked" })}>
              {blocked_over_state ? "Unblock" : "Mark blocked"}
            </button>
          )}
          <div className="task_dates">
            <Date_field label="Due" value={task.due_at} on_change={(value) => on_edit({ due_at: value })} />
            {task.status === "done" && <Date_field label="Completed" value={task.completed_at} on_change={(value) => on_edit({ completed_at: value })} />}
          </div>
          {job && <Pr_action job={job} on_create={on_create_pr} on_chat={on_chat} on_report={on_report} on_merge={on_merge} on_preview={on_preview} on_stop_preview={on_stop_preview} merging={merging} merge_error={merge_error} />}
        </div>
      )}
    </div>
  );
}
