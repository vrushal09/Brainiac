"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Icon } from "@/shared/icons";

// Screen 6 of the diary: the task | usage switch, docked as underline tabs under the header.
export function View_switch({ project_id }: { project_id: string }) {
  const pathname = usePathname();
  const base = `/projects/${project_id}`;
  const on_usage = pathname === `${base}/usage`;
  const on_tasks = pathname === base;

  return (
    <nav className="subnav" aria-label="Project view">
      <Link href={base} className={on_tasks ? "active" : ""} aria-current={on_tasks ? "page" : undefined}>
        <Icon name="tasks" />
        Tasks
      </Link>
      <Link href={`${base}/usage`} className={on_usage ? "active" : ""} aria-current={on_usage ? "page" : undefined}>
        <Icon name="usage" />
        Usage
      </Link>
    </nav>
  );
}
