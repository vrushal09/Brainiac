import { spawn } from "node:child_process";
import { find_claude_binary } from "@/shared/claude_runner";
import { check_claude, read_claude_state } from "@/shared/claude_health";
import { read_pause } from "@/shared/claude_pause";
import { handle_route, read_body } from "@/shared/route_helpers";

export const dynamic = "force-dynamic";

// Opens Claude's own browser sign-in. It runs on this computer and finishes when you approve in the browser.
function start_login(): void {
  try {
    const child = spawn(find_claude_binary(), ["auth", "login"], { detached: true, stdio: "ignore", windowsHide: true });
    child.on("error", () => undefined);
    child.unref();
  } catch {
    // the check below reports why Claude could not be started
  }
}

// Also says when jobs are waiting because Claude hit its limit, and when they start again.
export const GET = (request: Request) => handle_route(request, async () => ({ ...((await read_claude_state()) ?? (await check_claude())), pause: await read_pause() }));

// Reconnect: look again right now. When Claude is signed out, `login: true` also opens the sign-in page.
export const POST = (request: Request) =>
  handle_route(request, async () => {
    const body = await read_body<{ login: boolean }>(request).catch(() => ({}) as { login?: boolean });
    const before = await check_claude();
    if (before.status === "down" && before.fix === "login" && body.login === true) {
      start_login();
      return { ...before, login_started: true };
    }
    return before;
  });
