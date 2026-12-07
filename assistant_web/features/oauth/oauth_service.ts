import { OAUTH_CALLBACK_PATH } from "@/config/constants";
import { find_workspace_slug } from "@/features/plane/plane_api";
import { is_valid_slug, list_workspace_projects, parse_slugs, verify_plane } from "@/features/plane/plane_tasks";
import { get_project, update_project } from "@/features/projects/project_store";
import { verify_slack } from "@/features/slack/slack_tasks";
import { http_error } from "@/shared/route_helpers";
import type { oauth_source, oauth_tokens } from "@/shared/types";
import { build_authorize_url, exchange_code } from "./oauth_providers";
import { ui_url } from "./oauth_redirect";
import { create_state, type pending_oauth } from "./oauth_state";
import { save_tokens } from "./token_store";

const callback_url = (origin: string) => `${origin}${OAUTH_CALLBACK_PATH}`;

async function auto_pick_single_plane_project(access_token: string, slugs: string[]) {
  try {
    const all = await list_workspace_projects(access_token, slugs);
    if (all.length === 1) return { slugs: [all[0].slug], projects: [all[0].identifier], project_name: all[0].name };
  } catch {
    // user can pick in Sources
  }
  return { slugs, projects: [] as string[], project_name: null as string | null };
}

// Plane can also run on one personal key from .env.local, which covers every workspace you belong to.
async function connect_plane_with_key(project_id: string, return_origin: string): Promise<string> {
  const slugs = parse_slugs(process.env.PLANE_WORKSPACE_SLUG ?? "");
  if (!slugs.length || !slugs.every(is_valid_slug)) {
    throw new http_error("Set PLANE_WORKSPACE_SLUG in .env.local to your workspace slug(s), comma separated", 400);
  }
  const api_key = process.env.PLANE_API_KEY as string;
  const picked = await auto_pick_single_plane_project(api_key, slugs);
  const connection = await verify_plane(api_key, picked.slugs, picked.projects);
  await update_project(project_id, { plane: { ...connection, project_name: picked.project_name } });
  return ui_url(return_origin, project_id);
}

// Step 1: where to send the browser so the user signs in on Slack's or Plane's own page.
export async function start_oauth(project_id: string, source: oauth_source, origin: string, return_origin?: string): Promise<string> {
  await get_project(project_id);
  const ui_origin = return_origin && /^https?:\/\//.test(return_origin) ? return_origin : origin;
  if (source === "plane" && process.env.PLANE_API_KEY) return connect_plane_with_key(project_id, ui_origin);
  return build_authorize_url(source, callback_url(origin), create_state(project_id, source, ui_origin));
}

async function connect_plane_account(access_token: string) {
  const found = await find_workspace_slug(access_token);
  const slugs = found ? [found] : parse_slugs(process.env.PLANE_WORKSPACE_SLUG ?? "");
  if (!slugs.length || !slugs.every(is_valid_slug)) {
    throw new http_error("Plane did not say which workspace to use. Add PLANE_WORKSPACE_SLUG to .env.local", 400);
  }
  const picked = await auto_pick_single_plane_project(access_token, slugs);
  const connection = await verify_plane(access_token, picked.slugs, picked.projects);
  return { ...connection, project_name: picked.project_name };
}

// Step 2: the provider sent the browser back with a code. Trade it for a token, check who it is, then save.
// Nothing is stored unless the identity check passes.
export async function finish_oauth(pending: pending_oauth, code: string, origin: string): Promise<void> {
  const tokens: oauth_tokens = await exchange_code(pending.source, code, callback_url(origin));
  const connection =
    pending.source === "slack" ? { slack: await verify_slack(tokens.access_token, []) } : { plane: await connect_plane_account(tokens.access_token) };
  await save_tokens(pending.project_id, pending.source, tokens);
  await update_project(pending.project_id, connection);
}
