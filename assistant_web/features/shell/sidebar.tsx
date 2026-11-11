"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Icon, type icon_name } from "@/shared/icons";
import { Brand_link } from "@/shared/logo_mark";
import { Project_avatar } from "@/shared/project_avatar";
import type { project } from "@/shared/types";

type sidebar_props = {
  projects: project[];
  current: project;
  pathname: string;
  collapsed: boolean;
  open: boolean;
  on_toggle_collapse: () => void;
  on_navigate: () => void;
};

function Project_switcher({ projects, current, on_navigate }: Pick<sidebar_props, "projects" | "current" | "on_navigate">) {
  const router = useRouter();
  const [menu_open, set_menu_open] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menu_open) return;
    const close = (event: MouseEvent) => !root.current?.contains(event.target as Node) && set_menu_open(false);
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [menu_open]);

  const go = (href: string) => {
    set_menu_open(false);
    on_navigate();
    router.push(href);
  };

  return (
    <div className="switcher" ref={root}>
      <button className="switcher_btn" onClick={() => set_menu_open((value) => !value)} aria-haspopup="menu" aria-expanded={menu_open} title={current.name}>
        <Project_avatar name={current.name} logo={current.logo} size={32} />
        <span className="switcher_meta">
          <b>{current.name}</b>
          <span>Project</span>
        </span>
        <Icon name="chev_down" class_name="switcher_chev" />
      </button>
      {menu_open && (
        <div className="menu" role="menu">
          {projects.map((item) => (
            <button key={item.id} role="menuitem" className={`menu_item ${item.id === current.id ? "current" : ""}`} onClick={() => go(`/projects/${item.id}`)}>
              <Project_avatar name={item.name} logo={item.logo} size={24} />
              <span>{item.name}</span>
              {item.id === current.id && <Icon name="check" />}
            </button>
          ))}
          <div className="menu_sep" />
          <button role="menuitem" className="menu_item" onClick={() => go("/projects/new")}>
            <Icon name="plus" />
            New project
          </button>
        </div>
      )}
    </div>
  );
}

type side_link_props = { href: string; icon: icon_name; label: string; active: boolean; on_navigate: () => void };

function Side_link({ href, icon, label, active, on_navigate }: side_link_props) {
  return (
    <Link href={href} className={`side_link ${active ? "active" : ""}`} onClick={on_navigate} aria-current={active ? "page" : undefined} title={label}>
      <Icon name={icon} />
      <span className="side_label">{label}</span>
    </Link>
  );
}

// The local CI writes public/version.json on every build, so the number always matches what is running.
function Build_version() {
  const [info, set_info] = useState<{ version: string; commit: string } | null>(null);
  useEffect(() => {
    fetch("/version.json", { cache: "no-store" })
      .then((response) => (response.ok ? response.json() : null))
      .then(set_info)
      .catch(() => undefined);
  }, []);
  if (!info?.version) return null;
  return (
    <p className="build_version" title={`Build ${info.version} (${info.commit})`}>
      Build {info.version}
    </p>
  );
}

export function Sidebar({ projects, current, pathname, collapsed, open, on_toggle_collapse, on_navigate }: sidebar_props) {
  const base = `/projects/${current.id}`;

  return (
    <aside className={`sidebar ${open ? "open" : ""}`} aria-label="Main">
      <div className="side_brand">
        <Brand_link on_click={on_navigate} />
      </div>
      <div className="side_body">
        <Project_switcher projects={projects} current={current} on_navigate={on_navigate} />
        <nav className="side_group" aria-label="Project">
          <p className="eyebrow">Project</p>
          <Side_link href={base} icon="tasks" label="Tasks" active={pathname === base} on_navigate={on_navigate} />
          <Side_link href={`${base}/pulls`} icon="pull_request" label="Pull requests" active={pathname === `${base}/pulls`} on_navigate={on_navigate} />
          <Side_link href={`${base}/usage`} icon="usage" label="Usage" active={pathname === `${base}/usage`} on_navigate={on_navigate} />
        </nav>
        <nav className="side_group" aria-label="Manage">
          <p className="eyebrow">Manage</p>
          <Side_link href={`${base}/sources`} icon="link" label="Sources" active={pathname === `${base}/sources`} on_navigate={on_navigate} />
          <Side_link href={`${base}/build`} icon="settings" label="Build settings" active={pathname === `${base}/build`} on_navigate={on_navigate} />
          <Side_link href={`${base}/tests`} icon="ok" label="Tests and reports" active={pathname === `${base}/tests`} on_navigate={on_navigate} />
        </nav>
      </div>
      <div className="side_foot">
        <button className="side_link side_collapse" onClick={on_toggle_collapse} aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"} title={collapsed ? "Expand sidebar" : "Collapse sidebar"}>
          <Icon name={collapsed ? "chev_right2" : "chev_left2"} />
          <span className="side_label">Collapse</span>
        </button>
        <Build_version />
      </div>
    </aside>
  );
}
