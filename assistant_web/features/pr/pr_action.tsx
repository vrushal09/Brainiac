import { useState } from "react";
import { Error_tip } from "@/shared/error_tip";
import { Icon } from "@/shared/icons";
import type { pr_job } from "@/shared/types";
import { PR_STEPS } from "./pr_steps";

type pr_action_props = {
  job: pr_job | undefined;
  on_create: () => void;
  on_chat: () => void;
  on_report?: () => void;
  on_merge: () => void;
  on_preview?: () => void;
  on_stop_preview?: () => void;
  merging?: boolean;
  merge_error?: string;
};

const WAIT_LABEL = { input: "Needs your input", blocked: "Blocked", tests: "Tests failing" } as const;
const wait_label = (job: pr_job) => WAIT_LABEL[job.waiting_for ?? "input"];

// Icon-only version for a task row; every state carries a title so the icon says what it does on hover.
export function Pr_icon({ job, on_create, on_chat }: pr_action_props) {
  if (job?.status === "queued") {
    const label = job.message ?? "Waiting in the queue";
    return <span className="icon_btn" title={label} aria-label={label} role="status"><Icon name="clock" /></span>;
  }
  if (job?.status === "needs_input") {
    const label = `${wait_label(job)}: open the chat`;
    return (
      <button type="button" className="icon_btn pr_wait" onClick={on_chat} title={label} aria-label={label}>
        <Icon name="chat" />
      </button>
    );
  }
  if (job?.status === "running") {
    const step = PR_STEPS.find((item) => item.key === job.step)?.label ?? "Working";
    return <span className="icon_btn" title={`Creating pull request: ${step}`} aria-label={`Creating pull request: ${step}`} role="status"><span className="mini_spin" /></span>;
  }
  if (job?.status === "done" && job.pr_url) {
    const label = job.merged_at ? "Merged. Open on GitHub" : "Review pull request on GitHub";
    return (
      <a className={`icon_btn pr_done ${job.merged_at ? "pr_merged" : ""}`} href={job.pr_url} target="_blank" rel="noopener noreferrer" title={label} aria-label={label}>
        <Icon name={job.merged_at ? "merge" : "pull_request"} />
      </a>
    );
  }
  if (job?.status === "failed") {
    const step = PR_STEPS.find((item) => item.key === job.step)?.label;
    const reason = job.message || "No error was recorded.";
    return (
      <Error_tip title={step ? `Blocked at ${step}` : "Pull request failed"} text={reason}>
        <button type="button" className="icon_btn pr_failed" onClick={on_create} aria-label={`Pull request failed: ${reason}. Click to try again`}>
          <Icon name="alert" />
        </button>
      </Error_tip>
    );
  }
  return (
    <button type="button" className="icon_btn" onClick={on_create} title="Create pull request" aria-label="Create pull request">
      <Icon name="pull_request" />
    </button>
  );
}

function Step_list({ job }: { job: pr_job }) {
  const blocked = job.status === "failed";
  const asking = job.status === "needs_input";
  const waiting = job.status === "queued";
  const found = PR_STEPS.findIndex((step) => step.key === job.step);
  const current = Math.max(found, 0);
  const step_label = PR_STEPS[current].label;
  const label = blocked ? `Blocked at ${step_label}` : asking ? wait_label(job) : waiting ? "Waiting" : step_label;
  // The full reason lives in the tooltip, so hovering the pill tells you exactly where and why it stopped.
  const tip = blocked || asking ? job.message || "No error was recorded." : waiting ? job.message ?? "Waiting in the queue" : null;
  const body = (
    <div className={`pr_steps ${blocked ? "blocked" : ""}`} role="status" aria-live="polite" aria-label={tip ? `${label}: ${tip}` : `${label}, step ${current + 1} of ${PR_STEPS.length}`} tabIndex={tip ? 0 : undefined}>
      <div className="pr_pill">
        {blocked ? <Icon name="alert" /> : asking ? <Icon name="chat" /> : waiting ? <Icon name="clock" /> : <span className="mini_spin" />}
        {/* keyed by step so the label re-mounts and plays the swap animation on every change */}
        <span key={label} className="pr_label">{label}{!blocked && !asking && <span className="pr_dots" aria-hidden="true" />}</span>
        <span className="pr_count">{current + 1}/{PR_STEPS.length}</span>
      </div>
      <div className="pr_track" aria-hidden="true">
        {PR_STEPS.map((step, index) => (
          <span key={step.key} className={`pr_seg ${index < current ? "done" : index === current ? (blocked ? "blocked" : "active") : ""}`} />
        ))}
      </div>
    </div>
  );
  return tip ? <Error_tip title={label} text={tip}>{body}</Error_tip> : body;
}

function Test_summary({ job }: { job: pr_job }) {
  if (!job.tests) return null;
  const results = job.tests.results;
  const failed = results.filter((result) => result.status === "failed").length;
  const ran = results.filter((result) => result.status !== "skipped").length;
  const text = !ran ? "No tests found" : failed ? `${failed} of ${ran} test suites failed` : `${ran} test ${ran === 1 ? "suite" : "suites"} passed`;
  return (
    <span className={`text_xs ${failed ? "c_error" : "c_tertiary"}`} title={results.map((result) => `${result.name}: ${result.summary}`).join("\n")}>
      <Icon name={failed ? "alert" : "ok"} /> {text}
    </span>
  );
}

// Merging changes the main branch, so the button asks once more before it does anything.
function Merge_button({ on_merge, merging }: { on_merge: () => void; merging?: boolean }) {
  const [confirm, set_confirm] = useState(false);
  if (merging) return <button className="btn btn_primary btn_sm loading" disabled>Merging</button>;
  if (!confirm) {
    return (
      <button className="btn btn_secondary btn_sm" onClick={() => set_confirm(true)}>
        <Icon name="merge" />
        Merge PR
      </button>
    );
  }
  return (
    <span className="row" style={{ gap: 6 }}>
      <button className="btn btn_primary btn_sm" onClick={() => { set_confirm(false); on_merge(); }}>Confirm merge into main</button>
      <button className="btn btn_secondary btn_sm" onClick={() => set_confirm(false)}>Cancel</button>
    </span>
  );
}

// Preview builds the latest push in its own worktree and serves it on a local address until you stop it or merge.
function Preview_controls({ job, on_preview, on_stop_preview }: { job: pr_job; on_preview?: () => void; on_stop_preview?: () => void }) {
  const preview = job.preview;
  if (preview?.status === "building") {
    return <span className="text_xs c_tertiary" role="status"><span className="mini_spin" /> {preview.message ?? "Building preview"}</span>;
  }
  if (preview?.status === "ready" && preview.url) {
    return (
      <>
        <a className="btn btn_secondary btn_sm" href={preview.url} target="_blank" rel="noopener noreferrer">
          <Icon name="eye" />
          Open preview
          <Icon name="arrow_up_right" />
        </a>
        {preview.outdated && <button className="btn btn_secondary btn_sm" onClick={on_preview} title="A newer push is on the pull request"><Icon name="refresh" />Rebuild preview</button>}
        <button className="btn btn_secondary btn_sm" onClick={on_stop_preview} title="Stop the preview and delete its worktree"><Icon name="x" />Stop preview</button>
      </>
    );
  }
  return (
    <>
      {preview?.status === "failed" && <Error_tip title="Preview failed" text={preview.message || "No error was recorded."}><span className="text_xs c_error" tabIndex={0}><Icon name="alert" /> Preview failed</span></Error_tip>}
      <button className="btn btn_secondary btn_sm" onClick={on_preview}>
        <Icon name="eye" />
        {preview?.status === "failed" ? "Try preview again" : "Preview"}
      </button>
    </>
  );
}

export function Pr_action({ job, on_create, on_chat, on_report, on_merge, on_preview, on_stop_preview, merging, merge_error }: pr_action_props) {
  if (job?.status === "running" || job?.status === "queued" || job?.status === "needs_input") {
    return (
      <div className="pr_action">
        <Step_list job={job} />
        {job.tests && <Test_summary job={job} />}
        <button className="btn btn_secondary btn_sm" onClick={on_chat}>
          <Icon name="chat" />
          {job.status === "needs_input" ? "Answer in chat" : "Open chat"}
        </button>
      </div>
    );
  }
  if (job?.status === "done" && job.pr_url) {
    return (
      <div className="pr_action">
        <Test_summary job={job} />
        {job.merged_at ? <span className="text_xs c_tertiary"><Icon name="merge" /> Merged into main</span> : <span className="text_xs c_tertiary">Draft pull request opened on GitHub</span>}
        {merge_error && <span className="text_xs c_error" role="alert">{merge_error}</span>}
        <button className="btn btn_secondary btn_sm" onClick={on_chat}><Icon name="chat" />Chat</button>
        {on_report && <button className="btn btn_primary btn_sm" onClick={on_report}><Icon name="tasks" />Report</button>}
        <a className="btn btn_secondary btn_sm" href={job.pr_url} target="_blank" rel="noopener noreferrer">
          Review PR
          <Icon name="arrow_up_right" />
        </a>
        {!job.merged_at && <Preview_controls job={job} on_preview={on_preview} on_stop_preview={on_stop_preview} />}
        {!job.merged_at && <Merge_button on_merge={on_merge} merging={merging} />}
      </div>
    );
  }
  return (
    <div className="pr_action">
      {job?.status === "failed" && <Step_list job={job} />}
      {job?.status === "failed" && <button className="btn btn_secondary btn_sm" onClick={on_chat}><Icon name="chat" />Chat</button>}
      <button className="btn btn_secondary btn_sm" onClick={on_create}>
        <Icon name="pull_request" />
        {job?.status === "failed" ? "Try again" : "Create PR"}
      </button>
    </div>
  );
}
