"use client";

import { usePathname } from "next/navigation";
import { createContext, useContext, useEffect, useState } from "react";
import { store_get, store_set } from "@/shared/api_client";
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

  useEffect(() => set_collapsed(store_get(COLLAPSE_KEY) === "1"), []);

  const toggle_collapse = () => {
    set_collapsed(!collapsed);
    store_set(COLLAPSE_KEY, collapsed ? "0" : "1");
  };

  const current = projects.find((item) => item.id === project_id_of(pathname)) ?? null;
  const in_setup = Boolean(current && !current.setup_done && pathname === `/projects/${current.id}`);
  const bare = pathname === NEW_PATH || in_setup;

  if (!loaded && pathname.startsWith("/projects")) return <div className="bare" aria-busy="true" />;
  if (bare) return <>{children}</>;

  return (
    <Menu_context.Provider value={{ available: true, open: () => set_menu_open(true) }}>
      <div className={`frame with_side ${collapsed ? "collapsed" : ""}`}>
        {menu_open && <div className="side_scrim" onClick={() => set_menu_open(false)} />}
        <div className="side_slot">
          <Sidebar
            projects={projects}
            current={current}
            pathname={pathname}
            collapsed={collapsed}
            open={menu_open}
            on_toggle_collapse={toggle_collapse}
            on_navigate={() => set_menu_open(false)}
          />
        </div>
        <div className="frame_main">{children}</div>
      </div>
    </Menu_context.Provider>
  );
}
