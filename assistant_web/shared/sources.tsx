import { Icon, type icon_name } from "@/shared/icons";
import type { task_source } from "@/shared/types";

// The one place that knows what each source is called and what it looks like.
// Anything that mentions Slack, Plane or Sessions goes through here, so a logo or a name changes once.
type brand = { label: string; logo: string | null; icon: icon_name };

export const BRANDS: Record<task_source | "github", brand> = {
  slack: { label: "Slack", logo: "/logos/slack.svg", icon: "link" },
  plane: { label: "Plane", logo: "/logos/plane.svg", icon: "link" },
  sessions: { label: "Sessions", logo: null, icon: "sessions" },
  github: { label: "GitHub", logo: null, icon: "github" },
};

export const SOURCES: task_source[] = ["slack", "plane", "sessions"];
export const source_label = (source: task_source) => BRANDS[source].label;

// Official colors for Slack and Plane (they are images); a plain line icon for the rest.
export function Brand_logo({ brand, size = 20 }: { brand: keyof typeof BRANDS; size?: number }) {
  const { logo, icon } = BRANDS[brand];
  if (logo) return <img className="brand_logo" src={logo} alt="" width={size} height={size} />;
  return <span className="brand_icon" style={{ width: size, height: size }}><Icon name={icon} /></span>;
}

// Logo and name side by side: "(logo) Slack".
export function Source_tag({ source, size = 16 }: { source: task_source; size?: number }) {
  return (
    <span className="source_tag">
      <Brand_logo brand={source} size={size} />
      {BRANDS[source].label}
    </span>
  );
}
