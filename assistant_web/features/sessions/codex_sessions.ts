import { readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { read_jsonl } from "./jsonl_reader";
import { build_digest, normalize_path, type chat_line, type session_digest } from "./session_text";

const CODEX_SESSIONS_DIR = path.join(homedir(), ".codex", "sessions");

async function find_rollout_files(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const nested = await Promise.all(
    entries.map(async (entry) => {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) return find_rollout_files(full);
      return entry.name.startsWith("rollout-") && entry.name.endsWith(".jsonl") ? [full] : [];
    }),
  );
  return nested.flat();
}

function text_of(content: unknown): string {
  if (!Array.isArray(content)) return "";
  return content.map((block) => (typeof block?.text === "string" ? block.text : "")).join("\n");
}

async function read_one(file_path: string, wanted_cwd: string): Promise<session_digest | null> {
  const lines: chat_line[] = [];
  let session_id = path.basename(file_path, ".jsonl");
  let in_project = false;

  await read_jsonl(file_path, (entry) => {
    if (entry.type === "session_meta") {
      in_project = normalize_path(String(entry.payload?.cwd ?? "")) === wanted_cwd;
      session_id = entry.payload?.id ?? session_id;
      return in_project; // other folders: stop reading right here
    }
    const payload = entry.payload;
    const is_chat = entry.type === "response_item" && payload?.type === "message";
    if (is_chat && (payload.role === "user" || payload.role === "assistant")) {
      lines.push({ role: payload.role, text: text_of(payload.content) });
    }
  });

  if (!in_project) return null;
  return build_digest("codex", session_id, (await stat(file_path)).mtime, lines);
}

export async function read_codex_sessions(folder_path: string): Promise<session_digest[]> {
  const wanted_cwd = normalize_path(folder_path);
  const files = await find_rollout_files(CODEX_SESSIONS_DIR);
  const digests = await Promise.all(files.map((file) => read_one(file, wanted_cwd).catch(() => null)));
  return digests.filter((item): item is session_digest => item !== null);
}
