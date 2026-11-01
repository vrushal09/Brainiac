import { http_error, handle_route, read_body } from "@/shared/route_helpers";
import { MODELS, read_model, write_model } from "@/shared/model_setting";

export const dynamic = "force-dynamic";

export const GET = (request: Request) => handle_route(request, async () => ({ model: read_model(), models: MODELS }));

export const POST = (request: Request) =>
  handle_route(request, async () => {
    const body = await read_body<{ model: string }>(request);
    if (typeof body.model !== "string") throw new http_error("model is required", 400);
    try {
      return { model: await write_model(body.model), models: MODELS };
    } catch {
      throw new http_error("unknown model", 400);
    }
  });
