import { Hexagon } from 'lucide-react';

/** A project's uploaded logo, or the hexagon in its color. */
export function ProjectIcon({ project, size = 15, color }: { project: { icon: string | null; color: string }; size?: number; color?: string }) {
  return project.icon?.startsWith('data:image/')
    ? <img src={project.icon} alt="" style={{ width: size, height: size }} className="shrink-0 rounded-[3px] object-cover" />
    : <Hexagon size={size} style={{ color: color ?? project.color }} className="shrink-0" />;
}
