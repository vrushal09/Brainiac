"use client";

import { useState } from "react";
import { PROJECT_DESCRIPTION_MAX, PROJECT_NAME_MAX } from "@/config/constants";
import { call_api } from "@/shared/api_client";
import { Icon } from "@/shared/icons";
import type { project } from "@/shared/types";
import { Logo_picker } from "./logo_picker";

type edit_dialog_props = { item: project; on_saved: (item: project) => void; on_close: () => void };

// Name, description and logo of a project in one place.
export function Edit_dialog({ item, on_saved, on_close }: edit_dialog_props) {
  const [name, set_name] = useState(item.name);
  const [description, set_description] = useState(item.description ?? "");
  const [logo, set_logo] = useState<string | null>(item.logo ?? null);
  const [busy, set_busy] = useState(false);
  const [error, set_error] = useState("");

  const save = async () => {
    set_busy(true);
    try {
      on_saved(await call_api<project>(`/api/projects?id=${item.id}`, "PATCH", { name, description, logo }));
    } catch (failure) {
      set_error((failure as Error).message);
      set_busy(false);
    }
  };

  return (
    <div className="overlay" role="dialog" aria-modal="true" aria-labelledby="edit_title" onKeyDown={(event) => event.key === "Escape" && on_close()}>
      <form className="dialog" onSubmit={(event) => { event.preventDefault(); if (name.trim() && !busy) void save(); }}>
        <div className="row" style={{ justifyContent: "space-between" }}>
          <h3 id="edit_title">Edit project</h3>
          <button type="button" className="icon_btn" onClick={on_close} aria-label="Close"><Icon name="x" /></button>
        </div>
        <Logo_picker name={name} logo={logo} on_change={set_logo} />
        <div className="field">
          <label htmlFor="edit_name">Name</label>
          <div className="input_wrap">
            <input id="edit_name" className="el" value={name} maxLength={PROJECT_NAME_MAX} autoFocus onChange={(event) => set_name(event.target.value)} />
          </div>
        </div>
        <div className="field">
          <label htmlFor="edit_description">Description</label>
          <div className="input_wrap">
            <textarea id="edit_description" className="el" value={description} maxLength={PROJECT_DESCRIPTION_MAX} onChange={(event) => set_description(event.target.value)} />
          </div>
        </div>
        {error && <div className="notice notice_error" role="alert"><Icon name="alert" /><div className="m">{error}</div></div>}
        <button type="submit" className={`btn btn_primary btn_lg ${busy ? "loading" : ""}`} disabled={busy || !name.trim()}>Save</button>
      </form>
    </div>
  );
}
