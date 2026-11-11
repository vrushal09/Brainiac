import { PR_READ_TOOLS } from "@/config/constants";
import { git } from "@/features/pr/command_runner";
import { get_project, read_task_cache } from "@/features/projects/project_store";
import { enqueue_job, type queue_job } from "@/features/queue/job_queue";
import { as_unavailable } from "@/shared/claude_pause";
import { ask_claude_json } from "@/shared/claude_runner";
import { read_json, update_json } from "@/shared/data_store";
import { http_error } from "@/shared/route_helpers";
import type { task_item } from "@/shared/types";
import { as_list, as_text } from "./task_parse";
import { apply_edits_to_cache, read_task_edits } from "./task_edits";
import { update_task, type task_update } from "./task_service";

// "Check against code": Claude reads the project's code and says, for each open task, whether it is already built.
// A task that is done in the code but still open in Plane gets a "Mark completed" button. Nothing changes by itself.

export type code_verdict = "done" | "mostly_done" | "partly_done" | "not_started" | "unclear";
export type code_confidence = "high" | "medium" | "low";

export type code_finding = {
  task_id: string;
  title: string;
  origin: string;
  verdict: code_verdict;
  confidence: code_confidence;
  evidence: string[]; // files that show it
  note: string; // what is there and what is missing
  applied: boolean; // marked completed from here
};

export type code_check = {
  status: "queued" | "running" | "done" | "failed";
  message: string | null;
  checked: number;
  total: number;
  findings: code_finding[];
  dismissed: string[]; // task ids you hid from the list; kept across checks
  started_at: string | null;
  finished_at: string | null;
};

const VERDICTS: code_verdict[] = ["done", "mostly_done", "partly_done", "not_started", "unclear"];
const CONFIDENCE: code_confidence[] = ["high", "medium", "low"];
const BATCH_SIZE = 8;
const MAX_TASKS = 60;
const BATCH_TIMEOUT_MS = 600_000;
const BATCH_ATTEMPTS = 2;
const COMMITS_SHOWN = 150;
const EVIDENCE_MAX = 6;
const NOTE_MAX = 500;

const INSTRUCTIONS = `You check which work items are already built in this repository. The current folder is the repository: read the code with Read, Glob and Grep. Do not change anything.
For each item decide one verdict:
- "done": everything the item asks for is in the code.
- "mostly_done": the main part is in the code, small pieces are missing.
- "partly_done": some of it is in the code, a lot is missing.
- "not_started": nothing of it is in the code.
- "unclear": the item is not about this code, or too vague to check.
Judge only by what you actually find in the code and the commit list. Do not guess: if you did not find it, say "not_started" or "unclear".
"evidence" lists the files (paths relative to the repository) that show the work. "note" says in one or two short sentences what is there and what is missing.
Reply with ONLY JSON, no prose, one entry per item id:
{"items":[{"id":"t1","verdict":"done|mostly_done|partly_done|not_started|unclear","confidence":"high|medium|low","evidence":["src/file.ts"],"note":"..."}]}`;

const check_file = (project_id: string) => `code_checks/${project_id}.json`;
const empty = (): code_check => ({ status: "done", message: null, checked: 0, total: 0, findings: [], dismissed: [], started_at: null, finished_at: null });

export const read_code_check = async (project_id: string): Promise<code_check> => ({ ...empty(), ...(await read_json<Partial<code_check>>(check_file(project_id), {})) });
const save = (project_id: string, change: (current: code_check) => code_check) => update_json<code_check>(check_file(project_id), empty(), (current) => change({ ...empty(), ...current }));

// The open tasks worth checking: yours first, then unassigned, at most MAX_TASKS.
export async function open_tasks(project_id: string): Promise<task_item[]> {
  const cache = apply_edits_to_cache(await read_task_cache(project_id), await read_task_edits(project_id));
  const open = Object.values(cache)
    .flatMap((result) => result?.items ?? [])
    .filter((task) => task.status !== "done");
  return [...open.filter((task) => task.owner === "me"), ...open.filter((task) => task.owner !== "me")].slice(0, MAX_TASKS);
}

export async function request_code_check(project_id: string): Promise<{ job: queue_job; check: code_check }> {
  await get_project(project_id);
  if (!(await open_tasks(project_id)).length) throw new http_error("There are no open tasks to check. Refresh the task list first.", 400);
  const { job } = await enqueue_job({ type: "code_check", project_id, key: project_id });
  const check = await save(project_id, (current) => (current.status === "running" ? current : { ...current, status: "queued", message: null, started_at: new Date().toISOString(), finished_at: null }));
  return { job, check };
}

const format_tasks = (tasks: task_item[]) =>
  tasks.map((task, index) => `[t${index + 1}] ${task.origin} | ${task.title}\n${task.summary ?? ""}`).join("\n\n");

export const build_batch_prompt = (batch: task_item[], commits: string) => `${INSTRUCTIONS}\n\nRECENT COMMITS:\n${commits || "(none)"}\n\nITEMS:\n\n${format_tasks(batch)}`;

export function as_finding(raw: Record<string, unknown> | undefined, task: task_item): code_finding {
  const verdict = VERDICTS.includes(raw?.verdict as code_verdict) ? (raw!.verdict as code_verdict) : "unclear";
  const confidence = CONFIDENCE.includes(raw?.confidence as code_confidence) ? (raw!.confidence as code_confidence) : "low";
  const evidence = Array.isArray(raw?.evidence) ? raw!.evidence.filter((file): file is string => typeof file === "string").map((file) => file.slice(0, 200)).slice(0, EVIDENCE_MAX) : [];
  return { task_id: task.id, title: task.title, origin: task.origin, verdict, confidence, evidence, note: as_text(raw?.note, NOTE_MAX) || (raw ? "" : "Claude did not answer for this task."), applied: false };
}

// Runs inside the Assistant server, a few tasks per Claude call so a long list never hits the time limit.
export async function run_code_check(project_id: string): Promise<void> {
  const item = await get_project(project_id);
  const tasks = await open_tasks(project_id);
  const started_at = new Date().toISOString();
  await save(project_id, (current) => ({ ...current, status: "running", message: null, checked: 0, total: tasks.length, started_at, finished_at: null }));
  const commits = await git(item.folder_path, "log", `-${COMMITS_SHOWN}`, "--format=%h %ad %s", "--date=short").catch(() => "");
  const findings: code_finding[] = [];
  try {
    for (let at = 0; at < tasks.length; at += BATCH_SIZE) {
      const batch = tasks.slice(at, at + BATCH_SIZE);
      const prompt = build_batch_prompt(batch, commits);
      let raws: Record<string, unknown>[] | null = null;
      let failure = "";
      // One bad answer must not sink the whole check: try the batch twice, then mark only its tasks as unclear.
      for (let attempt = 0; attempt < BATCH_ATTEMPTS && !raws; attempt++) {
        try {
          raws = as_list(await ask_claude_json(prompt, { cwd: item.folder_path, tools: PR_READ_TOOLS, timeout_ms: BATCH_TIMEOUT_MS }), "items");
          if (!raws.length) throw new Error("Claude's answer had no items");
        } catch (error) {
          if (as_unavailable(error)) throw error;
          raws = null;
          failure = (error as Error).message;
        }
      }
      const by_index = new Map((raws ?? []).map((raw) => [Number(String(raw.id).replace(/\D/g, "")) - 1, raw]));
      findings.push(...batch.map((task, index) => (raws ? as_finding(by_index.get(index), task) : { ...as_finding(undefined, task), note: `Claude could not check this one: ${failure}`.slice(0, NOTE_MAX) })));
      await save(project_id, (current) => ({ ...current, checked: findings.length }));
    }
  } catch (error) {
    // Claude at its limit: the server keeps the job and runs the whole check again later, so keep it "queued".
    if (as_unavailable(error)) {
      await save(project_id, (current) => ({ ...current, status: "queued", message: "Waiting for Claude: the check starts again by itself when the limit resets or you switch account." }));
      throw error;
    }
    await save(project_id, (current) => ({ ...current, status: "failed", message: (error as Error).message.slice(0, 500), finished_at: new Date().toISOString() }));
    return;
  }
  await save(project_id, (current) => {
    const still_open = new Set(tasks.map((task) => task.id));
    return { ...current, status: "done", message: null, findings, dismissed: current.dismissed.filter((id) => still_open.has(id)), finished_at: new Date().toISOString() };
  });
}

// Marks the task completed (Plane tasks are updated in Plane too) and remembers it was done from here. Undo works as usual.
export async function complete_from_check(project_id: string, task_id: string): Promise<task_update> {
  const check = await read_code_check(project_id);
  const finding = check.findings.find((candidate) => candidate.task_id === task_id);
  if (!finding) throw new http_error("this task is not in the last code check", 404);
  const result = await update_task(project_id, task_id, { status: "done" }, { note: `Marked completed after the code check: ${finding.note}`.slice(0, 300) });
  await save(project_id, (current) => ({ ...current, findings: current.findings.map((candidate) => (candidate.task_id === task_id ? { ...candidate, applied: true } : candidate)) }));
  return result;
}

export async function dismiss_finding(project_id: string, task_id: string): Promise<code_check> {
  return save(project_id, (current) => ({ ...current, dismissed: [...new Set([...current.dismissed, task_id])] }));
}
