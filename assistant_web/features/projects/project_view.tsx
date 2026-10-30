"use client";

import Link from "next/link";
import { Task_overview } from "@/features/tasks/task_overview";
import { Icon } from "@/shared/icons";
import type { project } from "@/shared/types";
import { Project_header } from "./project_header";
import { View_switch } from "./view_switch";

export function Project_view({ item }: { item: project }) {
  return (
    <>
      <Project_header
        item={item}
        section="Tasks"
        actions={
          <Link className="btn btn_secondary btn_sm" href={`/projects/${item.id}/sources`}>
            <Icon name="link" />
            Sources
          </Link>
        }
      />
      <View_switch project_id={item.id} />
      <div className="content">
        <Task_overview item={item} />
      </div>
    </>
  );
}
