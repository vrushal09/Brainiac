import { spawn, type ChildProcess } from "node:child_process";
import { read_jobs, update_job } from "@/features/pr/pr_jobs";
import { port_open } from "@/features/pr/preview_runner";
import { list_projects } from "@/features/projects/project_store";
import { parse_tunnel_url } from "@/shared/phone_link";
import { log } from "./log.ts";
import { find_cloudflared } from "./tunnel.ts";

// A preview is served on this computer only. So the phone can open it, each ready preview gets its own free Cloudflare quick tunnel
// and the address is saved on the preview (public_url). The address is a random four-word name; the tunnel ends when the preview stops.

type live = { child: ChildProcess; port: number; url: string | null };
const tunnels = new Map<string, live>(); // by "project:task"

export const preview_key = (project_id: string, task_id: string) => `${project_id}:${task_id}`;

function open_tunnel(binary: string, project_id: string, task_id: string, port: number): void {
  const key = preview_key(project_id, task_id);
  // The Host header is rewritten to localhost, so dev servers that refuse unknown hosts (Vite) still answer.
  const child = spawn(binary, ["tunnel", "--url", `http://127.0.0.1:${port}`, "--http-host-header", `localhost:${port}`, "--no-autoupdate"], { windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
  const entry: live = { child, port, url: null };
  tunnels.set(key, entry);
  let buffer = "";
  child.stderr?.on("data", (chunk) => {
    buffer = (buffer + chunk).slice(-4000);
    const found = parse_tunnel_url(buffer);
    if (!found || entry.url) return;
    entry.url = found;
    void (async () => {
      const job = (await read_jobs(project_id))[task_id];
      if (job?.preview && job.preview.port === port) await update_job(project_id, task_id, { preview: { ...job.preview, public_url: found } });
      await log(`preview tunnel up for ${key}: ${found}`);
    })().catch(() => undefined);
  });
  child.on("error", () => tunnels.delete(key));
  child.on("close", () => {
    if (tunnels.get(key) === entry) tunnels.delete(key);
  });
}

// Run every few seconds: open a tunnel for each ready preview that has none, close the ones whose preview is gone.
export async function sync_preview_tunnels(): Promise<void> {
  const binary = find_cloudflared();
  if (!binary) return;
  const wanted = new Set<string>();
  for (const item of await list_projects()) {
    for (const [task_id, job] of Object.entries(await read_jobs(item.id))) {
      const preview = job.preview;
      if (preview?.status !== "ready" || !preview.port || !(await port_open(preview.port))) continue;
      const key = preview_key(item.id, task_id);
      wanted.add(key);
      const current = tunnels.get(key);
      if (current && current.port !== preview.port) {
        current.child.kill();
        tunnels.delete(key);
      }
      if (!tunnels.has(key)) open_tunnel(binary, item.id, task_id, preview.port);
      else if (current?.url && preview.public_url !== current.url) await update_job(item.id, task_id, { preview: { ...preview, public_url: current.url } });
    }
  }
  for (const [key, entry] of tunnels) {
    if (wanted.has(key)) continue;
    entry.child.kill();
    tunnels.delete(key);
    const [project_id, task_id] = [key.slice(0, key.indexOf(":")), key.slice(key.indexOf(":") + 1)];
    const job = (await read_jobs(project_id))[task_id];
    if (job?.preview?.public_url) await update_job(project_id, task_id, { preview: { ...job.preview, public_url: null } });
  }
}

export function close_preview_tunnels(): void {
  for (const entry of tunnels.values()) entry.child.kill();
  tunnels.clear();
}
