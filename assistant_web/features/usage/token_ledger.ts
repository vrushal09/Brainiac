import { createReadStream, existsSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { read_json, write_json } from "@/shared/data_store";

const LEDGER_FILE = "claude_usage.json";
const KEEP_DAYS = 14;
const DAY_MS = 86_400_000;

export type usage_entry = { at: string; tokens: number };
type claude_usage = { input_tokens?: number; output_tokens?: number; cache_creation_input_tokens?: number };

// Cached reads are cheap and do not count against the limit the same way, so they are left out of every total here.
export const weigh = (usage: claude_usage | undefined): number =>
  (usage?.input_tokens ?? 0) + (usage?.output_tokens ?? 0) + (usage?.cache_creation_input_tokens ?? 0);

// Every Claude run Assistant starts is written down here, since those runs leave no session file of their own.
export async function record_assistant_run(usage: claude_usage | undefined): Promise<void> {
  const tokens = weigh(usage);
  if (!tokens) return;
  const cutoff = Date.now() - KEEP_DAYS * DAY_MS;
  const kept = (await read_json<usage_entry[]>(LEDGER_FILE, [])).filter((entry) => Date.parse(entry.at) >= cutoff);
  await write_json(LEDGER_FILE, [...kept, { at: new Date().toISOString(), tokens }]);
}

export async function assistant_tokens_since(since_ms: number): Promise<number> {
  const entries = await read_json<usage_entry[]>(LEDGER_FILE, []);
  return entries.filter((entry) => Date.parse(entry.at) >= since_ms).reduce((sum, entry) => sum + entry.tokens, 0);
}

function session_files(root: string, since_ms: number): string[] {
  const found: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith(".jsonl") && statSync(full).mtimeMs >= since_ms) found.push(full);
    }
  };
  if (existsSync(root)) walk(root);
  return found;
}

// Tokens used by every other Claude Code session on this computer since a moment, read from its session files.
// This sees Claude Code only, not claude.ai chats, so it is an estimate of "everything else".
export async function other_tokens_since(since_ms: number): Promise<number> {
  const root = path.join(process.env.CLAUDE_CONFIG_DIR ?? path.join(homedir(), ".claude"), "projects");
  const seen = new Set<string>();
  let total = 0;
  for (const file of session_files(root, since_ms)) {
    const lines = createInterface({ input: createReadStream(file, { encoding: "utf8" }), crlfDelay: Infinity });
    for await (const line of lines) {
      if (!line.includes('"usage"')) continue;
      try {
        const row = JSON.parse(line) as { timestamp?: string; requestId?: string; message?: { id?: string; usage?: claude_usage } };
        if (!row.timestamp || Date.parse(row.timestamp) < since_ms) continue;
        const key = `${row.message?.id ?? ""}:${row.requestId ?? ""}`;
        if (key !== ":" && seen.has(key)) continue; // a reply is logged once per content block
        seen.add(key);
        total += weigh(row.message?.usage);
      } catch {
        // a half-written line at the end of a live session file
      }
    }
  }
  return total;
}
