import { pick_folder } from "@/features/projects/folder_picker";
import { handle_route } from "@/shared/route_helpers";

export const dynamic = "force-dynamic";

export const POST = (request: Request) => handle_route(request, async () => ({ folder_path: await pick_folder() }));
