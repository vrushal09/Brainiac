"use client";

import { useEffect, useState } from "react";
import { Page_header } from "@/features/shell/page_header";
import { Bare_screen } from "@/shared/bare_screen";
import { Icon } from "@/shared/icons";
import { Project_avatar } from "@/shared/project_avatar";
import { Connect_panel } from "./connect_panel";
import { Create_steps } from "./create_steps";
import { Project_view } from "./project_view";
import { use_project } from "./use_project";

const ERROR_PARAM = "oauth_error";

// A failed sign-in comes back as ?oauth_error=...; show it once, then clean the address bar.
export function use_oauth_notice() {
  const [notice, set_notice] = useState("");
  useEffect(() => {
    const message = new URLSearchParams(window.location.search).get(ERROR_PARAM);
    if (!message) return;
    set_notice(message);
    window.history.replaceState(null, "", window.location.pathname);
  }, []);
  return { notice, clear: () => set_notice("") };
}

export function Oauth_notice({ message, on_dismiss }: { message: string; on_dismiss: () => void }) {
  if (!message) return null;
  return (
    <div className="notice notice_error" role="alert">
      <Icon name="alert" />
      <div className="m">{message}</div>
      <button className="icon_btn" style={{ width: 24, height: 24 }} onClick={on_dismiss} aria-label="Dismiss"><Icon name="x" /></button>
    </div>
  );
}

export function Project_page() {
  const { item, upsert, finish_setup, finishing, finish_error } = use_project();
  const { notice, clear } = use_oauth_notice();

  if (!item) {
    return (
      <>
        <Page_header title="Project not found" />
        <div className="content"><div className="notice notice_error" role="alert"><Icon name="alert" /><div className="m">This project does not exist any more.</div></div></div>
      </>
    );
  }

  // Screen 3 of the diary: the connect step, shown once, right after the project is created.
  if (!item.setup_done) {
    return (
      <Bare_screen>
        <div className="bare_inner">
          <Create_steps current={2} />
          <div className="row" style={{ flexWrap: "nowrap", gap: 14 }}>
            <Project_avatar name={item.name} logo={item.logo} size={52} />
            <div style={{ minWidth: 0 }}>
              <h1 className="bare_title" style={{ overflowWrap: "anywhere" }}>{item.name}</h1>
              {item.description ? <p className="bare_sub clamp_2">{item.description}</p> : <p className="bare_sub"><code>{item.folder_path}</code></p>}
            </div>
          </div>
          <div>
            <p className="task_title">Connect your sources</p>
            <p className="text_sm c_tertiary">Assistant reads them to find the tasks that are yours.</p>
          </div>
          <Oauth_notice message={notice} on_dismiss={clear} />
          {finish_error && <div className="notice notice_error" role="alert"><Icon name="alert" /><div className="m">{finish_error}</div></div>}
          <Connect_panel item={item} on_change={upsert} on_finish={finish_setup} finish_label="Show my tasks" busy={finishing} />
        </div>
      </Bare_screen>
    );
  }

  return (
    <>
      <Oauth_notice message={notice} on_dismiss={clear} />
      <Project_view item={item} />
    </>
  );
}
