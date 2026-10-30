import { disconnect_source } from "@/features/projects/connection_service";
import { as_oauth_source } from "@/features/oauth/oauth_providers";
import { handle_route, require_text } from "@/shared/route_helpers";

export const dynamic = "force-dynamic";

const FIELD_MAX = 200;

// Connecting happens through /api/oauth_start. Only disconnecting is a plain API call.
export const DELETE = (request: Request) =>
  handle_route(request, async () => {
    const params = new URL(request.url).searchParams;
    return disconnect_source(require_text(params.get("project_id"), "project_id", FIELD_MAX), as_oauth_source(params.get("source")));
  });
