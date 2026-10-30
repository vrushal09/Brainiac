import { readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { read_jsonl } from "./jsonl_reader";
import { build_digest, type chat_line, type session_digest } from "./session_text";

const CLAUDE_PROJECTS_DIR = path.join(homedir(), ".claude", "projects");

// Claude Code names a project's folder after its path, with every non-alphanumeric char as "-".
export const encode_claude_dir = (folder_path: string) => folder_path.replace(/[^a-zA-Z0-9]/g, "-");

function text_of(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((block) => block?.type === "text" && typeof block.text === "string")
    .map((block) => block.text)
    .join("\n");
}

async function read_one(file_path: string): Promise<session_digest | null> {
  const lines: chat_line[] = [];
  await read_jsonl(file_path, (entry) => {
    const is_chat = entry.type === "user" || entry.type === "assistant";
    if (!is_chat || entry.isMeta || entry.isSidechain) return;
    const text = text_of(entry.message?.content);
    if (text) lines.push({ role: entry.type, text });
  });
  const info = await stat(file_path);
  return build_digest("claude", path.basename(file_path, ".jsonl"), info.mtime, lines);
}

export async function read_claude_sessions(folder_path: string): Promise<session_digest[]> {
  const wanted = encode_claude_dir(folder_path).toLowerCase();
  const dirs = await readdir(CLAUDE_PROJECTS_DIR).catch(() => [] as string[]);
  const match = dirs.find((name) => name.toLowerCase() === wanted);
  if (!match) return [];

  const files = (await readdir(path.join(CLAUDE_PROJECTS_DIR, match))).filter((name) => name.endsWith(".jsonl"));
  const digests = await Promise.all(files.map((name) => read_one(path.join(CLAUDE_PROJECTS_DIR, match, name)).catch(() => null)));
  return digests.filter((item): item is session_digest => item !== null);
}
