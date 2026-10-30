import { SLACK_API_URL } from "@/config/constants";

type slack_response = { ok: boolean; error?: string } & Record<string, any>;

const ERROR_HINTS: Record<string, string> = {
  invalid_auth: "Slack rejected the token. Paste a user token that starts with xoxp-.",
  not_authed: "Slack rejected the token. Paste a user token that starts with xoxp-.",
  token_revoked: "That Slack token was revoked. Create a new one.",
  missing_scope: "The token needs the search:read scope. Add it in your Slack app and reinstall.",
};

// Token goes in the Authorization header, never in the URL, so it cannot end up in logs.
export async function slack_call(token: string, method: string, params: Record<string, string> = {}): Promise<slack_response> {
  const response = await fetch(`${SLACK_API_URL}/${method}`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params),
  });
  const data = (await response.json()) as slack_response;
  if (!data.ok) throw new Error(ERROR_HINTS[data.error ?? ""] ?? `Slack error: ${data.error ?? response.status}`);
  return data;
}
