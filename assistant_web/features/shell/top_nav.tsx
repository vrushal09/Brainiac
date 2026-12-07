import Link from "next/link";
import { Icon } from "@/shared/icons";

// Top-level places: Today (what needs you), Projects, and Tailscale Devices.
export function Top_nav({ active }: { active: "today" | "projects" | "devices" }) {
  return (
    <nav className="top_nav" aria-label="Main">
      <Link href="/" className={active === "today" ? "on" : ""} aria-current={active === "today" ? "page" : undefined}><Icon name="eye" />Today</Link>
      <Link href="/projects" className={active === "projects" ? "on" : ""} aria-current={active === "projects" ? "page" : undefined}><Icon name="folder" />Projects</Link>
      <Link href="/devices" className={active === "devices" ? "on" : ""} aria-current={active === "devices" ? "page" : undefined}><Icon name="devices" />Devices</Link>
    </nav>
  );
}
