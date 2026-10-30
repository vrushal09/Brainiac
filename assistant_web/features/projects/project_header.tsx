"use client";

import { Page_header } from "@/features/shell/page_header";
import { Project_avatar } from "@/shared/project_avatar";
import type { project } from "@/shared/types";

type project_header_props = { item: project; section: string; actions?: React.ReactNode };

// Top bar of every project screen, in one row: back to all projects, logo, name, the section, and where the project lives on disk.
export function Project_header({ item, section, actions }: project_header_props) {
  return (
    <Page_header
      title={item.name}
      back={{ href: "/projects", label: "All projects" }}
      leading={<Project_avatar name={item.name} logo={item.logo} size={28} />}
      crumb={section}
      meta={<code title={item.folder_path}>{item.folder_path}</code>}
      actions={actions}
    />
  );
}
