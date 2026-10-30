import { createHash } from "node:crypto";
import { ask_claude_json } from "@/shared/claude_runner";
import { as_day, as_list, as_priority, as_status, as_summary, as_text, as_title, sort_tasks, today_iso } from "@/features/tasks/task_parse";
import type { task_item } from "@/shared/types";
import { read_project_sessions } from "./session_reader";
import type { session_digest } from "./session_text";

const PROVIDER_LABEL = { claude: "Claude", codex: "Codex", opencode: "OpenCode" } as const;

const INSTRUCTIONS = `You read past AI coding-assistant sessions for one project and list the work that is STILL OPEN.
Include: follow-ups the user asked for and never got, TODOs, known bugs or failing checks left unresolved, plans that were agreed but not built, items on an agent todo list that are unfinished.
Exclude: anything that was finished, questions that were answered, and pure chit-chat.
Merge duplicates across sessions into one task. Prefer fewer, concrete tasks over many vague ones.
"status" is todo, in_progress or blocked (stuck on something). "due" is a deadline in YYYY-MM-DD if the sessions state one ("by Friday", "next week", "end of month"), resolved from today's date; otherwise null.
Reply with ONLY JSON, no prose:
{"tasks":[{"title":"imperative, under 12 words","summary":"one or two sentences with the needed context","priority":"high|medium|low","status":"todo|in_progress|blocked","due":"YYYY-MM-DD or null","sessions":["S1"],"reason":"why you think it is still open"}]}`;

// Same title, same id, so edits made by hand survive the next analysis (a position number would not).
const stable_id = (title: unknown) => createHash("sha1").update(String(title ?? "").trim().toLowerCase()).digest("hex").slice(0, 10);

const short_date = (iso: string) => iso.slice(0, 10);

function format_sessions(sessions: session_digest[]): string {
  return sessions
    .map((item, index) => `### S${index + 1} | ${PROVIDER_LABEL[item.provider]} | ${short_date(item.updated_at)}\n${item.transcript}`)
    .join("\n\n");
}

function origin_of(refs: unknown, sessions: session_digest[]): { origin: string; updated_at: string | null } {
  const picked = (Array.isArray(refs) ? refs : [])
    .map((ref) => sessions[Number(String(ref).replace(/\D/g, "")) - 1])
    .filter((item): item is session_digest => Boolean(item));
  if (!picked.length) return { origin: "Past sessions", updated_at: null };
  const labels = [...new Set(picked.map((item) => PROVIDER_LABEL[item.provider]))].join(" + ");
  return { origin: `${labels} · ${short_date(picked[0].updated_at)}`, updated_at: picked[0].updated_at };
}

export async function load_session_tasks(folder_path: string): Promise<task_item[]> {
  const sessions = await read_project_sessions(folder_path);
  if (!sessions.length) throw new Error("No Claude, Codex or OpenCode sessions were found for this folder.");

  const answer = await ask_claude_json(`${INSTRUCTIONS}\n\nTODAY: ${today_iso()}\n\nSESSIONS (newest first):\n\n${format_sessions(sessions)}`);
  const tasks = as_list(answer, "tasks").map((raw): task_item => {
    const { origin, updated_at } = origin_of(raw.sessions, sessions);
    return {
      id: `sessions:${stable_id(raw.title)}`,
      source: "sessions",
      title: as_title(raw.title) || "Untitled task",
      summary: as_summary(raw.summary),
      priority: as_priority(raw.priority),
      owner: "me",
      status: as_status(raw.status),
      stage: null,
      due_at: as_day(raw.due),
      completed_at: null,
      origin,
      reason: as_text(raw.reason, 300),
      url: null,
      updated_at,
    };
  });
  return sort_tasks(tasks);
}
