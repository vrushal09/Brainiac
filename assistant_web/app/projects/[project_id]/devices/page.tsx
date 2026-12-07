import { Devices_page } from "@/features/devices/devices_page";

export default async function Project_devices_route({ params }: { params: Promise<{ project_id: string }> }) {
  const { project_id } = await params;
  return <Devices_page project_id={project_id} />;
}
