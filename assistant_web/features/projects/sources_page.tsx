"use client";

import { useRouter } from "next/navigation";
import { Icon } from "@/shared/icons";
import { Page_header } from "@/features/shell/page_header";
import { Connect_panel } from "./connect_panel";
import { Oauth_notice, use_oauth_notice } from "./project_page";
import { Project_header } from "./project_header";
import { use_project } from "./use_project";

// Same connect step as setup, reachable any time from the sidebar.
export function Sources_page() {
  const router = useRouter();
  const { item, upsert } = use_project();
  const { notice, clear } = use_oauth_notice();

  if (!item) {
    return (
      <>
        <Page_header title="Project not found" />
        <div className="content"><div className="notice notice_error" role="alert"><Icon name="alert" /><div className="m">This project does not exist any more.</div></div></div>
      </>
    );
  }

  return (
    <>
      <Project_header item={item} section="Sources" />
      <div className="content">
        <Oauth_notice message={notice} on_dismiss={clear} />
        <section className="panel" style={{ maxWidth: 640 }}>
          <div className="panel_head">
            <div>
              <h2 className="panel_title">Connected sources</h2>
              <p className="panel_desc">Tasks are collected from these. Disconnect one and its tasks stop updating.</p>
            </div>
          </div>
          <div className="panel_body">
            <Connect_panel item={item} on_change={upsert} on_finish={() => router.push(`/projects/${item.id}`)} finish_label="Back to tasks" />
          </div>
        </section>
      </div>
    </>
  );
}
