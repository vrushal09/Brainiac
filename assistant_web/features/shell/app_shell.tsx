"use client";

import { usePathname } from "next/navigation";
import { createContext, useContext, useEffect, useRef, useState } from "react";
import { store_get, store_set } from "@/shared/api_client";
import type { project } from "@/shared/types";
import { use_projects } from "./projects_context";
import { Sidebar } from "./sidebar";

const COLLAPSE_KEY = "assistant_sidebar";
const NEW_PATH = "/projects/new";
const PROJECT_PATH = /^\/projects\/([^/]+)/;

// Lets a page header open the sidebar drawer on small screens. `available` is false on screens with no sidebar.
type menu_state = { available: boolean; open: () => void };
const Menu_context = createContext<menu_state>({ available: false, open: () => undefined });
export const use_menu = () => useContext(Menu_context);

// Which project the address points at, if any. "new" is the create screen, not a project id.
function project_id_of(pathname: string): string | null {
  const id = PROJECT_PATH.exec(pathname)?.[1] ?? null;
  return id === "new" ? null : id;
}

export function App_shell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const { projects, loaded } = use_projects();
  const [collapsed, set_collapsed] = useState(false);
  const [menu_open, set_menu_open] = useState(false);
  const last_project = useRef<project | null>(null);

  useEffect(() => set_collapsed(store_get(COLLAPSE_KEY) === "1"), []);

  const toggle_collapse = () => {
    set_collapsed(!collapsed);
    store_set(COLLAPSE_KEY, collapsed ? "0" : "1");
  };

  const current = projects.find((item) => item.id === project_id_of(pathname)) ?? null;
  const first_run = pathname === "/projects" && projects.length === 0;
  const in_setup = Boolean(current && !current.setup_done && pathname === `/projects/${current.id}`);
  const bare = pathname === NEW_PATH || first_run || in_setup;

  // The sidebar belongs to a project. Leaving one slides it away still showing that project, instead of emptying first.
  if (current) last_project.current = current;
  const shown = current ?? last_project.current;
  const side_visible = Boolean(current);

  if (!loaded) return <div className="bare" aria-busy="true" />;
  if (bare) return <>{children}</>;

  return (
    <Menu_context.Provider value={{ available: side_visible, open: () => set_menu_open(true) }}>
      <div className={`frame ${side_visible ? "with_side" : ""} ${collapsed ? "collapsed" : ""}`}>
        {menu_open && side_visible && <div className="side_scrim" onClick={() => set_menu_open(false)} />}
        {/* Always mounted, so its width can animate open and shut. */}
        <div className="side_slot" aria-hidden={!side_visible} inert={!side_visible}>
          {shown && (
            <Sidebar
              projects={projects}
              current={shown}
              pathname={pathname}
              collapsed={collapsed}
              open={menu_open && side_visible}
              on_toggle_collapse={toggle_collapse}
              on_navigate={() => set_menu_open(false)}
            />
          )}
        </div>
        <div className="frame_main">{children}</div>
      </div>
    </Menu_context.Provider>
  );
}
