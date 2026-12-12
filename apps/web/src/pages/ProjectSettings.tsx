import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { doc, updateDoc } from '@yg/localdb/client';
import { toast } from 'sonner';
import { PROVIDER_LABEL, type AgentRepo, type Team } from '@yg/domain';
import { ProjectRepos, saveRepoProjects } from '@/components/agents/ProjectRepos';
import { useAgentRepos } from '@/data/agents';
import { useWorkspace } from '@/data/workspace';
import { LogoField } from '@/components/ui/LogoField';
import { db } from '@/lib/local';
import { errorMessage } from '@/lib/api';
import { Button } from '@/components/ui/Button';
import { Field, inputCls } from '@/components/ui/misc';

export function ProjectSettingsPage() {
  const ws = useWorkspace();
  const { teamId = '' } = useParams();
  const project = ws.teamById.get(teamId);
  return project ? <Settings key={project.id} project={project} /> : null;
}

/** Which connected repositories coding agents use for this project. */
function Repositories({ project }: { project: Team }) {
  const ws = useWorkspace();
  const repos = useAgentRepos(ws);
  const [busy, setBusy] = useState(false);
  const toggle = (repo: AgentRepo) => {
    const has = repo.teamIds.includes(project.id);
    setBusy(true);
    saveRepoProjects(ws.workspace.id, repo, has ? repo.teamIds.filter((id) => id !== project.id) : [...repo.teamIds, project.id])
      .catch((e: unknown) => toast.error(errorMessage(e)))
      .finally(() => setBusy(false));
  };
  return (
    <section className="space-y-2">
      <h2 className="font-semibold">Repositories</h2>
      <p className="text-sm text-fg-muted">
        Ticked repositories belong to this project. One marked “Every project” isn’t tied to any project and can be used by all of them.
      </p>
      {!repos.loading && <ProjectRepos repos={repos.data} disabled={busy} checked={(r) => r.teamIds.includes(project.id)} onToggle={toggle} />}
    </section>
  );
}

/** The project's name, description and deletion. */
function Settings({ project }: { project: Team }) {
  const ws = useWorkspace();
  const navigate = useNavigate();
  const [name, setName] = useState(project.name);
  const [description, setDescription] = useState(project.description ?? '');
  const manage = ws.can('teams.manage');
  const unchanged = name.trim() === project.name && description.trim() === (project.description ?? '');
  const update = (changes: Record<string, unknown>) =>
    updateDoc(doc(db, `workspaces/${ws.workspace.id}/teams/${project.id}`), { ...changes, updatedAt: Date.now() });
  const save = () => update({ name: name.trim(), description: description.trim() })
    .then(() => toast.success('Project saved')).catch((e: unknown) => toast.error(errorMessage(e)));
  // Deleting archives: the project leaves every list, its issues stay in the database.
  const remove = () => {
    if (!confirm(`Delete ${project.name}? It disappears for everyone, together with its issues.`)) return;
    update({ archivedAt: Date.now() })
      .then(() => { toast.success('Project deleted'); void navigate(`/${ws.workspace.id}/projects`); })
      .catch((e: unknown) => toast.error(errorMessage(e)));
  };
  return (
    <div className="flex h-full flex-col">
      <header className="flex h-11 shrink-0 items-center border-b border-border px-4">
        <h1 className="font-semibold">Settings</h1>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto p-6">
        <div className="max-w-2xl space-y-8">
          <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); void save(); }}>
            {manage && <LogoField project={project} onChange={(icon) => void update({ icon }).then(() => toast.success('Logo saved')).catch((e: unknown) => toast.error(errorMessage(e)))} />}
            <Field label="Name"><input required maxLength={80} disabled={!manage} className={inputCls} value={name} onChange={(e) => setName(e.target.value)} /></Field>
            <Field label="Description"><textarea maxLength={500} disabled={!manage} className={`${inputCls} h-24 py-2`} value={description} onChange={(e) => setDescription(e.target.value)} /></Field>
            {manage && <div className="flex justify-end"><Button type="submit" variant="primary" disabled={!name.trim() || unchanged}>Save</Button></div>}
          </form>
          {ws.can('agents.manage') && <Repositories project={project} />}
          {manage && (
            <section className="flex items-center justify-between gap-4 rounded-lg border border-border p-4">
              <p className="text-sm text-fg-muted">
                {project.integration ? `Synced with ${PROVIDER_LABEL[project.integration.provider]}. Disconnect it in Settings → Integrations before deleting.` : 'Delete this project for everyone.'}
              </p>
              <Button variant="danger" disabled={!!project.integration} onClick={remove}>Delete project</Button>
            </section>
          )}
          <p className="text-xs text-fg-subtle">
            Roles, labels, workflow and integrations come from the workspace. Change them in <Link className="underline" to={`/${ws.workspace.id}/settings/members`}>workspace settings</Link>.
          </p>
        </div>
      </div>
    </div>
  );
}
