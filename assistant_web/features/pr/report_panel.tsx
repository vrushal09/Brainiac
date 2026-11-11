"use client";

import { useEffect, useState } from "react";
import { call_api } from "@/shared/api_client";
import { Icon } from "@/shared/icons";
import { Markdown_text } from "@/shared/markdown_text";
import type { pr_job } from "@/shared/types";
import type { pr_report_view } from "./pr_report";
import { headline, stamp, subject, to_markdown } from "./report_export";

type report_panel_props = { project_id: string; task_id: string; job: pr_job | undefined; on_preview: () => void; on_close: () => void };

const MAIL_BODY_MAX = 1800; // mail links have a length limit; the full report is the download

function Tile({ label, value, tone }: { label: string; value: string | number; tone?: "bad" }) {
  return (
    <div className="report_tile">
      <p className={`report_tile_v ${tone === "bad" ? "c_error" : ""}`}>{value}</p>
      <p className="report_tile_l">{label}</p>
    </div>
  );
}

function Section({ title, children, open = false }: { title: string; children: React.ReactNode; open?: boolean }) {
  return (
    <details className="report_section" open={open}>
      <summary>{title}</summary>
      <div className="report_body">{children}</div>
    </details>
  );
}

// A short report of a finished pull request: the result and the test numbers first, the details folded away.
export function Report_panel({ project_id, task_id, job, on_preview, on_close }: report_panel_props) {
  const [report, set_report] = useState<pr_report_view | null>(null);
  const [error, set_error] = useState("");
  const [sending, set_sending] = useState(false);
  const [notice, set_notice] = useState("");

  // Reloads when the job changes, so the page follows a rework or a preview that finishes building.
  const version = `${job?.status}|${job?.finished_at}|${job?.preview?.status}|${job?.preview?.public_url}|${job?.report?.updated_at}`;
  useEffect(() => {
    call_api<pr_report_view>(`/api/pr/report?project_id=${encodeURIComponent(project_id)}&task_id=${encodeURIComponent(task_id)}`)
      .then((value) => { set_report(value); set_error(""); })
      .catch((failure: Error) => set_error(failure.message));
  }, [project_id, task_id, version]);

  useEffect(() => {
    const on_key = (event: KeyboardEvent) => event.key === "Escape" && on_close();
    window.addEventListener("keydown", on_key);
    return () => window.removeEventListener("keydown", on_key);
  }, [on_close]);

  const preview = job?.preview ?? report?.preview;
  const building = preview?.status === "building";
  const ready = preview?.status === "ready" && preview.url;
  const file = (format: "md" | "html") => `/api/pr/report/export?project_id=${encodeURIComponent(project_id)}&task_id=${encodeURIComponent(task_id)}&format=${format}`;

  const mail = () => {
    if (!report) return "#";
    const text = to_markdown(report);
    const body = text.length > MAIL_BODY_MAX ? `${text.slice(0, MAIL_BODY_MAX)}\n\n…(shortened. Download the full report from the Assistant.)` : text;
    return `mailto:?subject=${encodeURIComponent(subject(report))}&body=${encodeURIComponent(body)}`;
  };

  const to_slack = async () => {
    set_sending(true);
    set_notice("");
    try {
      await call_api("/api/pr/report/slack", "POST", { project_id, task_id });
      set_notice("Posted to Slack.");
    } catch (failure) {
      set_notice((failure as Error).message);
    } finally {
      set_sending(false);
    }
  };

  const stats = report?.stats;
  return (
    <div className="overlay" role="dialog" aria-modal="true" aria-labelledby="report_title" onClick={(event) => event.target === event.currentTarget && on_close()}>
      <div className="dialog report_dialog">
        <div className="row" style={{ justifyContent: "space-between", flexWrap: "nowrap" }}>
          <h3 id="report_title">Report</h3>
          <button type="button" className="icon_btn" onClick={on_close} aria-label="Close report"><Icon name="x" /></button>
        </div>
        {error && <div className="notice notice_error" role="alert"><Icon name="alert" /><div className="m">{error}</div></div>}
        {!report && !error && <div aria-busy="true"><div className="skel" /><div className="skel" style={{ width: "70%" }} /></div>}
        {report && (
          <div className="stack" style={{ gap: 14 }}>
            <div>
              <p className="task_title">{report.task.title}</p>
              <p className="text_sm c_secondary">{headline(report)}</p>
            </div>

            <div className="report_tiles">
              <Tile label="Tests created" value={stats ? stats.created : "–"} />
              <Tile label="Passed" value={stats?.counted ? stats.passed : stats ? `${stats.suites_passed} suites` : "–"} />
              <Tile label="Failed" value={stats?.counted ? stats.failed : stats ? `${stats.suites_failed} suites` : "–"} tone={stats && (stats.counted ? stats.failed : stats.suites_failed) > 0 ? "bad" : undefined} />
              <Tile label="Files changed" value={report.files.length || "–"} />
            </div>

            <div className="report_actions">
              {ready ? (
                <a className="btn btn_primary" href={preview?.url ?? undefined} target="_blank" rel="noopener noreferrer"><Icon name="eye" />See build<Icon name="arrow_up_right" /></a>
              ) : building ? (
                <span className="btn btn_secondary loading" role="status">{preview?.message ?? "Building"}</span>
              ) : (
                <button type="button" className="btn btn_primary" onClick={on_preview}><Icon name="eye" />See build</button>
              )}
              {ready && preview?.outdated && <button type="button" className="btn btn_secondary" onClick={on_preview}><Icon name="refresh" />Rebuild with the latest push</button>}
              {report.pr.url && <a className="btn btn_secondary" href={report.pr.url} target="_blank" rel="noopener noreferrer">Open pull request<Icon name="arrow_up_right" /></a>}
            </div>
            {preview?.status === "failed" && <p className="text_xs c_error" role="alert">The build failed: {preview.message || "no reason recorded"}</p>}

            <div className="report_actions">
              <a className="btn btn_secondary btn_sm" href={file("md")} download>Download .md</a>
              <a className="btn btn_secondary btn_sm" href={file("html")} download>Download .html</a>
              <a className="btn btn_secondary btn_sm" href={mail()}>Email</a>
              <button type="button" className={`btn btn_secondary btn_sm ${sending ? "loading" : ""}`} disabled={sending} onClick={() => void to_slack()}>Send to Slack</button>
            </div>
            {notice && <p className="text_xs c_tertiary" role="status">{notice}</p>}

            <div className="report_sections">
              <Section title="What is remaining" open={Boolean(report.remaining)}>
                {report.remaining === null ? <p className="text_sm c_tertiary">Not recorded for this pull request.</p> : report.remaining ? <p className="text_sm c_error">{report.remaining}</p> : <p className="text_sm">Nothing. Claude reported nothing left to do.</p>}
              </Section>
              <Section title="How it was solved">{report.solution ? <Markdown_text text={report.solution} class_name="text_sm" /> : <p className="text_sm c_tertiary">No explanation was recorded.</p>}</Section>
              <Section title="The issue">{report.task.summary ? <Markdown_text text={report.task.summary} class_name="text_sm" /> : <p className="text_sm c_tertiary">No description on the task.</p>}</Section>
              <Section title="Assigned to and timeline">
                <p className="text_sm"><b>{report.assigned.to}</b>{report.assigned.at ? ` · ${stamp(report.assigned.at)}` : ""}</p>
                {report.assigned.why && <p className="text_xs c_tertiary">{report.assigned.why}</p>}
                <p className="text_sm">Work started · {stamp(report.timeline.started_at)}</p>
                <p className="text_sm">Pull request raised · {stamp(report.timeline.raised_at)}{report.rounds > 1 ? ` (reworked ${report.rounds - 1} ${report.rounds === 2 ? "time" : "times"})` : ""}</p>
                {report.timeline.merged_at && <p className="text_sm">Merged · {stamp(report.timeline.merged_at)}</p>}
              </Section>
              {(report.tests.length > 0 || (stats?.created_files.length ?? 0) > 0) && (
                <Section title="Tests by suite">
                  {report.tests.map((result) => <p key={result.name} className={`text_sm ${result.status === "failed" ? "c_error" : ""}`}>{result.status === "failed" ? "✗" : result.status === "passed" ? "✓" : "–"} {result.name}: {result.summary}</p>)}
                  {stats && stats.created_files.length > 0 && <p className="text_xs c_tertiary">New test files (detected): {stats.created_files.join(", ")}</p>}
                </Section>
              )}
              {report.files.length > 0 && <Section title={`Files changed (${report.files.length})`}><div className="report_files">{report.files.map((name) => <code key={name}>{name}</code>)}</div></Section>}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
