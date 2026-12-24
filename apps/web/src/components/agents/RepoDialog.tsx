import { useState } from 'react';
import { Unplug } from 'lucide-react';
import { toast } from 'sonner';
import { agentRepoInputSchema, PREVIEW_TOKENS, type AgentRepo, type AgentRepoInput } from '@brainiac/domain';
import { useWorkspace } from '@/data/workspace';
import { agentCall } from '@/data/agents';
import { errorMessage } from '@/lib/api';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Field, inputCls } from '@/components/ui/misc';

/** How agents work with a project's repository: branches, commands, conventions. */
export function RepoDialog({ repo, onClose }: { repo: AgentRepo; onClose: () => void }) {
  const ws = useWorkspace();
  const [form, setForm] = useState<Required<AgentRepoInput>>(() => {
    const base = agentRepoInputSchema.parse({ name: repo.name, repoUrl: repo.repoUrl });
    return { ...base, ...repo } as Required<AgentRepoInput>;
  });
  const [busy, setBusy] = useState(false);
  const [keywords, setKeywords] = useState((repo.keywords ?? []).join(', '));
  const set = <K extends keyof AgentRepoInput>(k: K, v: AgentRepoInput[K]) => setForm((f) => ({ ...f, [k]: v }));
  const parsed = agentRepoInputSchema.safeParse(form);
  const problem = parsed.success ? null : parsed.error.issues[0];
  const remove = async () => {
    if (!confirm(`Remove ${repo.name} from this workspace? Every project that uses it must choose another.`)) return;
    try { await agentCall({ action: 'deleteRepo', workspaceId: ws.workspace.id, repoId: repo.id }); onClose(); } catch (e) { toast.error(errorMessage(e)); }
  };
  const submit = async () => {
    if (!parsed.success) return;
    setBusy(true);
    try {
      const fields = Object.fromEntries(
        Object.keys(agentRepoInputSchema.shape)
          .map((k) => [k, parsed.data[k as keyof typeof parsed.data]] as const)
          .filter(([, v]) => v !== undefined),
      );
      await agentCall({ action: 'updateRepo', workspaceId: ws.workspace.id, repoId: repo.id, patch: fields });
      onClose();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const area = 'field-sizing-content min-h-16 w-full rounded-md border border-border bg-bg p-2 text-sm outline-none focus:border-accent';
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={`Edit ${repo.name}`}>
      <form className="space-y-3 p-4" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Name"><input required className={inputCls} value={form.name} maxLength={80} onChange={(e) => set('name', e.target.value)} placeholder="LandBnk web" /></Field>
          <Field label="Repository URL"><input required className={inputCls} value={form.repoUrl} onChange={(e) => set('repoUrl', e.target.value.trim())} placeholder="https://github.com/org/repo" /></Field>
          <Field label="Default base branch"><input className={inputCls} value={form.defaultBranch} onChange={(e) => set('defaultBranch', e.target.value.trim())} /></Field>
          <Field label="Branch prefix" hint="Agent branches look like brainiac/eng-12-short-title."><input className={inputCls} value={form.branchPrefix} onChange={(e) => set('branchPrefix', e.target.value.trim())} /></Field>
          <Field label="Setup command" hint="Optional, e.g. npm install"><input className={inputCls} value={form.setupCommand} maxLength={500} onChange={(e) => set('setupCommand', e.target.value)} /></Field>
          <Field label="Test command" hint="Must pass before the PR is opened"><input className={inputCls} value={form.testCommand} maxLength={500} onChange={(e) => set('testCommand', e.target.value)} /></Field>
        </div>
        <Field label="What is in this repository" hint="Helps pick the right repository for a task, e.g. “Customer web app and sign-in pages”.">
          <input className={inputCls} value={form.description} maxLength={500} onChange={(e) => set('description', e.target.value)} />
        </Field>
        <Field label="Keywords" hint="Words tasks use for it, separated by commas, e.g. checkout, invoices.">
          <input className={inputCls} value={keywords} onChange={(e) => { setKeywords(e.target.value); set('keywords', e.target.value.split(',').map((k) => k.trim()).filter((k) => k.length >= 2).slice(0, 20)); }} />
        </Field>
        <Field label="Preview URL pattern" hint={<>Optional. Tokens: {PREVIEW_TOKENS.map((t) => `{${t}}`).join(', ')} — e.g. https://myapp--pr{'{pr}'}.web.app</>}>
          <input className={inputCls} value={form.previewUrlTemplate} onChange={(e) => set('previewUrlTemplate', e.target.value.trim())} />
        </Field>
        <Field label="Move the issue to this status when the PR is ready" hint="Matched by name. Empty = leave the status alone.">
          <input className={inputCls} value={form.reviewStatusName} maxLength={40} onChange={(e) => set('reviewStatusName', e.target.value)} />
        </Field>
        <Field label="Conventions for agents" hint="Included in every prompt for this repository: stack, commands, code style, what reviewers expect. Markdown.">
          <textarea className={area} value={form.instructions} maxLength={20000} onChange={(e) => set('instructions', e.target.value)} />
        </Field>
        {!ws.singleTeam && (
        <fieldset>
          <legend className="mb-1 text-sm font-medium text-fg-muted">Suggest for projects <span className="font-normal text-fg-subtle">(none = all)</span></legend>
          <div className="grid grid-cols-3 gap-1">
            {ws.teams.map((t) => (
              <label key={t.id} className="flex items-center gap-2 text-sm">
                <input type="checkbox" className="accent-[var(--brainiac-accent)]" checked={form.teamIds.includes(t.id)}
                  onChange={(e) => set('teamIds', e.target.checked ? [...form.teamIds, t.id] : form.teamIds.filter((x) => x !== t.id))} />{t.name}
              </label>
            ))}
          </div>
        </fieldset>
        )}
        {problem && (form.name || form.repoUrl) && <p className="text-xs text-danger">{problem.path.join('.')}: {problem.message}</p>}
        <div className="flex justify-end gap-2 border-t border-border pt-3">
          <Button variant="ghost" className="mr-auto" onClick={() => void remove()}><Unplug size={14} />Remove repository</Button>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={busy || !parsed.success}>Save</Button>
        </div>
      </form>
    </Dialog>
  );
}
