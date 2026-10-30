import { MAX_SESSIONS } from "@/config/constants";
import { read_claude_sessions } from "./claude_sessions";
import { read_codex_sessions } from "./codex_sessions";
import { read_opencode_sessions } from "./opencode_sessions";
import type { session_digest } from "./session_text";

// One broken tool (missing folder, locked database) must not hide the other two.
const safely = async (read: () => Promise<session_digest[]> | session_digest[]): Promise<session_digest[]> => {
  try {
    return await read();
  } catch (error) {
    console.error("session reader failed:", (error as Error).message);
    return [];
  }
};

export async function read_project_sessions(folder_path: string): Promise<session_digest[]> {
  const groups = await Promise.all([
    safely(() => read_claude_sessions(folder_path)),
    safely(() => read_codex_sessions(folder_path)),
    safely(() => read_opencode_sessions(folder_path)),
  ]);
  return groups
    .flat()
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at))
    .slice(0, MAX_SESSIONS);
}
