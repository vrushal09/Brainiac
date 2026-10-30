import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";

// Streams a JSONL file line by line. Return false from on_entry to stop early.
// Bad lines are skipped on purpose: tools append while we read, so the last line may be half written.
export async function read_jsonl(
  file_path: string,
  on_entry: (entry: Record<string, any>) => boolean | void,
): Promise<void> {
  const stream = createReadStream(file_path, { encoding: "utf8" });
  const reader = createInterface({ input: stream, crlfDelay: Infinity });
  try {
    for await (const line of reader) {
      let entry: Record<string, any>;
      try {
        entry = JSON.parse(line);
      } catch {
        continue;
      }
      if (on_entry(entry) === false) break;
    }
  } finally {
    reader.close();
    stream.destroy();
  }
}
