import { get_active_device } from "@/shared/device_store";
import { app_origin, check_local_request, http_error, json_response, redirect_to } from "@/shared/route_helpers";

export const dynamic = "force-dynamic";

async function proxy(request: Request, context: { params: Promise<{ path: string[] }> }): Promise<Response> {
  try {
    check_local_request(request);
  } catch (error) {
    if (error instanceof http_error) return json_response({ error: error.message }, error.status);
    return json_response({ error: "forbidden" }, 403);
  }

  const incoming = new URL(request.url);
  const project_id = request.headers.get("x-project-id") || incoming.searchParams.get("project_id") || null;
  const active = await get_active_device(project_id);
  if (!active) {
    return json_response({ error: "No Build device connected for this project. Open Devices in the sidebar to connect one.", code: "NO_BUILD_DEVICE" }, 503);
  }

  const segments = (await context.params).path ?? [];
  const subpath = segments.join("/");

  // Browser redirect flows (Plane/Slack OAuth): forward the browser to the connected Build device with return_to pointing back here.
  if (request.method === "GET" && subpath === "oauth_start") {
    const target = new URL(`${active.url}/api/oauth_start`);
    incoming.searchParams.forEach((value, key) => target.searchParams.set(key, value));
    target.searchParams.set("build_token", active.token);
    target.searchParams.set("return_to", app_origin(request));
    return redirect_to(target.toString());
  }

  const target_url = `${active.url}/api/${subpath}${incoming.search}`;
  const headers = new Headers();
  headers.set("authorization", `Bearer ${active.token}`);
  const content_type = request.headers.get("content-type");
  if (content_type) headers.set("content-type", content_type);

  const has_body = request.method !== "GET" && request.method !== "HEAD";
  const body = has_body ? await request.arrayBuffer() : undefined;

  let upstream: Response;
  try {
    upstream = await fetch(target_url, {
      method: request.method,
      headers,
      body,
      redirect: "manual",
      cache: "no-store",
    });
  } catch {
    return json_response(
      { error: `Could not reach Assistant Build on ${active.name} (${active.url}). Make sure Assistant Build and Tailscale are running on that device.` },
      502,
    );
  }

  const out_headers = new Headers();
  for (const key of ["content-type", "content-disposition", "cache-control", "location"]) {
    const val = upstream.headers.get(key);
    if (val) out_headers.set(key, val);
  }
  if (!out_headers.has("cache-control")) out_headers.set("cache-control", "no-store");

  return new Response(upstream.body, {
    status: upstream.status,
    headers: out_headers,
  });
}

export const GET = proxy;
export const POST = proxy;
export const PATCH = proxy;
export const PUT = proxy;
export const DELETE = proxy;
