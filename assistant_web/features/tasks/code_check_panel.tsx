"use client";

import { useCallback, useEffect, useState } from "react";
import { call_api } from "@/shared/api_client";
import { Icon } from "@/shared/icons";
import type { code_check, code_finding, code_verdict } from "./code_check";

const POLL_MS = 2000;

const VERDICT_LABEL: Record<code_verdict, string> = { done: "Done in code", mostly_done: "Mostly done", partly_done: "Partly done", not_started: "Not started", unclear: "Unclear" };
const VERDICT_BADGE: Record<code_verdict, string> = { done: "badge_success", mostly_done: "badge_success", partly_done: "badge_warning", not_started: "badge_gray", unclear: "badge_gray" };
const SHOWN: code_verdict[] = ["done", "mostly_done", "partly_done"]; // the rest only counts
const can_complete = (finding: code_finding) => finding.verdict === "done" || finding.verdict === "mostly_done";

// "Check against code": Claude reads the repository and says which open tasks are already built. A task that is done in
// the code but still open gets a "Mark completed" button, which updates Plane too. Nothing is changed without a click.
export function Code_check_panel({ project_id, on_completed }: { project_id: string; on_completed: (task_id: string) => void }) {
  const [check, set_check] = useState<code_check | null>(null);
  const [open, set_open] = useState(false);
  const [error, set_error] = useState("");
  const [busy, set_busy] = useState<Record<string, boolean>>({});

  const load = useCallback(() => call_api<code_check>(`/api/tasks/code_check?project_id=${project_id}`).then(set_check).catch(() => undefined), [project_id]);
  useEffect(() => void load(), [load]);

  const running = check?.status === "queued" || check?.status === "running";
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => void load(), POLL_MS);
    return () => clearInterval(timer);
  }, [running, load]);

  const start = async () => {
    set_error("");
    set_open(true);
    try {
      set_check(await call_api<code_check>(`/api/tasks/code_check?project_id=${project_id}`, "POST"));
    } catch (failure) {
      set_error((failure as Error).message);
    }
  };

  const act = async (finding: code_finding, action: "complete" | "dismiss") => {
    set_busy((current) => ({ ...current, [finding.task_id]: true }));
    try {
      await call_api(`/api/tasks/code_check?project_id=${project_id}&task_id=${encodeURIComponent(finding.task_id)}&action=${action}`, "PATCH");
      if (action === "complete") on_completed(finding.task_id);
      await load();
    } catch (failure) {
      set_error((failure as Error).message);
    } finally {
      set_busy((current) => ({ ...current, [finding.task_id]: false }));
    }
  };

  const findings = (check?.findings ?? []).filter((finding) => !check?.dismissed.includes(finding.task_id));
  const listed = findings.filter((finding) => SHOWN.includes(finding.verdict)).sort((a, b) => SHOWN.indexOf(a.verdict) - SHOWN.indexOf(b.verdict));
  const ready = listed.filter((finding) => can_complete(finding) && !finding.applied).length;
  const others = findings.length - listed.length;

  return (
    <>
      <button className={`btn btn_secondary btn_sm ${running ? "loading" : ""}`} disabled={running} onClick={() => (check?.finished_at && !open ? set_open(true) : void start())} title="Claude reads the code and finds open tasks that are already built">
        {!running && <Icon name="eye" />}
        {running ? "Checking code" : "Check against code"}
        {!running && ready > 0 && <span className="pill_count">{ready}</span>}
      </button>
      {open && (
        <div className="overlay" role="dialog" aria-modal="true" aria-label="Check against code" onClick={(event) => event.target === event.currentTarget && set_open(false)}>
          <section className="panel code_check">
            <div className="code_check_head">
              <div>
                <h3>Check against code</h3>
                <p className="t">
                  {running
                    ? check?.message ?? (check?.total ? `Claude is reading the code: ${check.checked} of ${check.total} tasks checked` : "Waiting for the Assistant server")
                    : check?.finished_at
                      ? `Checked ${new Date(check.finished_at).toLocaleString(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })} · ${ready} ready to mark completed`
                      : "Claude reads this project's code and says which open tasks are already built."}
                </p>
              </div>
              <div className="row">
                <button className={`btn btn_secondary btn_sm ${running ? "loading" : ""}`} disabled={running} onClick={() => void start()}>
                  {!running && <Icon name="refresh" />}
                  {check?.finished_at ? "Check again" : "Start check"}
                </button>
                <button className="icon_btn" onClick={() => set_open(false)} aria-label="Close"><Icon name="x" /></button>
              </div>
            </div>
            {(error || check?.status === "failed") && (
              <div className="notice notice_error" role="alert"><Icon name="alert" /><div className="m">{error || check?.message}</div></div>
            )}
            {running && check?.total ? <div className="code_check_bar"><span style={{ width: `${Math.round((check.checked / check.total) * 100)}%` }} /></div> : null}
            <div className="divide code_check_list">
              {listed.map((finding) => (
                <div className="code_finding" key={finding.task_id}>
                  <div className="code_finding_main">
                    <div className="row" style={{ gap: 8 }}>
                      <span className={`badge ${VERDICT_BADGE[finding.verdict]}`}>{VERDICT_LABEL[finding.verdict]}</span>
                      <span className="t">{finding.origin}</span>
                      {finding.confidence !== "high" && <span className="t">· {finding.confidence} confidence</span>}
                    </div>
                    <p className="code_finding_title">{finding.title}</p>
                    {finding.note && <p className="t">{finding.note}</p>}
                    {finding.evidence.length > 0 && <p className="code_finding_files">{finding.evidence.join(" · ")}</p>}
                  </div>
                  <div className="row code_finding_actions">
                    {finding.applied ? (
                      <span className="badge badge_modern"><Icon name="check" />Marked completed</span>
                    ) : (
                      <>
                        {can_complete(finding) && (
                          <button className={`btn btn_sm ${busy[finding.task_id] ? "loading" : ""}`} disabled={busy[finding.task_id]} onClick={() => void act(finding, "complete")} title="Marks the task completed here and in Plane">
                            {!busy[finding.task_id] && <Icon name="check" />}Mark completed
                          </button>
                        )}
                        <button className="btn btn_secondary btn_sm" disabled={busy[finding.task_id]} onClick={() => void act(finding, "dismiss")}>Hide</button>
                      </>
                    )}
                  </div>
                </div>
              ))}
              {!running && check?.finished_at && listed.length === 0 && (
                <div className="empty"><p>Nothing built yet</p><p>None of the open tasks look done or partly done in the code.</p></div>
              )}
            </div>
            {!running && others > 0 && <p className="t code_check_foot">{others} more {others === 1 ? "task is" : "tasks are"} not started or unclear in the code.</p>}
          </section>
        </div>
      )}
    </>
  );
}
