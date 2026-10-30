import { OAUTH_ERROR_MAX } from "@/config/constants";

// Back to the project page (or the list), with a short message the page shows once.
export function ui_url(origin: string, project_id: string | null, error?: string): string {
  const path = project_id ? `/projects/${encodeURIComponent(project_id)}` : "/projects";
  const query = error ? `?oauth_error=${encodeURIComponent(error.slice(0, OAUTH_ERROR_MAX))}` : "";
  return `${origin}${path}${query}`;
}
