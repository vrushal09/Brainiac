import { as_oauth_source } from "@/features/oauth/oauth_providers";
import { ui_url } from "@/features/oauth/oauth_redirect";
import { start_oauth } from "@/features/oauth/oauth_service";
import { app_origin, check_local_request, http_error, json_response, redirect_to } from "@/shared/route_helpers";

export const dynamic = "force-dynamic";

// The Connect button is a plain link here: this sends the browser to Slack's or Plane's sign-in page.
export async function GET(request: Request) {
  const origin = app_origin(request);
  const params = new URL(request.url).searchParams;
  const project_id = params.get("project_id");
  const return_to = params.get("return_to") ?? undefined;
  const ui_origin = return_to && /^https?:\/\//.test(return_to) ? return_to : origin;
  try {
    check_local_request(request);
    const source = as_oauth_source(params.get("source"));
    if (!project_id) throw new http_error("project_id is required", 400);
    return redirect_to(await start_oauth(project_id, source, origin, ui_origin));
  } catch (error) {
    if (error instanceof http_error && error.status === 403) return json_response({ error: error.message }, 403);
    return redirect_to(ui_url(ui_origin, project_id, (error as Error).message));
  }
}
