"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { use_projects } from "@/features/shell/projects_context";
import { call_api } from "@/shared/api_client";
import { Bare_screen } from "@/shared/bare_screen";
import { Icon } from "@/shared/icons";
import type { project } from "@/shared/types";
import { PROJECT_DESCRIPTION_MAX, PROJECT_NAME_MAX } from "@/config/constants";
import { Create_steps } from "./create_steps";
import { Logo_picker } from "./logo_picker";

const folder_label = (folder_path: string) => folder_path.split(/[\\/]/).filter(Boolean).pop() ?? folder_path;

// Screen 2 of the diary: name, description, choose folder, continue. Connecting sources is the next screen.
export function New_project_page() {
  const router = useRouter();
  const { projects, upsert } = use_projects();
  const [name, set_name] = useState("");
  const [description, set_description] = useState("");
  const [logo, set_logo] = useState<string | null>(null);
  const [folder_path, set_folder_path] = useState("");
  const [busy, set_busy] = useState(false);
  const [picking, set_picking] = useState(false);
  const [error, set_error] = useState("");

  const choose_folder = async () => {
    set_error("");
    set_picking(true);
    try {
      const picked = await call_api<{ folder_path: string | null }>("/api/pick_folder", "POST");
      if (!picked.folder_path) return;
      set_folder_path(picked.folder_path);
      if (!name.trim()) set_name(folder_label(picked.folder_path)); // sensible default, still editable
    } catch (failure) {
      set_error((failure as Error).message);
    } finally {
      set_picking(false);
    }
  };

  const submit = async () => {
    set_busy(true);
    set_error("");
    try {
      const created = await call_api<project>("/api/projects", "POST", { name, description, folder_path, logo });
      upsert(created);
      router.push(`/projects/${created.id}`);
    } catch (failure) {
      set_error((failure as Error).message);
      set_busy(false);
    }
  };

  return (
    <Bare_screen>
      <form className="bare_inner" onSubmit={(event) => { event.preventDefault(); if (!busy && name.trim() && folder_path) void submit(); }}>
        <Create_steps current={1} />
        <div>
          <h1 className="bare_title">Create a project</h1>
          <p className="bare_sub">A project is one folder of code. Assistant gathers its tasks in one place.</p>
        </div>

        <div className="field">
          <label htmlFor="project_name">Name</label>
          <div className="input_wrap">
            <input id="project_name" className="el" value={name} maxLength={PROJECT_NAME_MAX} autoFocus placeholder="My project" onChange={(event) => set_name(event.target.value)} />
          </div>
        </div>

        <div className="field">
          <label>Logo <span className="c_quaternary">(optional)</span></label>
          <Logo_picker name={name} logo={logo} on_change={set_logo} />
        </div>

        <div className="field">
          <label htmlFor="project_description">Description <span className="c_quaternary">(optional)</span></label>
          <div className="input_wrap">
            <textarea id="project_description" className="el" value={description} maxLength={PROJECT_DESCRIPTION_MAX} placeholder="What is this project about?" onChange={(event) => set_description(event.target.value)} />
          </div>
        </div>

        <div className="field">
          <label htmlFor="project_folder">Folder (on connected Build device)</label>
          <div className={`folder_pick ${folder_path ? "picked" : ""}`}>
            <span className="icon_tile"><Icon name={folder_path ? "check" : "folder"} /></span>
            <div className="path" style={{ flex: 1 }}>
              <input
                id="project_folder"
                className="el"
                style={{ width: "100%", border: "none", background: "transparent", padding: 0, outline: "none" }}
                value={folder_path}
                placeholder="Type folder path or click Choose folder"
                onChange={(event) => {
                  const val = event.target.value;
                  set_folder_path(val);
                  if (!name.trim() && val.trim()) set_name(folder_label(val.trim()));
                }}
              />
            </div>
            <button type="button" className={`btn btn_secondary btn_sm ${picking ? "loading" : ""}`} disabled={picking} onClick={choose_folder}>
              {folder_path ? "Change" : "Choose folder"}
            </button>
          </div>
        </div>

        {error && <div className="notice notice_error" role="alert"><Icon name="alert" /><div className="m">{error}</div></div>}

        <div className="row" style={{ justifyContent: "space-between" }}>
          {projects.length > 0 ? <Link className="btn btn_tertiary btn_lg" href="/projects">Cancel</Link> : <span />}
          <button type="submit" className={`btn btn_accent btn_lg ${busy ? "loading" : ""}`} disabled={busy || !name.trim() || !folder_path}>
            Continue
            {!busy && <Icon name="arrow_right" />}
          </button>
        </div>
      </form>
    </Bare_screen>
  );
}
