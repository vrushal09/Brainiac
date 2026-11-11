import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { AGENT_BLOCKED, AGENT_TOOLS, SESSION_TURN_TIMEOUT_MS, TOOL_LINE_MAX } from "@/config/constants";
import { find_claude_binary } from "@/shared/claude_runner";
import { read_model } from "@/shared/model_setting";
import { record_assistant_run } from "@/features/usage/token_ledger";
import { reply_tracker } from "./claude_reply";

export type session_event = { kind: "text"; text: string } | { kind: "tool"; name: string; line: string };
export type turn_result = { text: string; is_error: boolean };

export type claude_session = {
  send: (text: string) => void;
  next_turn: () => Promise<turn_result>; // resolves when Claude finishes answering the last message
  kill: () => void;
  close: () => void;
};

type stream_block = { type: string; text?: string; name?: string; input?: Record<string, unknown> };
type stream_line = { type: string; message?: { id?: string; content?: stream_block[] }; result?: string; is_error?: boolean; usage?: Parameters<typeof record_assistant_run>[0]; modelUsage?: Record<string, unknown> };

const clip = (text: string) => (text.length > TOOL_LINE_MAX ? `${text.slice(0, TOOL_LINE_MAX)}…` : text);

// A short, human line for what Claude is doing, shown in the chat.
export function describe_tool(name: string, input: Record<string, unknown> = {}): string {
  const text = (key: string) => (typeof input[key] === "string" ? (input[key] as string) : "");
  if (name === "Bash") return clip(`Running: ${text("command")}`);
  if (name === "Read") return clip(`Reading ${text("file_path")}`);
  if (name === "Edit" || name === "Write") return clip(`Editing ${text("file_path")}`);
  if (name === "Glob" || name === "Grep") return clip(`Searching: ${text("pattern")}`);
  if (name === "WebFetch") return clip(`Opening ${text("url")}`);
  if (name.startsWith("mcp__claude-in-chrome__")) {
    const url = text("url");
    return clip(`Chrome: ${name.replace("mcp__claude-in-chrome__", "")}${url ? ` ${url}` : ""}`);
  }
  return clip(`Using ${name}`);
}

// A long-lived signed-in Claude (your subscription, on this PC) that you can talk to back and forth.
// It runs with your Chrome connected, so it can open pages and click through them itself.
// Every message in and every event out is one JSON line.
export function start_claude_session(cwd: string, on_event: (event: session_event) => void, extra_dirs: string[] = []): claude_session {
  const env = { ...process.env };
  delete env.ANTHROPIC_API_KEY; // never let billing silently switch to the API
  const args = [
    "-p", "--model", read_model(), "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--no-session-persistence", "--chrome",
    "--tools", AGENT_TOOLS, "--permission-mode", "acceptEdits",
    "--allowedTools", `Bash,WebFetch,Read,Glob,Grep,mcp__claude-in-chrome`, // Read, Glob and Grep may look anywhere on the PC
    ...extra_dirs.flatMap((dir) => ["--add-dir", dir]), // and Edit and Write work in these folders too, next to the task's own copy
    "--disallowedTools", AGENT_BLOCKED.join(","),
  ];
  const child: ChildProcessWithoutNullStreams = spawn(find_claude_binary(), args, { cwd, env, windowsHide: true });

  const results: turn_result[] = [];
  const waiters: { resolve: (result: turn_result) => void; reject: (error: Error) => void }[] = [];
  let ended: Error | null = null;
  let stderr = "";
  let buffer = "";

  const finish = (result: turn_result) => {
    const waiter = waiters.shift();
    if (waiter) waiter.resolve(result);
    else results.push(result);
  };

  const reply = new reply_tracker();
  const handle = (line: string) => {
    let event: stream_line;
    try {
      event = JSON.parse(line) as stream_line;
    } catch {
      return;
    }
    if (event.type === "assistant") {
      reply.add(event);
      for (const block of event.message?.content ?? []) {
        if (block.type === "text" && block.text?.trim()) on_event({ kind: "text", text: block.text });
        if (block.type === "tool_use" && block.name) on_event({ kind: "tool", name: block.name, line: describe_tool(block.name, block.input) });
      }
    } else if (event.type === "result") {
      void record_assistant_run(event.usage, Object.keys(event.modelUsage ?? {})[0]).catch(() => undefined);
      // Claude's own last message of the turn; the "result" field can hold a background summary instead.
      finish({ text: event.is_error ? (event.result ?? "") : reply.answer(event.result), is_error: event.is_error === true });
      reply.reset();
    }
  };

  child.stdout.on("data", (chunk) => {
    buffer += chunk;
    let at = buffer.indexOf("\n");
    while (at >= 0) {
      const line = buffer.slice(0, at).trim();
      buffer = buffer.slice(at + 1);
      if (line) handle(line);
      at = buffer.indexOf("\n");
    }
  });
  child.stderr.on("data", (chunk) => (stderr = (stderr + chunk).slice(-2000)));
  const end = (error: Error) => {
    ended ??= error;
    for (const waiter of waiters.splice(0)) waiter.reject(error);
  };
  child.on("error", (error) => end(new Error(`could not start Claude: ${error.message}`)));
  child.on("close", () => end(new Error(`Claude stopped${stderr.trim() ? `: ${stderr.trim()}` : ""}`)));

  return {
    send: (text) => {
      if (ended || child.stdin.destroyed) return;
      child.stdin.write(`${JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "text", text }] } })}\n`);
    },
    next_turn: () => {
      const ready = results.shift();
      if (ready) return Promise.resolve(ready);
      if (ended) return Promise.reject(ended);
      return new Promise<turn_result>((resolve, reject) => {
        const timer = setTimeout(() => {
          child.kill();
          reject(new Error("Claude took too long on this step"));
        }, SESSION_TURN_TIMEOUT_MS);
        waiters.push({ resolve: (value) => (clearTimeout(timer), resolve(value)), reject: (error) => (clearTimeout(timer), reject(error)) });
      });
    },
    kill: () => child.kill(),
    close: () => {
      child.stdin.end();
      setTimeout(() => child.kill(), 3000).unref();
    },
  };
}
