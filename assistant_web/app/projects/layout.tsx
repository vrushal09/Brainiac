import { App_shell } from "@/features/shell/app_shell";
import { Projects_provider } from "@/features/shell/projects_context";

export default function Projects_layout({ children }: { children: React.ReactNode }) {
  return (
    <Projects_provider>
      <App_shell>{children}</App_shell>
    </Projects_provider>
  );
}
