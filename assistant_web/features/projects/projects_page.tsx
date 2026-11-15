"use client";

import Link from "next/link";
import { useState } from "react";
import { Page_header } from "@/features/shell/page_header";
import { use_projects } from "@/features/shell/projects_context";
import { Icon } from "@/shared/icons";
import { Brand_link, Logo_mark } from "@/shared/logo_mark";
import { Tile_pattern } from "@/shared/tile_pattern";
import { Project_avatar } from "@/shared/project_avatar";
import { Theme_toggle } from "@/shared/theme_toggle";
import type { project, task_source } from "@/shared/types";
import { Source_tag } from "@/shared/sources";
import { Top_nav } from "@/features/shell/top_nav";
import { Edit_dialog } from "./edit_dialog";

type project_row_props = { item: project; on_edit: () => void; on_delete: () => void };

function Project_row({ item, on_edit, on_delete }: project_row_props) {
  const [confirming, set_confirming] = useState(false);
  const sources: task_source[] = [item.slack && "slack", item.plane && "plane"].filter(Boolean) as task_source[];

  return (
    <div className="project_row">
      <Project_avatar name={item.name} logo={item.logo} size={36} />
      <div className="t">
        <Link className="task_title row_link" href={`/projects/${item.id}`}>{item.name}</Link>
        <p className="text_xs c_tertiary clamp_2" style={{ overflowWrap: "anywhere" }}>{item.description || item.folder_path}</p>
      </div>
      <div className="sources">
        {(sources.length ? sources : (["sessions"] as task_source[])).map((source) => <Source_tag key={source} source={source} />)}
      </div>
      <div className="row_actions">
        {confirming ? (
          <>
            <button className="btn btn_destructive btn_sm" onClick={on_delete}>Delete</button>
            <button className="btn btn_tertiary btn_sm" onClick={() => set_confirming(false)}>Cancel</button>
          </>
        ) : (
          <>
            <button className="icon_btn" onClick={on_edit} aria-label={`Edit ${item.name}`}><Icon name="edit" /></button>
            <button className="icon_btn" onClick={() => set_confirming(true)} aria-label={`Delete ${item.name}`}><Icon name="trash" /></button>
          </>
        )}
      </div>
    </div>
  );
}

// Screen 1 of the diary: nothing yet, so the whole stage is the pattern with one way forward.
function First_run() {
  return (
    <main className="bare">
      <div className="empty_stage">
        <Tile_pattern />
        <div className="bare_tools"><Theme_toggle /></div>
        <div className="empty_card">
          <Logo_mark />
          <div>
            <h1>No projects yet</h1>
            <p className="text_sm c_tertiary" style={{ marginTop: 6 }}>Create one to see every task you own across Slack, Plane and your coding sessions.</p>
          </div>
          <Link className="btn btn_accent btn_lg" href="/projects/new">
            <Icon name="plus" />
            Create project
          </Link>
        </div>
      </div>
    </main>
  );
}

export function Projects_page() {
  const { projects, error, upsert, remove } = use_projects();
  const [editing, set_editing] = useState<project | null>(null);

  if (!error && projects.length === 0) return <First_run />;

  return (
    <>
      <Page_header
        title="Projects"
        leading={<Brand_link />}
        meta={`${projects.length} ${projects.length === 1 ? "project" : "projects"}`}
        actions={
          <>
            <Top_nav active="projects" />
            <Link className="btn btn_primary btn_sm" href="/projects/new">
              <Icon name="plus" />
              New project
            </Link>
          </>
        }
      />
      <div className="content content_wide">
        {error ? (
          <div className="notice notice_error" role="alert"><Icon name="alert" /><div className="m">{error}</div></div>
        ) : (
          <section className="panel divide">
            {projects.map((item) => (
              <Project_row key={item.id} item={item} on_edit={() => set_editing(item)} on_delete={() => void remove(item.id)} />
            ))}
          </section>
        )}
      </div>
      {editing && (
        <Edit_dialog
          item={editing}
          on_saved={(changed) => { upsert(changed); set_editing(null); }}
          on_close={() => set_editing(null)}
        />
      )}
    </>
  );
}
