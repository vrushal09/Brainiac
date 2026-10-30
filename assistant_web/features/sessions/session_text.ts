import { MAX_MESSAGE_CHARS, MAX_SESSION_CHARS, MIN_SESSION_MESSAGES } from "@/config/constants";

export type session_provider = "claude" | "codex" | "opencode";

export type chat_line = { role: "user" | "assistant"; text: string };

export type session_digest = {
  id: string;
  provider: session_provider;
  title: string;
  updated_at: string;
  transcript: string;
};

const TITLE_CHARS = 80;
const NOISE_PREFIXES = ["<", "# AGENTS.md", "Caveat:"];

// Lowercase and forward slashes, so "D:\Projects\X" and "d:/projects/x/" compare equal.
export function normalize_path(value: string): string {
  return value
    .replace(/^\\\\\?\\/, "")
    .replace(/\\/g, "/")
    .replace(/\/+$/, "")
    .toLowerCase();
}

// Skips injected context (system reminders, environment blocks, agent instructions): not user intent.
export function is_noise(text: string): boolean {
  const trimmed = text.trimStart();
  return !trimmed || NOISE_PREFIXES.some((prefix) => trimmed.startsWith(prefix));
}

const clip = (text: string, limit: number) => (text.length > limit ? `${text.slice(0, limit)}…` : text);

// Unfinished work lives at the end of a session, so keep the start and favor the tail.
function trim_transcript(text: string): string {
  if (text.length <= MAX_SESSION_CHARS) return text;
  const head = Math.floor(MAX_SESSION_CHARS / 3);
  return `${text.slice(0, head)}\n[...middle omitted...]\n${text.slice(text.length - (MAX_SESSION_CHARS - head))}`;
}

export function build_digest(
  provider: session_provider,
  id: string,
  updated_at: Date,
  lines: chat_line[],
  extra_notes = "",
): session_digest | null {
  const useful = lines.filter((line) => !is_noise(line.text));
  if (useful.length < MIN_SESSION_MESSAGES) return null;
  const body = useful.map((line) => `${line.role.toUpperCase()}: ${clip(line.text.trim(), MAX_MESSAGE_CHARS)}`).join("\n");
  const first_user = useful.find((line) => line.role === "user")?.text ?? "untitled";
  return {
    id: `${provider}:${id}`,
    provider,
    title: clip(first_user.trim().replace(/\s+/g, " "), TITLE_CHARS),
    updated_at: updated_at.toISOString(),
    transcript: trim_transcript(body) + extra_notes,
  };
}
