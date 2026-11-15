// The five plain states a task can be in, the same words on the dashboard and on the phone. Pure functions, no Node or
// browser APIs, so pages, routes and tests share them.

export type task_state = "todo" | "working" | "needs" | "ready" | "stuck" | "done";

export const STATE_LABEL: Record<task_state, string> = {
  todo: "Not started",
  working: "Assistant is working",
  needs: "Claude has a question",
  ready: "Ready to approve",
  stuck: "Needs your help",
  done: "Done",
};

export const needs_you_state = (state: task_state): boolean => state === "needs" || state === "ready" || state === "stuck";

// What the dashboard and the phone both know about a task's pull request job.
export type job_like = { status: string; waiting_for?: string | null; pr_url?: string | null; merged?: boolean; step?: string | null; message?: string | null } | null | undefined;

export function state_of(status: string, job: job_like): task_state {
  if (status === "done") return "done";
  if (job) {
    if (job.status === "needs_input") return job.waiting_for === "blocked" || job.waiting_for === "tests" ? "stuck" : "needs";
    if (job.status === "failed") return "stuck";
    if (job.status === "queued" || job.status === "running") return "working";
    if (job.status === "done" && job.pr_url && !job.merged) return "ready";
  }
  if (status === "blocked") return "stuck";
  if (status === "in_progress") return "working";
  return "todo";
}

const PROGRESS: Record<string, number> = { preparing: 0.08, analyzing: 0.2, coding: 0.45, testing: 0.7, committing: 0.85, pushing: 0.92, opening_pr: 0.96 };

// How far Claude is, from the step it is on. Only meaningful while it is working.
export const progress_of = (job: job_like): number => (job ? (job.step ? PROGRESS[job.step] ?? 0.05 : 0.05) : 0);

const PHASE: Record<string, string> = { preparing: "Getting ready", analyzing: "Reading the project", coding: "Writing the code", testing: "Checking it works", committing: "Almost done", pushing: "Almost done", opening_pr: "Almost done" };

export function phase_of(state: task_state, job: job_like): string {
  if (state === "working") return (job?.step && PHASE[job.step]) || "Working on it";
  if (state === "needs") return "Waiting for your answer";
  if (state === "ready") return "Waiting for your OK";
  if (state === "stuck") return job?.waiting_for === "tests" ? "A check failed" : job?.message || "Waiting for you";
  if (state === "done") return "Finished";
  return "Waiting to start";
}
