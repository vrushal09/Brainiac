import { build_today } from "@/features/tasks/today_view";
import { handle_route } from "@/shared/route_helpers";

export const dynamic = "force-dynamic";

// Everything the Today page needs, from every project, in one answer.
export const GET = (request: Request) => handle_route(request, () => build_today());
