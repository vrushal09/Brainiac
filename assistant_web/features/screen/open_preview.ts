import { spawn } from "node:child_process";
import { read_jobs } from "@/features/pr/pr_jobs";
import { port_open } from "@/features/pr/preview_runner";
import { http_error } from "@/shared/route_helpers";

// See build from the phone: the build runs on this PC, so it is opened here in the default browser and the phone looks at the
// PC screen (PC screen). The address is never taken from the phone: it is built from the port the Assistant itself started.
export async function show_preview_on_pc(project_id: string, task_id: string): Promise<{ ok: true; url: string }> {
  if (process.platform !== "win32") throw new http_error("this works on Windows only", 501);
  const preview = (await read_jobs(project_id))[task_id]?.preview;
  if (preview?.status !== "ready" || !preview.port || !Number.isInteger(preview.port)) throw new http_error("the build is not ready yet", 409);
  if (!(await port_open(preview.port))) throw new http_error("the build is not running any more. Start it again.", 409);
  const url = `http://localhost:${preview.port}/`;
  spawn("cmd.exe", ["/c", "start", "", url], { windowsHide: true, stdio: "ignore", detached: true }).unref();
  return { ok: true, url };
}
