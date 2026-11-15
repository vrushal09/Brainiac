import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { notify } from "@/shared/notify";
import { input_error, input_line, packet_of, parse_frame } from "./screen_input";
import { http_error } from "@/shared/route_helpers";

// "PC screen" for the phone app: the PC's primary screen as a stream of pictures, and, only when allowed, mouse and keyboard.
// It is strict on purpose, because it can control this computer:
//   - off until the phone starts it, and it starts view only; control is a separate choice made when starting
//   - it ends by itself after SESSION_MS, whatever the phone does, and a toast shows on this PC when it starts
//   - the picture and the controls are produced by assistant_extra/screen_agent.ps1, which opens no network connection
//   - input is checked, limited to a few dozen a second, and refused unless the session allows control

export const SESSION_MS = 15 * 60_000;
const IDLE_STOP_MS = 30_000; // no phone watching: stop capturing, keep the session until it expires
const KEEPALIVE_MS = 15_000; // an empty packet, so a quiet tunnel does not cut the stream
const INPUT_PER_SECOND = 40;

type viewer = { push: (packet: Uint8Array) => void };
type session = { child: ChildProcess | null; control: boolean; until: number; frame: Uint8Array | null; viewers: Set<viewer>; expiry: ReturnType<typeof setTimeout> | null; idle: ReturnType<typeof setTimeout> | null; recent: number[]; quality: string };

// One session for the whole server, even if the route code is loaded twice.
const holder = globalThis as unknown as { __assistant_screen?: session };
const state = (): session => (holder.__assistant_screen ??= { child: null, control: false, until: 0, frame: null, viewers: new Set(), expiry: null, idle: null, recent: [], quality: "q 1000 55 6" });

const agent_path = () => process.env.SCREEN_AGENT_PATH || path.resolve(process.cwd(), "..", "assistant_extra", "screen_agent.ps1");

export const screen_status = () => {
  const s = state();
  const on = s.until > Date.now();
  return { on, control: on && s.control, expires_at: on ? new Date(s.until).toISOString() : null, viewers: s.viewers.size };
};

function stop_child(s: session): void {
  const child = s.child;
  s.child = null;
  s.frame = null;
  if (!child) return;
  child.stdin?.end();
  if (process.platform === "win32" && child.pid) spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true });
  else child.kill();
}

function launch(s: session): void {
  if (process.platform !== "win32") throw new http_error("PC screen works on Windows only", 501);
  const script = agent_path();
  if (!existsSync(script)) throw new http_error("the screen agent is missing (assistant_extra/screen_agent.ps1)", 500);
  const child = spawn("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", script, ...(s.control ? ["-Control"] : [])], { windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
  s.child = child;
  let buffer = "";
  child.stdout?.on("data", (chunk: Buffer) => {
    buffer += chunk.toString("utf8");
    let at: number;
    while ((at = buffer.indexOf("\n")) >= 0) {
      const frame = parse_frame(buffer.slice(0, at));
      buffer = buffer.slice(at + 1);
      if (!frame) continue;
      const packet = packet_of(frame.jpeg, frame.cx, frame.cy);
      s.frame = packet;
      for (const watcher of s.viewers) watcher.push(packet);
    }
    if (buffer.length > 8_000_000) buffer = ""; // a runaway line is dropped, never kept
  });
  child.on("close", () => {
    if (s.child === child) s.child = null;
  });
  child.on("error", () => {
    if (s.child === child) s.child = null;
  });
  child.stdin?.write(`${s.quality}\n`);
}

function end(s: session): void {
  s.until = 0;
  s.control = false;
  if (s.expiry) clearTimeout(s.expiry);
  s.expiry = null;
  if (s.idle) clearTimeout(s.idle);
  s.idle = null;
  stop_child(s);
  for (const watcher of s.viewers) watcher.push(new Uint8Array(8)); // an empty packet: the session is over
}

export function start_screen(control: boolean): ReturnType<typeof screen_status> {
  const s = state();
  const was_on = s.until > Date.now();
  if (was_on && s.control !== control) stop_child(s); // the agent is started again with the other mode
  s.control = control;
  s.until = Date.now() + SESSION_MS;
  if (s.expiry) clearTimeout(s.expiry);
  s.expiry = setTimeout(() => end(s), SESSION_MS);
  s.expiry.unref();
  if (!s.child) launch(s);
  if (!was_on) notify("Your phone is viewing this screen", control ? "Remote control is on. It ends by itself in 15 minutes." : "View only. It ends by itself in 15 minutes.");
  return screen_status();
}

export function stop_screen(): ReturnType<typeof screen_status> {
  end(state());
  return screen_status();
}

// One picture of the screen, for "show me the screen" in an answer. It goes through the same session as PC screen: a view-only
// session starts (a message shows on this computer), the first picture is taken, and a session this call started ends again.
export async function capture_frame(timeout_ms = 10_000): Promise<Buffer | null> {
  const s = state();
  const was_on = s.until > Date.now();
  if (!was_on || !s.child) start_screen(was_on ? s.control : false);
  try {
    const deadline = Date.now() + timeout_ms;
    while (Date.now() < deadline) {
      if (s.frame && s.frame.length > 8) return Buffer.from(s.frame.subarray(8));
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    return null;
  } finally {
    if (!was_on) end(s);
  }
}

// A phone started watching. Returns how to stop. The newest picture is sent at once, and a keepalive keeps a quiet stream open.
export function add_viewer(watcher: viewer): () => void {
  const s = state();
  if (s.until <= Date.now()) throw new http_error("PC screen is off. Start it from the app first.", 409);
  s.viewers.add(watcher);
  if (s.idle) clearTimeout(s.idle);
  s.idle = null;
  if (!s.child) launch(s);
  if (s.frame) watcher.push(s.frame);
  const beat = setInterval(() => watcher.push(new Uint8Array(8)), KEEPALIVE_MS);
  return () => {
    clearInterval(beat);
    s.viewers.delete(watcher);
    if (s.viewers.size === 0 && !s.idle) {
      s.idle = setTimeout(() => stop_child(s), IDLE_STOP_MS);
      s.idle.unref();
    }
  };
}

export function send_input(input: Record<string, unknown>, now = Date.now()): { ok: true } {
  const s = state();
  if (s.until <= now || !s.child) throw new http_error("PC screen is off. Start it from the app first.", 409);
  let parsed: ReturnType<typeof input_line>;
  try {
    parsed = input_line(input);
  } catch (error) {
    if (error instanceof input_error) throw new http_error(error.message, error.status);
    throw error;
  }
  const { line, needs_control } = parsed;
  if (needs_control && !s.control) throw new http_error("Control is off for this session. Stop and start it again with control on.", 403);
  s.recent = s.recent.filter((at) => now - at < 1000);
  if (s.recent.length >= INPUT_PER_SECOND) throw new http_error("too many inputs at once", 429);
  s.recent.push(now);
  if (line.startsWith("q ")) s.quality = line;
  s.child.stdin?.write(`${line}\n`);
  return { ok: true };
}

// The stream a phone watches: packets until the phone leaves or the session ends.
export function stream_response(request: Request): Response {
  let remove: (() => void) | null = null;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const watcher: viewer = {
        push(packet) {
          // A slow phone gets the newest picture, not a queue of old ones.
          if ((controller.desiredSize ?? 1) > 0) {
            try {
              controller.enqueue(packet);
            } catch {
              // the phone already left
            }
          }
        },
      };
      remove = add_viewer(watcher);
      request.signal.addEventListener("abort", () => {
        remove?.();
        try {
          controller.close();
        } catch {
          // already closed
        }
      });
    },
    cancel() {
      remove?.();
    },
  }, { highWaterMark: 2 });
  return new Response(body, { headers: { "content-type": "application/octet-stream", "cache-control": "no-store", "x-accel-buffering": "no" } });
}
