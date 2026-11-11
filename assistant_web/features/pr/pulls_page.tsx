"use client";

import { useCallback, useEffect, useState } from "react";
import { Page_header } from "@/features/shell/page_header";
import { Project_header } from "@/features/projects/project_header";
import { use_project } from "@/features/projects/use_project";
import { call_api } from "@/shared/api_client";
import { Icon } from "@/shared/icons";
import type { pr_job } from "@/shared/types";
import { use_pr_jobs } from "./use_pr_jobs";
import { Report_panel } from "./report_panel";
import type { merge_method, repo_pr } from "./repo_pr_shape";

const REFRESH_MS = 30_000;
const METHODS: { id: merge_method; label: string }[] = [
  { id: "merge", label: "Merge commit" },
  { id: "squash", label: "Squash and merge" },
  { id: "rebase", label: "Rebase and merge" },
];
const CHECK_LABEL = { passing: "Checks pass", failing: "Checks failing", pending: "Checks running", none: "No checks" } as const;
const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short" });

type pull_row_props = { pr: repo_pr; project_id: string; job: pr_job | undefined; on_changed: () => void; on_report: () => void; on_build: () => void };

function Pull_row({ pr, project_id, job, on_changed, on_report, on_build }: pull_row_props) {
  const [confirming, set_confirming] = useState(false);
  const [method, set_method] = useState<merge_method>("merge");
  const [busy, set_busy] = useState(false);
  const [error, set_error] = useState("");
  const open = pr.state === "open" || pr.state === "draft";

  const merge = async (force: boolean) => {
    set_busy(true);
    set_error("");
    try {
      await call_api("/api/repo_prs", "POST", { project_id, number: pr.number, method, force });
      set_confirming(false);
      on_changed();
    } catch (failure) {
      set_error((failure as Error).message);
    } finally {
      set_busy(false);
    }
  };

  return (
    <div className="pull_row">
      <div className="pull_main">
        <a className="task_title row_link" href={pr.url} target="_blank" rel="noopener noreferrer">#{pr.number} {pr.title}</a>
        <p className="text_xs c_tertiary">
          <code>{pr.branch}</code> → <code>{pr.base}</code> · {pr.author} · {day(pr.updated_at)}
          {open && pr.files > 0 && <> · {pr.files} {pr.files === 1 ? "file" : "files"} <span className="c_success">+{pr.additions}</span> <span className="c_error">-{pr.deletions}</span></>}
        </p>
        <p className="text_xs row" style={{ gap: 10 }}>
          <span className={`pull_state pull_${pr.state}`}>{pr.state === "open" ? "Open" : pr.state === "draft" ? "Draft" : pr.state === "merged" ? "Merged" : "Closed"}</span>
          {pr.mine && <span className="pull_state pull_mine">Raised by Assistant</span>}
          {open && <span className={pr.checks === "failing" ? "c_error" : "c_tertiary"}>{CHECK_LABEL[pr.checks]}</span>}
          {open && pr.mergeable === "no" && <span className="c_error">Has conflicts</span>}
          {open && pr.review && <span className="c_tertiary">{pr.review.replace(/_/g, " ")}</span>}
        </p>
        {error && <p className="text_xs c_error" role="alert">{error}</p>}
      </div>
      <div className="pull_actions">
      <div className="row" style={{ gap: 6, flexWrap: "wrap", justifyContent: "flex-end" }}>
        {pr.mine && pr.task_id && (
          <>
            <button className="btn btn_primary btn_sm" onClick={on_report}><Icon name="tasks" />Report</button>
            {open && (job?.preview?.status === "ready" && job.preview.url ? (
              <a className="btn btn_secondary btn_sm" href={job.preview.url} target="_blank" rel="noopener noreferrer"><Icon name="eye" />See build</a>
            ) : job?.preview?.status === "building" ? (
              <span className="btn btn_secondary btn_sm loading" role="status">{job.preview.message ?? "Building"}</span>
            ) : (
              <button className="btn btn_secondary btn_sm" onClick={on_build}><Icon name="eye" />See build</button>
            ))}
          </>
        )}
      </div>
      {open && (
        <div className="row" style={{ gap: 6, flexWrap: "wrap", justifyContent: "flex-end" }}>
          {confirming ? (
            <>
              <select className="el pull_method" value={method} onChange={(event) => set_method(event.target.value as merge_method)} aria-label="How to merge">
                {METHODS.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
              </select>
              <button className={`btn btn_primary btn_sm ${busy ? "loading" : ""}`} disabled={busy} onClick={() => void merge(pr.checks === "failing")}>
                {pr.checks === "failing" ? "Merge anyway" : `Confirm merge into ${pr.base}`}
              </button>
              <button className="btn btn_secondary btn_sm" disabled={busy} onClick={() => set_confirming(false)}>Cancel</button>
            </>
          ) : (
            <button className="btn btn_secondary btn_sm" onClick={() => set_confirming(true)}><Icon name="merge" />Merge</button>
          )}
        </div>
      )}
      </div>
    </div>
  );
}

// Every pull request of the repository, whoever raised it and from whichever branch, with a merge button on the open ones.
export function Pulls_page() {
  const { item } = use_project();
  if (!item) return <Page_header title="Project not found" />;
  return <Pulls_list project_id={item.id} item={item} />;
}

function Pulls_list({ project_id, item }: { project_id: string; item: NonNullable<ReturnType<typeof use_project>["item"]> }) {
  const [state, set_state] = useState<"open" | "finished">("open");
  const [prs, set_prs] = useState<repo_pr[] | null>(null);
  const [error, set_error] = useState("");
  const { jobs, preview } = use_pr_jobs(project_id);
  const [report_task, set_report_task] = useState<string | null>(null);

  const load = useCallback(
    (fresh = false) => call_api<{ prs: repo_pr[] }>(`/api/repo_prs?project_id=${project_id}&state=${state}${fresh ? "&fresh=1" : ""}`).then((answer) => { set_prs(answer.prs); set_error(""); }).catch((failure: Error) => set_error(failure.message)),
    [project_id, state],
  );

  useEffect(() => {
    set_prs(null);
    void load();
    const timer = setInterval(() => void load(), REFRESH_MS);
    return () => clearInterval(timer);
  }, [load]);

  return (
    <>
      <Project_header item={item} section="Pull requests" actions={<button className="btn btn_secondary btn_sm" onClick={() => void load(true)}><Icon name="refresh" />Refresh</button>} />
      <div className="content">
        <div className="stack" style={{ gap: 16 }}>
          <div className="pills" role="tablist">
            <button className="pill" role="tab" aria-selected={state === "open"} onClick={() => set_state("open")}>Open</button>
            <button className="pill" role="tab" aria-selected={state === "finished"} onClick={() => set_state("finished")}>Merged and closed</button>
          </div>
          {error && <div className="notice notice_error" role="alert"><Icon name="alert" /><div className="m">{error}</div></div>}
          <section className="panel">
            <div className="group_bar"><span>{state === "open" ? "Open pull requests" : "Recently merged and closed"}<b>{prs?.length ?? 0}</b></span></div>
            {prs === null && !error ? (
              <div className="panel_body" aria-busy="true"><div className="skel" /><div className="skel" style={{ width: "70%" }} /></div>
            ) : prs && prs.length === 0 ? (
              <div className="empty"><p>No pull requests</p></div>
            ) : (
              <div className="divide">{prs?.map((pr) => <Pull_row key={pr.number} pr={pr} project_id={project_id} job={pr.task_id ? jobs[pr.task_id] : undefined} on_changed={() => void load(true)} on_report={() => set_report_task(pr.task_id)} on_build={() => { if (pr.task_id) { void preview(pr.task_id); set_report_task(pr.task_id); } }} />)}</div>
            )}
          </section>
        </div>
      </div>
      {report_task && <Report_panel project_id={project_id} task_id={report_task} job={jobs[report_task]} on_preview={() => void preview(report_task)} on_close={() => set_report_task(null)} />}
    </>
  );
}
