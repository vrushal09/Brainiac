import { LOCAL_HOST_PATTERN } from "@/config/constants";
import { verify_build_token } from "@/shared/build_auth";

export class http_error extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}

export function json_response(data: unknown, status = 200): Response {
  return Response.json(data, { status, headers: { "cache-control": "no-store" } });
}

// This server can read local files and run claude, so only the local UI or an authenticated Build client may call it.
// Checking Host blocks DNS rebinding; checking Origin blocks other websites.
export function check_local_request(request: Request): void {
  if (verify_build_token(request)) return;
  const host = request.headers.get("host") ?? "";
  if (!LOCAL_HOST_PATTERN.test(host)) throw new http_error("forbidden host", 403);
  const origin = request.headers.get("origin");
  if (origin && new URL(origin).host !== host) throw new http_error("forbidden origin", 403);
}

// Where the browser lands after sign-in. APP_ORIGIN pins it to the exact https address registered with Slack and Plane.
export const app_origin = (request: Request): string => process.env.APP_ORIGIN || new URL(request.url).origin;

export const redirect_to = (url: string): Response => Response.redirect(url, 302);

export async function handle_route(request: Request, run: () => Promise<unknown>): Promise<Response> {
  try {
    check_local_request(request);
    return json_response(await run());
  } catch (error) {
    if (error instanceof http_error) return json_response({ error: error.message }, error.status);
    console.error("route failed:", (error as Error).message);
    return json_response({ error: (error as Error).message || "unexpected error" }, 500);
  }
}

export async function read_body<T extends object>(request: Request): Promise<Partial<T>> {
  try {
    return (await request.json()) as Partial<T>;
  } catch {
    throw new http_error("body must be valid JSON", 400);
  }
}

export function require_text(value: unknown, field: string, max_length: number): string {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text) throw new http_error(`${field} is required`, 400);
  if (text.length > max_length) throw new http_error(`${field} is too long`, 400);
  return text;
}
