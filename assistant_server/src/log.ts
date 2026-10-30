import { appendFile, mkdir, rename, stat } from "node:fs/promises";
import path from "node:path";
import { get_data_dir } from "@/shared/data_store";

const LOG_FILE = "logs/server.log";
const LOG_MAX_BYTES = 1_000_000;

// The server often runs hidden at Windows start-up, so what it does is written to a file as well as the console.
export async function log(message: string): Promise<void> {
  const line = `${new Date().toISOString()} ${message}`;
  console.log(line);
  try {
    const file = path.join(get_data_dir(), LOG_FILE);
    await mkdir(path.dirname(file), { recursive: true });
    const info = await stat(file).catch(() => null);
    if (info && info.size > LOG_MAX_BYTES) await rename(file, `${file}.old`);
    await appendFile(file, `${line}\n`, "utf8");
  } catch {
    // logging must never stop a job
  }
}
