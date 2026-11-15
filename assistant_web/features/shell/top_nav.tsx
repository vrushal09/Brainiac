import Link from "next/link";
import { Icon } from "@/shared/icons";

// The two top-level places: Today (what needs you) and Projects. Shown on both of those pages.
export function Top_nav({ active }: { active: "today" | "projects" }) {
  return (
    <nav className="top_nav" aria-label="Main">
      <Link href="/" className={active === "today" ? "on" : ""} aria-current={active === "today" ? "page" : undefined}><Icon name="eye" />Today</Link>
      <Link href="/projects" className={active === "projects" ? "on" : ""} aria-current={active === "projects" ? "page" : undefined}><Icon name="folder" />Projects</Link>
    </nav>
  );
}
