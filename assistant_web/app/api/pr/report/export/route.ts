import { report_file } from "@/features/pr/report_delivery";
import { check_local_request, handle_route, http_error, require_text } from "@/shared/route_helpers";

export const dynamic = "force-dynamic";

const ID_MAX = 300;

// The report as a file to save: Markdown, or one HTML page that prints to PDF.
export async function GET(request: Request): Promise<Response> {
  try {
    check_local_request(request);
    const params = new URL(request.url).searchParams;
    const format = params.get("format") === "html" ? "html" : "md";
    const file = await report_file(require_text(params.get("project_id"), "project_id", ID_MAX), require_text(params.get("task_id"), "task_id", ID_MAX), format);
    return new Response(file.body, { headers: { "content-type": file.type, "content-disposition": `attachment; filename="${file.name}"`, "cache-control": "no-store" } });
  } catch (error) {
    const status = error instanceof http_error ? error.status : 500;
    return Response.json({ error: (error as Error).message }, { status });
  }
}

export const POST = (request: Request) => handle_route(request, async () => {
  const params = new URL(request.url).searchParams;
  const file = await report_file(require_text(params.get("project_id"), "project_id", ID_MAX), require_text(params.get("task_id"), "task_id", ID_MAX), "md");
  return { subject: file.name, body: file.body };
});
