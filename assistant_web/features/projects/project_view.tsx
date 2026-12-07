"use client";

import { Task_overview } from "@/features/tasks/task_overview";
import type { project } from "@/shared/types";
import { Project_header } from "./project_header";

export function Project_view({ item }: { item: project }) {
  return (
    <>
      <Project_header item={item} section="Tasks" />
      <div className="content">
        <Task_overview item={item} />
      </div>
    </>
  );
}
