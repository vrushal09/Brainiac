import { ANALYZE_TIMEOUT_MS, PR_READ_TOOLS } from "@/config/constants";
import { as_build_settings, build_prompt } from "@/features/projects/build_settings";
import { get_project } from "@/features/projects/project_store";
import { ask_claude_json } from "@/shared/claude_runner";
import { handle_route, read_body, require_text } from "@/shared/route_helpers";

export const dynamic = "force-dynamic";

const ID_MAX = 300;

// Claude reads the project and suggests commands. Nothing is saved or run: you read them first, then press Save.
export const POST = (request: Request) =>
  handle_route(request, async () => {
    const body = await read_body<{ project_id: string; guide: string }>(request);
    const item = await get_project(require_text(body.project_id, "project_id", ID_MAX));
    const guide = as_build_settings({ guide: body.guide }).guide;
    const answer = await ask_claude_json(build_prompt(guide), { cwd: item.folder_path, tools: PR_READ_TOOLS, timeout_ms: ANALYZE_TIMEOUT_MS });
    return as_build_settings({ ...(answer as object), guide });
  });
