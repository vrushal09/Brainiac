import { appendFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { get_data_dir } from "@/shared/data_store";

const LOG_FILE = "logs/server.log";
const MAX_LINES = 200;

export type log_entry = { at: string; line: string };

const recent: log_entry[] = [];
const listeners = new Set<(entry: log_entry) => void>();

export function on_log(listener: (entry: log_entry) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function get_recent_logs(): log_entry[] {
  return [...recent];
}

export async function log(message: string): Promise<void> {
  const at = new Date().toISOString();
  const entry: log_entry = { at, line: message };
  recent.push(entry);
  if (recent.length > MAX_LINES) recent.shift();
  for (const listener of listeners) {
    try {
      listener(entry);
    } catch {
      // never break logging
    }
  }
  const formatted = `${at}  ${message}\n`;
  console.log(formatted.trimEnd());
  try {
    const file = path.join(get_data_dir(), LOG_FILE);
    await mkdir(path.dirname(file), { recursive: true });
    await appendFile(file, formatted, "utf8");
  } catch {
    // logging must never crash the engine
  }
}
