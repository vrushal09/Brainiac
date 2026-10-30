import { existsSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { build_digest, normalize_path, type chat_line, type session_digest } from "./session_text";

type sqlite_module = typeof import("node:sqlite");
type db_row = Record<string, any>;

const OPENCODE_DB = path.join(homedir(), ".local", "share", "opencode", "opencode.db");

// getBuiltinModule keeps the bundler from trying to resolve the newer node:sqlite builtin.
const load_sqlite = () => process.getBuiltinModule("node:sqlite") as sqlite_module;

const parse = (raw: string): db_row => {
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
};

// OpenCode keeps its own todo list per session; unfinished entries are the best task signal there is.
function open_todo_notes(db: InstanceType<sqlite_module["DatabaseSync"]>, session_id: string): string {
  const rows = db
    .prepare("select content, status from todo where session_id = ? and status != 'completed' order by position")
    .all(session_id) as db_row[];
  if (!rows.length) return "";
  return `\nAGENT TODO LIST (unfinished): ${rows.map((row) => `[${row.status}] ${row.content}`).join("; ")}`;
}

function chat_lines(db: InstanceType<sqlite_module["DatabaseSync"]>, session_id: string): chat_line[] {
  const roles = new Map<string, string>();
  const messages = db.prepare("select id, data from message where session_id = ? order by time_created").all(session_id) as db_row[];
  messages.forEach((row) => roles.set(row.id, parse(row.data).role));

  const parts = db.prepare("select message_id, data from part where session_id = ? order by time_created").all(session_id) as db_row[];
  const lines: chat_line[] = [];
  for (const row of parts) {
    const part = parse(row.data);
    const role = roles.get(row.message_id);
    if (part.type === "text" && typeof part.text === "string" && (role === "user" || role === "assistant")) {
      lines.push({ role, text: part.text });
    }
  }
  return lines;
}

export function read_opencode_sessions(folder_path: string): session_digest[] {
  if (!existsSync(OPENCODE_DB)) return [];
  const wanted = normalize_path(folder_path);
  const db = new (load_sqlite().DatabaseSync)(OPENCODE_DB, { readOnly: true });
  try {
    const sessions = db.prepare("select id, directory, time_updated from session where parent_id is null").all() as db_row[];
    return sessions
      .filter((row) => normalize_path(row.directory) === wanted)
      .map((row) => build_digest("opencode", row.id, new Date(row.time_updated), chat_lines(db, row.id), open_todo_notes(db, row.id)))
      .filter((item): item is session_digest => item !== null);
  } finally {
    db.close();
  }
}
