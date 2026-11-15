"use client";

import { useState } from "react";
import { Page_header } from "@/features/shell/page_header";
import { Project_header } from "@/features/projects/project_header";
import { use_project } from "@/features/projects/use_project";
import { call_api } from "@/shared/api_client";
import { Icon } from "@/shared/icons";
import type { build_settings, project } from "@/shared/types";

const to_lines = (text: string) => text.split("\n").map((line) => line.trim()).filter(Boolean);

// How Preview builds and runs this project. Claude can suggest the commands from your guide, but only what you save is run.
export function Build_page() {
  const { item, upsert } = use_project();
  if (!item) return <Page_header title="Project not found" />;
  return <Build_form key={item.id} item={item} on_saved={upsert} />;
}

function Build_form({ item, on_saved }: { item: project; on_saved: (item: project) => void }) {
  const [guide, set_guide] = useState(item.build?.guide ?? "");
  const [setup, set_setup] = useState(item.build?.setup.join("\n") ?? "");
  const [services, set_services] = useState(item.build?.services.join("\n") ?? "");
  const [port, set_port] = useState(item.build?.port ? String(item.build.port) : "");
  const [busy, set_busy] = useState<"" | "asking" | "saving">("");
  const [error, set_error] = useState("");
  const [notice, set_notice] = useState("");

  const run = async (kind: "asking" | "saving", work: () => Promise<void>) => {
    set_busy(kind);
    set_error("");
    set_notice("");
    try {
      await work();
    } catch (failure) {
      set_error((failure as Error).message);
    } finally {
      set_busy("");
    }
  };

  const ask_claude = () => run("asking", async () => {
    const suggested = await call_api<build_settings>("/api/projects/build_suggestion", "POST", { project_id: item.id, guide });
    set_setup(suggested.setup.join("\n"));
    set_services(suggested.services.join("\n"));
    set_port(suggested.port ? String(suggested.port) : "");
    set_notice("Filled in. Read it, then Save.");
  });

  const save = () => run("saving", async () => {
    const build = { guide, setup: to_lines(setup), services: to_lines(services), port: port.trim() || null };
    on_saved(await call_api<project>(`/api/projects?id=${item.id}`, "PATCH", { build }));
    set_notice("Saved.");
  });

  const has_commands = Boolean(setup.trim() || services.trim() || port.trim());

  return (
    <>
      <Project_header item={item} section="Advanced setup" />
      <div className="content">
        <form className="stack" style={{ gap: 20, maxWidth: 640 }} onSubmit={(event) => { event.preventDefault(); void save(); }}>
          <div className="field">
            <label htmlFor="build_guide">How does this project run?</label>
            <div className="input_wrap">
              <textarea id="build_guide" className="el" rows={3} value={guide} placeholder="In your own words. For example: the web app is in web/." onChange={(event) => set_guide(event.target.value)} />
            </div>
          </div>

          <details className="more" open={has_commands}>
            <summary>Commands</summary>
            <div className="stack" style={{ gap: 16, paddingTop: 12 }}>
              <div className="field">
                <label htmlFor="build_setup">Install and build</label>
                <div className="input_wrap">
                  <textarea id="build_setup" className="el" rows={3} value={setup} placeholder={"npm ci\nnpm run build"} onChange={(event) => set_setup(event.target.value)} />
                </div>
              </div>
              <div className="field">
                <label htmlFor="build_services">Keep running</label>
                <div className="input_wrap">
                  <textarea id="build_services" className="el" rows={3} value={services} placeholder={"npx next start -p {port}"} onChange={(event) => set_services(event.target.value)} />
                </div>
              </div>
              <div className="field">
                <label htmlFor="build_port">Fixed port</label>
                <div className="input_wrap">
                  <input id="build_port" className="el" inputMode="numeric" value={port} placeholder="Optional" onChange={(event) => set_port(event.target.value)} />
                </div>
              </div>
            </div>
          </details>

          {error && <div className="notice notice_error" role="alert"><Icon name="alert" /><div className="m">{error}</div></div>}
          {notice && <p className="text_xs c_tertiary" role="status">{notice}</p>}

          <div className="row">
            <button type="submit" className={`btn btn_primary btn_md ${busy === "saving" ? "loading" : ""}`} disabled={Boolean(busy)}>Save</button>
            <button type="button" className={`btn btn_secondary btn_md ${busy === "asking" ? "loading" : ""}`} disabled={Boolean(busy)} onClick={() => void ask_claude()}>
              {busy === "asking" ? "Claude is reading" : "Let Claude fill it in"}
            </button>
          </div>
        </form>
      </div>
    </>
  );
}
