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
    set_notice("Claude filled in the commands. Read them, then press Save.");
  });

  const save = () => run("saving", async () => {
    const build = { guide, setup: to_lines(setup), services: to_lines(services), port: port.trim() || null };
    on_saved(await call_api<project>(`/api/projects?id=${item.id}`, "PATCH", { build }));
    set_notice("Saved. The next preview uses these. A preview already running needs Stop preview first.");
  });

  return (
    <>
      <Project_header item={item} section="Build settings" />
      <div className="content">
        <form className="stack" style={{ gap: 20, maxWidth: 760 }} onSubmit={(event) => { event.preventDefault(); void save(); }}>
          <p className="text_sm c_secondary">How Preview builds and runs this project. Leave the commands empty to let Assistant detect a Node web app by itself.</p>

          <div className="field">
            <label htmlFor="build_guide">Guide for Claude <span className="c_quaternary">(optional)</span></label>
            <div className="input_wrap">
              <textarea id="build_guide" className="el" rows={4} value={guide} placeholder="Describe how this project runs, in your own words. For example: the web app is in web/, and it needs the tracker adapter running beside it." onChange={(event) => set_guide(event.target.value)} />
            </div>
            <div className="row">
              <button type="button" className={`btn btn_secondary btn_sm ${busy === "asking" ? "loading" : ""}`} disabled={Boolean(busy)} onClick={() => void ask_claude()}>
                {busy === "asking" ? "Claude is reading the project" : "Fill in commands with Claude"}
              </button>
            </div>
          </div>

          <div className="field">
            <label htmlFor="build_setup">Install and build</label>
            <div className="input_wrap">
              <textarea id="build_setup" className="el" rows={4} value={setup} placeholder={"npm ci\ncd web && npm run build"} onChange={(event) => set_setup(event.target.value)} />
            </div>
            <p className="text_xs c_tertiary">One command per line, run in order from the repository root. Skipped when the commit and these settings have not changed.</p>
          </div>

          <div className="field">
            <label htmlFor="build_services">Services to keep running</label>
            <div className="input_wrap">
              <textarea id="build_services" className="el" rows={4} value={services} placeholder={"cd web && npx next start -p {port}\ncd tracker && npm start"} onChange={(event) => set_services(event.target.value)} />
            </div>
            <p className="text_xs c_tertiary">One per line. The first is the app you open: {"{port}"} and the PORT variable give it a free port. The others also run until you stop the preview.</p>
          </div>

          <div className="field">
            <label htmlFor="build_port">Fixed app port <span className="c_quaternary">(optional)</span></label>
            <div className="input_wrap">
              <input id="build_port" className="el" inputMode="numeric" value={port} placeholder="Only if the app cannot be told its port" onChange={(event) => set_port(event.target.value)} />
            </div>
            <p className="text_xs c_tertiary">With a fixed port, only one preview of this project can run at a time.</p>
          </div>

          {error && <div className="notice notice_error" role="alert"><Icon name="alert" /><div className="m">{error}</div></div>}
          {notice && <p className="text_xs c_tertiary" role="status">{notice}</p>}

          <div className="row">
            <button type="submit" className={`btn btn_primary btn_sm ${busy === "saving" ? "loading" : ""}`} disabled={Boolean(busy)}>Save</button>
          </div>
        </form>
      </div>
    </>
  );
}
