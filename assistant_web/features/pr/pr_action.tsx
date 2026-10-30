import { Icon } from "@/shared/icons";
import type { pr_job } from "@/shared/types";
import { PR_STEPS } from "./pr_steps";

type pr_action_props = { job: pr_job | undefined; on_create: () => void };

// Icon-only version for a task row; every state carries a title so the icon says what it does on hover.
export function Pr_icon({ job, on_create }: pr_action_props) {
  if (job?.status === "queued") {
    const label = job.message ?? "Waiting in the queue";
    return <span className="icon_btn" title={label} aria-label={label} role="status"><Icon name="clock" /></span>;
  }
  if (job?.status === "running") {
    const step = PR_STEPS.find((item) => item.key === job.step)?.label ?? "Working";
    return <span className="icon_btn" title={`Creating pull request: ${step}`} aria-label={`Creating pull request: ${step}`} role="status"><span className="mini_spin" /></span>;
  }
  if (job?.status === "done" && job.pr_url) {
    return (
      <a className="icon_btn pr_done" href={job.pr_url} target="_blank" rel="noopener noreferrer" title="Review pull request on GitHub" aria-label="Review pull request on GitHub">
        <Icon name="pull_request" />
      </a>
    );
  }
  const failed = job?.status === "failed";
  const label = failed ? `Pull request failed${job.message ? `: ${job.message}` : ""}. Click to try again` : "Create pull request";
  return (
    <button type="button" className={`icon_btn ${failed ? "pr_failed" : ""}`} onClick={on_create} title={label} aria-label={label}>
      <Icon name={failed ? "alert" : "pull_request"} />
    </button>
  );
}

function Step_list({ job }: { job: pr_job }) {
  const current = PR_STEPS.findIndex((step) => step.key === job.step);
  return (
    <div className="pr_steps" aria-live="polite">
      {PR_STEPS.map((step, index) => {
        const state = index < current ? "done" : index === current ? "active" : "";
        return (
          <span key={step.key} className={`pr_step ${state}`}>
            {state === "done" ? <Icon name="check" /> : state === "active" ? <span className="mini_spin" /> : null}
            {step.label}
          </span>
        );
      })}
    </div>
  );
}

export function Pr_action({ job, on_create }: pr_action_props) {
  if (job?.status === "running") {
    return (
      <div className="pr_action">
        <Step_list job={job} />
      </div>
    );
  }
  if (job?.status === "done" && job.pr_url) {
    return (
      <div className="pr_action">
        <a className="btn btn_primary btn_sm" href={job.pr_url} target="_blank" rel="noopener noreferrer">
          Review PR
          <Icon name="arrow_up_right" />
        </a>
        <span className="text_xs c_tertiary">Draft pull request opened on GitHub</span>
      </div>
    );
  }
  return (
    <div className="pr_action">
      <button className="btn btn_secondary btn_sm" onClick={on_create}>
        <Icon name="pull_request" />
        {job?.status === "failed" ? "Try again" : "Create PR"}
      </button>
      {job?.status === "failed" && (
        <span className="text_xs c_tertiary" style={{ color: "var(--text_error)", overflowWrap: "anywhere" }}>{job.message}</span>
      )}
    </div>
  );
}
