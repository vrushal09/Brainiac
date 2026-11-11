import { list_repo_prs, merge_repo_pr } from "@/features/pr/repo_prs";
import { handle_route, read_body, require_text } from "@/shared/route_helpers";

export const dynamic = "force-dynamic";

const ID_MAX = 300;

// Every pull request of the project's repository: open ones, or the recently merged and closed.
export const GET = (request: Request) =>
  handle_route(request, async () => {
    const params = new URL(request.url).searchParams;
    return { prs: await list_repo_prs(require_text(params.get("project_id"), "project_id", ID_MAX), params.get("state") === "finished" ? "finished" : "open", params.get("fresh") === "1") };
  });

// Merges one open pull request. The page asks once more before it calls this.
export const POST = (request: Request) =>
  handle_route(request, async () => {
    const body = await read_body<{ project_id: string; number: number; method?: string; force?: boolean }>(request);
    return merge_repo_pr({ project_id: require_text(body.project_id, "project_id", ID_MAX), number: Number(body.number), method: body.method, force: body.force === true });
  });
