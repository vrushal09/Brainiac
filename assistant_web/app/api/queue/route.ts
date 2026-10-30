import { is_active_job, list_queue_jobs, server_online, type queue_job } from "@/features/queue/job_queue";
import { handle_route, require_text } from "@/shared/route_helpers";

export const dynamic = "force-dynamic";

const ID_MAX = 100;
const RECENT_FAILURE_MS = 3_600_000;

export type queue_view = { online: boolean; jobs: Pick<queue_job, "id" | "type" | "key" | "status" | "message" | "payload" | "attempts">[] };

// What the page needs to show progress: whether the server is up, and this project's active or recently failed jobs.
export const GET = (request: Request) =>
  handle_route(request, async (): Promise<queue_view> => {
    const project_id = require_text(new URL(request.url).searchParams.get("project_id"), "project_id", ID_MAX);
    const jobs = (await list_queue_jobs()).filter(
      (job) => job.project_id === project_id && job.type !== "create_pr" && (is_active_job(job) || (job.status === "failed" && Date.now() - Date.parse(job.finished_at ?? job.created_at) < RECENT_FAILURE_MS)),
    );
    return { online: await server_online(), jobs: jobs.map(({ id, type, key, status, message, payload, attempts }) => ({ id, type, key, status, message, payload, attempts })) };
  });
