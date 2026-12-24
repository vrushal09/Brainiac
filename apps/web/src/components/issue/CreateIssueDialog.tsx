import { useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useMatch, useNavigate } from 'react-router';
import { toast } from 'sonner';
import { Paperclip, Sparkles, TriangleAlert, UserRound, X } from 'lucide-react';
import { MAX_ATTACHMENT_BYTES, MAX_ISSUE_ATTACHMENTS, PRIORITY_LABEL, buildImprovePrompt, buildLabelPrompt, parseImproved, parseLabelIds, projectRepo, type Priority } from '@brainiac/domain';
import { useWorkspace } from '@/data/workspace';
import { createIssue } from '@/data/issues';
import { useAgentRepos } from '@/data/agents';
import { useRepoAccess } from '@/data/repo-access';
import { clearDraft, loadDraft, saveDraft } from '@/data/drafts';
import { api, errorMessage } from '@/lib/api';
import { uploadFile } from '@/lib/local';
import { desktop } from '@/lib/desktop';
import { cn, modKey, pastedFiles } from '@/lib/utils';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { useUi } from '@/stores/ui';
import { Dialog } from '../ui/Dialog';
import { Button } from '../ui/Button';
import { Picker } from '../ui/Picker';
import { LabelDot, PriorityIcon, StatusIcon } from '../ui/icons';
import { Avatar } from '../ui/Avatar';
import { PRIORITY_ORDER } from './properties';

export function CreateIssueDialog() {
  const ws = useWorkspace();
  const navigate = useNavigate();
  const { createOpen, createDefaults, closeCreate } = useUi();
  // The project you are looking at: its own pages, or the one named in the address.
  const inRoute = useMatch('/:workspaceId/team/:teamId/*')?.params.teamId;
  const inQuery = new URLSearchParams(useLocation().search).get('project') ?? undefined;
  const here = inRoute ?? inQuery;
  const writableTeams = useMemo(
    () => ws.teams.filter((t) => ws.can('issues.create') && (ws.isAdmin || ws.me.teamIds.includes(t.id) || (ws.me.role === 'member' && !t.private))),
    [ws],
  );
  const [teamId, setTeamId] = useState('');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [statusId, setStatusId] = useState<string | undefined>();
  const [priority, setPriority] = useState<Priority>(0);
  const [assigneeIds, setAssignees] = useState<string[]>([]);
  const [labelIds, setLabels] = useState<string[]>([]);
  const [projectId, setProject] = useState<string | null>(null);
  const [dueDate, setDue] = useState<string | null>(null);
  const [createMore, setCreateMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [improving, setImproving] = useState(false);
  const [warnOpen, setWarnOpen] = useState(false);
  const [preview, setPreview] = useState(false);
  const [files, setFiles] = useState<File[]>([]);
  const titleRef = useRef<HTMLInputElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  /** The draft the fields belong to. State, not a ref, so it changes together with them. */
  const [owner, setOwner] = useState('');
  const draftKey = (team: string) => `brainiac.draft.${ws.workspace.id}.${team}.${createDefaults.parentId ?? ''}`;

  /** Fills the fields from the project's draft, or empties them. What the button asked for wins over the draft. */
  const fill = (team: string) => {
    const draft = loadDraft(draftKey(team));
    setTeamId(team);
    setStatusId(createDefaults.statusId ?? draft?.statusId);
    setPriority(createDefaults.priority ?? draft?.priority ?? 0);
    setAssignees(createDefaults.assigneeIds ?? draft?.assigneeIds ?? []);
    setLabels(draft?.labelIds ?? []);
    setDue(draft?.dueDate ?? null);
    setTitle(draft?.title ?? '');
    setDescription(draft?.description ?? '');
    setFiles(draft?.files ?? []);
    setOwner(draftKey(team));
  };

  useEffect(() => {
    if (!createOpen) return;
    fill(createDefaults.teamId ?? (writableTeams.find((x) => x.id === here) ?? writableTeams.find((x) => ws.me.teamIds.includes(x.id)) ?? writableTeams[0])?.id ?? '');
    setProject(createDefaults.projectId ?? null);
    setWarnOpen(false);
    setPreview(false);
    // Only when the dialog opens: live workspace updates must not undo what was typed or picked.
  }, [createOpen, createDefaults]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (createOpen && owner) saveDraft(owner, { title, description, statusId, priority, assigneeIds, labelIds, dueDate }, files);
  }, [createOpen, owner, title, description, statusId, priority, assigneeIds, labelIds, dueDate, files]);

  /** Another project: its own draft, or else what was just typed moves there. */
  const changeProject = (team: string) => {
    if (loadDraft(draftKey(team))) return fill(team);
    clearDraft(owner);
    setTeamId(team);
    setStatusId(undefined);
    setLabels([]);
    setOwner(draftKey(team));
  };

  const repo = projectRepo(useAgentRepos(ws).data, teamId);
  const { login, of } = useRepoAccess(ws.workspace.id, repo ? [repo.repoUrl] : []);
  const readOnly = !!login && !!repo && (of(repo.repoUrl) === 'read' || of(repo.repoUrl) === 'none');

  const statuses = ws.statusesByTeam.get(teamId) ?? [];
  const status = (statusId && ws.statusById.get(statusId)) || statuses.find((s) => s.category === 'unstarted') || statuses[0];

  const teamLabels = ws.labels.filter((l) => !l.teamId || l.teamId === teamId);

  /** Labels left empty are picked by reading the task. Never blocks creating: any failure means no labels. */
  const autoLabels = async (): Promise<string[]> => {
    if (!desktop || !teamLabels.length) return [];
    try {
      return parseLabelIds(await desktop.complete(buildLabelPrompt(title, description, teamLabels)), teamLabels);
    } catch {
      return [];
    }
  };

  const improve = async () => {
    if (!desktop || improving || (!title.trim() && !description.trim())) return;
    setImproving(true);
    try {
      const next = parseImproved(await desktop.complete(buildImprovePrompt(title, description)));
      if (!next) throw new Error('The answer could not be read');
      setTitle(next.title);
      if (description.trim()) setDescription(next.description);
      toast.success('Text improved. Read it once before assigning.');
    } catch (e) {
      toast.error(`Couldn't improve the text: ${errorMessage(e)}`);
    } finally {
      setImproving(false);
    }
  };

  const addFiles = (picked: File[]) => {
    const ok = picked.filter((f) => {
      if (f.size === 0 || f.size > MAX_ATTACHMENT_BYTES) { toast.error(`${f.name}: files must be under 25 MB`); return false; }
      return true;
    });
    if (files.length + ok.length > MAX_ISSUE_ATTACHMENTS) toast.error(`An issue can have up to ${MAX_ISSUE_ATTACHMENTS} attachments`);
    setFiles((cur) => [...cur, ...ok].slice(0, MAX_ISSUE_ATTACHMENTS));
  };

  const submit = async () => {
    if (!title.trim() || !teamId || busy || improving || readOnly) return;
    setBusy(true);
    try {
      const chosenLabels = labelIds.length ? labelIds : await autoLabels();
      const issue = await createIssue(ws, {
        teamId, title, description, statusId: status?.id, priority, assigneeIds, labelIds: chosenLabels, projectId, dueDate,
        parentId: createDefaults.parentId ?? null,
      });
      // The issue must exist before files can be attached; a failed upload never undoes the issue.
      const failed: string[] = [];
      for (const file of files) {
        try {
          const slot = await api.createAttachmentUpload({ workspaceId: ws.workspace.id, issueId: issue.id, name: file.name, size: file.size });
          await uploadFile(slot.path, file);
        } catch (e) {
          failed.push(`${file.name}: ${errorMessage(e)}`);
        }
      }
      if (failed.length) toast.error(`Created ${issue.identifier}, but some files weren't attached. Add them on the issue. ${failed.join('; ')}`);
      toast.success(`Created ${issue.identifier}`, {
        action: { label: 'Open', onClick: () => navigate(`/${ws.workspace.id}/issue/${issue.identifier}`) },
      });
      clearDraft(owner);
      if (createMore) {
        setTitle('');
        setDescription('');
        setFiles([]);
        titleRef.current?.focus();
      } else {
        setOwner('');
        closeCreate();
      }
    } catch (e) {
      toast.error(`Couldn't create issue: ${errorMessage(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const chip = 'inline-flex h-7 items-center gap-1.5 rounded-md border border-border px-2 text-sm text-fg-muted hover:bg-hover hover:text-fg';
  const team = ws.teamById.get(teamId);
  return (
    <Dialog open={createOpen} onOpenChange={(o) => !o && closeCreate()} title="New issue" hideTitle className="inset-y-0! my-auto h-fit max-h-[90dvh]! max-w-[860px]!">
      <form
        onSubmit={(e) => { e.preventDefault(); void submit(); }}
        onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void submit(); } }}
        onPaste={(e) => {
          // Copied files and screenshots become attachments; text pastes are left alone.
          const pasted = pastedFiles(e.clipboardData);
          if (!pasted.length) return;
          e.preventDefault();
          if (!busy) addFiles(pasted);
        }}
        className="flex flex-col"
      >
        <div className="flex items-center gap-2 px-4 pt-3 text-sm text-fg-muted">
          {!ws.singleTeam && (<>
          <Picker
            placeholder="Project…"
            value={teamId}
            onChange={changeProject}
            options={writableTeams.map((t) => ({ value: t.id, label: t.name, icon: <span className="font-mono text-xs">{t.key}</span> }))}
            trigger={<button type="button" className="rounded-md border border-border px-2 py-0.5 font-medium hover:bg-hover">{team?.name ?? 'Project'}</button>}
          />
          <span>›</span>
          </>)}
          <span>New issue</span>
        </div>
        <input
          ref={titleRef}
          autoFocus
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="Issue title"
          aria-label="Issue title"
          maxLength={255}
          className="mx-4 mt-3 bg-transparent text-xl font-semibold outline-none placeholder:text-fg-subtle"
        />
        <div className="mx-4 mt-2 flex items-center gap-1 text-xs" role="tablist" aria-label="Description mode">
          {(['write', 'preview'] as const).map((m) => (
            <button key={m} type="button" role="tab" aria-selected={preview === (m === 'preview')} onClick={() => setPreview(m === 'preview')}
              className={cn('rounded-md px-2 py-0.5 capitalize', preview === (m === 'preview') ? 'bg-hover font-medium text-fg' : 'text-fg-muted hover:text-fg')}>{m}</button>
          ))}
        </div>
        {preview ? (
          <div className="prose-brainiac mx-4 mt-2 min-h-[16rem] overflow-y-auto">
            {description.trim()
              ? <Markdown remarkPlugins={[remarkGfm]} components={{ img: (p) => <span className="text-fg-subtle">[image: {p.alt || 'attachment'}]</span> }}>{description}</Markdown>
              : <p className="text-fg-subtle">Nothing to preview</p>}
          </div>
        ) : (
          <textarea
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Add description… (Markdown supported, paste images to attach them)"
            aria-label="Description"
            rows={12}
            className="mx-4 mt-2 min-h-[16rem] resize-none bg-transparent text-base outline-none placeholder:text-fg-subtle"
          />
        )}
        {desktop && (title.trim() || description.trim()) && (
          <div className="relative mx-4 mt-1 flex items-center gap-1.5">
            <button type="button" onClick={() => void improve()} disabled={improving} className={`${chip} text-accent-text`}>
              <Sparkles size={14} />{improving ? 'Improving…' : 'Improve it'}
            </button>
            <button type="button" onClick={() => setWarnOpen((o) => !o)} aria-label="About improving" aria-expanded={warnOpen} className="rounded-md p-1 text-warning hover:bg-hover">
              <TriangleAlert size={15} />
            </button>
            {warnOpen && (
              <p role="tooltip" className="absolute left-0 top-9 z-10 w-72 rounded-md border border-border bg-elevated p-2.5 text-xs text-fg shadow-lg">
                Read the improved text once, carefully, before assigning. It is rewritten by an AI agent, so it can drift from what you meant.
              </p>
            )}
          </div>
        )}
        <div className="flex flex-wrap gap-1.5 px-4 py-3">
          <Picker
            placeholder="Status…"
            value={status?.id ?? null}
            onChange={setStatusId}
            options={statuses.map((s) => ({ value: s.id, label: s.name, icon: <StatusIcon category={s.category} color={s.color} /> }))}
            trigger={<button type="button" className={chip}>{status && <StatusIcon category={status.category} color={status.color} />}{status?.name ?? 'Status'}</button>}
          />
          <Picker
            placeholder="Priority…"
            value={String(priority)}
            onChange={(v) => setPriority(Number(v) as Priority)}
            options={PRIORITY_ORDER.map((p) => ({ value: String(p), label: PRIORITY_LABEL[p], icon: <PriorityIcon priority={p} /> }))}
            trigger={<button type="button" className={chip}><PriorityIcon priority={priority} />{PRIORITY_LABEL[priority]}</button>}
          />
          <Picker
            multi
            placeholder="Assignees…"
            value={assigneeIds}
            onChange={(v) => setAssignees((a) => (a.includes(v) ? a.filter((x) => x !== v) : [...a, v].slice(0, 10)))}
            options={ws.members.map((m) => ({ value: m.userId, label: m.displayName, keywords: [m.email], icon: <Avatar id={m.userId} name={m.displayName} photoURL={m.photoURL} /> }))}
            trigger={<button type="button" className={chip}><UserRound size={14} className="shrink-0" /><span className="max-w-48 truncate">{assigneeIds.length ? assigneeIds.map((id) => ws.memberById.get(id)?.displayName).join(', ') : 'Assignee'}</span></button>}
          />
          <Picker
            multi
            placeholder="Labels…"
            value={labelIds}
            onChange={(v) => setLabels((a) => (a.includes(v) ? a.filter((x) => x !== v) : [...a, v]))}
            options={teamLabels.map((l) => ({ value: l.id, label: l.name, icon: <LabelDot color={l.color} /> }))}
            trigger={<button type="button" className={chip}><span className="max-w-48 truncate">{labelIds.length ? labelIds.map((id) => ws.labelById.get(id)?.name).join(', ') : desktop ? 'Labels (auto)' : 'Labels'}</span></button>}
          />
          <input type="date" value={dueDate ?? ''} onChange={(e) => setDue(e.target.value || null)} aria-label="Due date" className={`${chip} bg-transparent`} />
        </div>
        {files.length > 0 && (
          <ul aria-label="Files to attach" className="flex flex-wrap gap-1.5 px-4 pb-3">
            {files.map((f, i) => (
              <li key={`${f.name}-${i}`} className={`${chip} max-w-56`}>
                <Paperclip size={12} className="shrink-0" />
                <span className="truncate" title={f.name}>{f.name}</span>
                <button type="button" aria-label={`Remove ${f.name}`} onClick={() => setFiles((cur) => cur.filter((_, j) => j !== i))} className="shrink-0 hover:text-fg"><X size={12} /></button>
              </li>
            ))}
          </ul>
        )}
        <div className="flex items-center justify-between border-t border-border px-4 py-2.5">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => fileInput.current?.click()}
              disabled={busy || files.length >= MAX_ISSUE_ATTACHMENTS}
              aria-label="Attach files"
              title="Attach files"
              className="rounded-md p-1.5 text-fg-muted hover:bg-hover hover:text-fg disabled:opacity-50"
            >
              <Paperclip size={16} />
            </button>
            <input ref={fileInput} type="file" multiple hidden aria-label="Attach files input" onChange={(e) => { addFiles([...(e.target.files ?? [])]); e.target.value = ''; }} />
            <label className="flex items-center gap-2 text-sm text-fg-muted">
              <input type="checkbox" checked={createMore} onChange={(e) => setCreateMore(e.target.checked)} className="accent-[var(--brainiac-accent)]" />
              Create more
            </label>
          </div>
          <Button type="submit" variant="primary" disabled={!title.trim() || !teamId || busy || readOnly}>
            {busy ? 'Creating…' : 'Create issue'} <span className="kbd border-current/35 bg-transparent text-current">{modKey}↵</span>
          </Button>
        </div>
        {readOnly && <p role="status" className="px-4 pb-3 text-sm text-warning">Read only: you have no push access to this project's repository.</p>}
        {!writableTeams.length && <p className="px-4 pb-3 text-sm text-danger">You don't have access to any project you can create issues in.</p>}
      </form>
    </Dialog>
  );
}
