import { ui_url } from "@/features/oauth/oauth_redirect";
import { finish_oauth } from "@/features/oauth/oauth_service";
import { consume_state } from "@/features/oauth/oauth_state";
import { app_origin, check_local_request, http_error, json_response, redirect_to } from "@/shared/route_helpers";

export const dynamic = "force-dynamic";

// Slack or Plane sends the browser back here with a one-time code and the state we issued.
export async function GET(request: Request) {
  const origin = app_origin(request);
  const params = new URL(request.url).searchParams;
  try {
    check_local_request(request);
  } catch (error) {
    return json_response({ error: (error as http_error).message }, 403);
  }

  const pending = consume_state(params.get("state") ?? "");
  if (!pending) return redirect_to(ui_url(origin, null, "Sign-in expired. Try again."));
  const ui_origin = pending.return_origin || origin;

  try {
    const code = params.get("code");
    if (!code) throw new Error(params.get("error") === "access_denied" ? "Sign-in was cancelled." : "Sign-in failed.");
    await finish_oauth(pending, code, origin);
    return redirect_to(ui_url(ui_origin, pending.project_id));
  } catch (error) {
    return redirect_to(ui_url(ui_origin, pending.project_id, (error as Error).message));
  }
}
