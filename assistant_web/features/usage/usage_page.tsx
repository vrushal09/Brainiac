"use client";

import { Page_header } from "@/features/shell/page_header";
import { Project_header } from "@/features/projects/project_header";
import { use_project } from "@/features/projects/use_project";
import { View_switch } from "@/features/projects/view_switch";
import { use_pr_jobs } from "@/features/pr/use_pr_jobs";
import { use_tasks } from "@/features/tasks/use_tasks";
import { Icon } from "@/shared/icons";
import { SOURCES, source_label } from "@/shared/sources";
import type { pr_job, task_item, task_priority, task_source } from "@/shared/types";

const PRIORITY_LABEL: Record<task_priority, string> = { high: "High", medium: "Medium", low: "Low" };
const PRIORITIES: task_priority[] = ["high", "medium", "low"];
const JOB_LABEL: Record<pr_job["status"], string> = { queued: "Queued", running: "Running", needs_input: "Waiting for you", done: "Opened", failed: "Failed" };
const JOB_BADGE: Record<pr_job["status"], string> = { queued: "badge_gray", running: "badge_gray", needs_input: "badge_warning", done: "badge_success", failed: "badge_warning" };

type bar_group = { key: string; label: string; value: number; tone: string };

function Bars({ rows, total }: { rows: bar_group[]; total: number }) {
  return (
    <div className="stack" style={{ gap: 14 }}>
      {rows.map((row) => (
        <div key={row.key} className={`bar_row ${row.tone}`}>
          <span className="c_secondary">{row.label}</span>
          <div className="bar_track"><div className="bar_fill" style={{ width: total ? `${(row.value / total) * 100}%` : 0 }} /></div>
          <span className="bar_val">{row.value}</span>
        </div>
      ))}
    </div>
  );
}

function Metric({ title, value, note }: { title: string; value: string | number; note?: string }) {
  return (
    <div className="metric">
      <p className="t">{title}</p>
      <p className="v">{value}</p>
      {note && <p className="n">{note}</p>}
    </div>
  );
}

const latest_fetch = (times: string[]) => (times.length ? new Date(times.sort().at(-1) as string).toLocaleString() : "Never");

// Screen 5 of the diary, second tab: what this project has taken in and what Assistant has done with it.
export function Usage_page() {
  const { item } = use_project();
  if (!item) return <Page_header title="Project not found" />;
  return <Usage_content item={item} />;
}

function Usage_content({ item }: { item: NonNullable<ReturnType<typeof use_project>["item"]> }) {
  // ready=false: opening Usage must never start a Claude analysis, it only reads what is saved.
  const { cache, loaded } = use_tasks(item, false);
  const { jobs } = use_pr_jobs(item.id);

  const tasks: task_item[] = SOURCES.flatMap((source) => cache[source]?.items ?? []);
  const titles = new Map(tasks.map((task) => [task.id, task.title]));
  const job_list = Object.values(jobs).sort((a, b) => b.started_at.localeCompare(a.started_at));
  const opened = job_list.filter((job) => job.status === "done").length;
  const failed = job_list.filter((job) => job.status === "failed").length;
  const fetched = SOURCES.flatMap((source) => (cache[source] ? [cache[source].fetched_at] : []));

  const by_source: bar_group[] = SOURCES.map((source) => ({ key: source, label: source_label(source), value: tasks.filter((task) => task.source === source).length, tone: `tone_${source}` }));
  const by_priority: bar_group[] = PRIORITIES.map((level) => ({ key: level, label: PRIORITY_LABEL[level], value: tasks.filter((task) => task.priority === level).length, tone: `tone_${level}` }));

  return (
    <>
      <Project_header item={item} section="Usage" />
      <View_switch project_id={item.id} />
      <div className="content">
        <div className="metric_strip">
          <Metric title="Tasks tracked" value={tasks.length} note={`${tasks.filter((task) => task.owner === "me").length} are yours`} />
          <Metric title="Pull requests opened" value={opened} />
          <Metric title="PRs failed" value={failed} note={failed ? "Open Tasks to try again" : undefined} />
          <Metric title="Last analyzed" value={loaded ? latest_fetch(fetched) : "…"} />
        </div>

        <section className="panel">
          <div className="split">
            <div>
              <div className="panel_head"><h2 className="panel_title">Tasks by source</h2></div>
              <div className="panel_body">{tasks.length ? <Bars rows={by_source} total={tasks.length} /> : <p className="text_sm c_tertiary">No tasks yet.</p>}</div>
            </div>
            <div>
              <div className="panel_head"><h2 className="panel_title">Tasks by priority</h2></div>
              <div className="panel_body">{tasks.length ? <Bars rows={by_priority} total={tasks.length} /> : <p className="text_sm c_tertiary">No tasks yet.</p>}</div>
            </div>
          </div>
        </section>

        <section className="panel">
          <div className="panel_head">
            <div>
              <h2 className="panel_title">Pull requests</h2>
              <p className="panel_desc">Started from Create PR on a task.</p>
            </div>
          </div>
          {job_list.length === 0 ? (
            <div className="empty"><p>No pull requests yet</p><p>Use Create PR on a task and it will be listed here.</p></div>
          ) : (
            <div className="divide">
              {job_list.map((job) => (
                <div key={job.task_id} className="job_row">
                  <div className="t">
                    <p className="task_title">{titles.get(job.task_id) ?? job.task_id}</p>
                    <p className="text_xs c_quaternary">{job.branch ?? "No branch yet"} · {new Date(job.started_at).toLocaleString()}</p>
                  </div>
                  <div className="row" style={{ flexWrap: "nowrap" }}>
                    <span className={`badge ${JOB_BADGE[job.status]}`}>{JOB_LABEL[job.status]}</span>
                    {job.pr_url && (
                      <a className="btn btn_secondary btn_sm" href={job.pr_url} target="_blank" rel="noopener noreferrer">
                        Review<Icon name="arrow_up_right" />
                      </a>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </>
  );
}
