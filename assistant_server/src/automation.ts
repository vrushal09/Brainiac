import { watch_project } from "@/features/pr/pr_watcher";
import { list_projects } from "@/features/projects/project_store";
import { enqueue_job } from "@/features/queue/job_queue";
import { check_claude } from "@/shared/claude_health";
import { log } from "./log.ts";
import { close_preview_tunnels, sync_preview_tunnels } from "./preview_tunnels.ts";
import { start_tunnel } from "./tunnel.ts";

// The things that happen without anyone opening the page: is Claude connected, did a pull request open or merge,
// did a new task arrive. Each runs on its own timer and never throws into the server.

const minutes = (name: string, fallback: number) => {
  const value = Number(process.env[name]);
  return (Number.isFinite(value) && value > 0 ? value : fallback) * 60_000;
};

const CLAUDE_OK_MS = minutes("ASSISTANT_CLAUDE_CHECK_MINUTES", 5);
const CLAUDE_DOWN_MS = 30_000; // while Claude is down, look again quickly: it reconnects by itself once you sign in
const WATCH_MS = minutes("ASSISTANT_PR_WATCH_MINUTES", 2);
const PLANE_REFRESH_MS = minutes("ASSISTANT_PLANE_POLL_MINUTES", 1);

async function guarded(name: string, work: () => Promise<void>): Promise<void> {
  try {
    await work();
  } catch (error) {
    await log(`${name} failed: ${(error as Error).message}`);
  }
}

async function claude_loop(): Promise<void> {
  let next = CLAUDE_OK_MS;
  await guarded("claude check", async () => {
    const state = await check_claude();
    next = state.status === "ok" ? CLAUDE_OK_MS : CLAUDE_DOWN_MS;
  });
  setTimeout(() => void claude_loop(), next).unref();
}

async function watch_prs(): Promise<void> {
  await guarded("pr watch", async () => {
    for (const item of await list_projects()) await watch_project(item).catch((error) => log(`pr watch ${item.name}: ${(error as Error).message}`));
  });
}

// Plane is polled frequently so tasks assigned to you and moved to In Progress start PRs promptly.
async function refresh_plane(): Promise<void> {
  await guarded("plane refresh", async () => {
    for (const item of await list_projects()) {
      if (!item.setup_done || !item.plane) continue;
      await enqueue_job({ type: "analyze", project_id: item.id, key: `${item.id}:plane`, payload: { source: "plane" } });
    }
  });
}

export function start_automation(): void {
  start_tunnel(); // the phone connection starts and stays up with the server
  void claude_loop();
  // Previews get their own tunnel so the phone can open them; closed again when the preview stops.
  setInterval(() => void guarded("preview tunnels", sync_preview_tunnels), 5_000).unref();
  process.on("exit", close_preview_tunnels);
  setInterval(() => void watch_prs(), WATCH_MS).unref();
  setInterval(() => void refresh_plane(), PLANE_REFRESH_MS).unref();
  setTimeout(() => void watch_prs(), 20_000).unref();
  setTimeout(() => void refresh_plane(), 15_000).unref();
}
