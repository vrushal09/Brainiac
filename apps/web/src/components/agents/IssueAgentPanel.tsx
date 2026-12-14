import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router';
import { Bot, Check, ChevronDown, ChevronRight, Circle, MessageSquare, Play, Plus, Square, TriangleAlert, X } from 'lucide-react';
import { toast } from 'sonner';
import {
  AGENT_EFFORTS, AGENT_KINDS, AGENT_LABEL, briefReadiness, deviceEligible, deviceOnline, emptyBrief, isActiveRunStatus,
  memberCanSeeTeam, PREVIEW_REQUEST, type AgentBriefFields, type AgentRun, type Issue,
} from '@yg/domain';
import { useWorkspace } from '@/data/workspace';
import { agentCall, useAgentRepos, useBrief, useDevices, useIssueRuns } from '@/data/agents';
import { errorMessage } from '@/lib/api';
import { useProviders } from '@/stores/providers';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/Button';
import { Field, inputCls } from '@/components/ui/misc';
import { RunRow, RunStatusBadge } from './AgentBits';
import { PullRequestPanel } from './PullRequestPanel';

const areaCls = 'field-sizing-content min-h-16 w-full resize-y rounded-md border border-border bg-bg p-2.5 text-sm outline-none placeholder:text-fg-subtle focus:border-accent focus:ring-2 focus:ring-accent/20';

const pick = (b: Partial<AgentBriefFields> | null): AgentBriefFields => {
  const base = emptyBrief();
  if (!b) return base;
  return Object.fromEntries(Object.keys(base).map((k) => [k, (b as Record<string, unknown>)[k] ?? (base as Record<string, unknown>)[k]])) as AgentBriefFields;
};

/**
 * The agent brief for an issue — the detailed, agent-ready task spec — plus starting, watching and
 * canceling runs on registered devices (docs/AGENT_RUNS.md).
 */
export function IssueAgentPanel({ issue, canEdit, onChat }: { issue: Issue; canEdit: boolean; onChat: (runId: string) => void }) {
  const ws = useWorkspace();
  const repos = useAgentRepos(ws);
  const devices = useDevices(ws);
  const stored = useBrief(ws, issue.id);
  const runs = useIssueRuns(ws, issue);
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState<AgentBriefFields>(emptyBrief());
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState<null | 'save' | 'start' | 'cancel'>(null);
  const [picked, setPicked] = useState<AgentBriefFields['agent'] | null>(null);
  const selected = useProviders((s) => s.data?.selected ?? null);
  const loadProviders = useProviders((s) => s.load);
  useEffect(() => { void loadProviders(); }, [loadProviders]);

  useEffect(() => { if (!dirty) setForm(pick(stored.data)); }, [stored.data, dirty]);
  const readiness = useMemo(() => briefReadiness(form, issue), [form, issue]);
  const active = runs.data.find((r) => isActiveRunStatus(r.status)) ?? null;
  const canRun = ws.can('agents.run');

  if (repos.loading || stored.loading) return null;
  // Nothing to offer until an admin has set up a repository — and no fake buttons meanwhile.
  if (!repos.data.length && !stored.data && !runs.data.length) {
    return ws.can('agents.manage') ? (
      <section className="mt-6 flex items-center gap-3 rounded-lg border border-dashed border-border px-4 py-3 text-sm text-fg-muted" aria-label="Agent">
        <Bot size={16} className="shrink-0 text-fg-subtle" />
        <span>Hand issues to coding agents on your team’s devices.</span>
        <Link to={`/${ws.workspace.id}/settings/integrations`} className="ml-auto shrink-0 text-accent-text hover:underline">Add a repository</Link>
      </section>
    ) : null;
  }

  const set = <K extends keyof AgentBriefFields>(key: K, value: AgentBriefFields[K]) => { setForm((f) => ({ ...f, [key]: value })); setDirty(true); };
  // The agent the next run uses: chosen here, else the one in use on this PC, else the brief's.
  const agent = picked ?? selected ?? form.agent;
  const save = async (brief: AgentBriefFields = form) => {
    setBusy('save');
    try {
      await agentCall({ action: 'saveBrief', workspaceId: ws.workspace.id, issueId: issue.id, brief });
      setDirty(false);
      toast.success('Agent brief saved');
      return true;
    } catch (e) {
      toast.error(errorMessage(e));
      return false;
    } finally {
      setBusy(null);
    }
  };
  const start = async () => {
    if ((dirty || (canEdit && agent !== form.agent)) && !(await save({ ...form, agent }))) return;
    setBusy('start');
    try {
      await agentCall({ action: 'startRun', workspaceId: ws.workspace.id, issueId: issue.id });
      toast.success('Sent to the agent');
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };
  const cancel = async (run: AgentRun) => {
    if (!confirm(`Cancel the agent run on ${run.deviceName ?? 'its device'}? Work already pushed stays on ${run.branch}.`)) return;
    setBusy('cancel');
    try {
      await agentCall({ action: 'cancelRun', workspaceId: ws.workspace.id, runId: run.id });
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  const latest = runs.data[0];
  // Same rule as the chat header: a finished run can be previewed, even after its pull request is merged.
  const canPreview = !!latest && !!latest.chat && latest.status === 'review' && canRun
    && (latest.runAsUserId === ws.me.userId || ws.can('members.manage'));
  const preview = async (run: AgentRun) => {
    setBusy('start');
    try {
      await agentCall({ action: 'sendMessage', workspaceId: ws.workspace.id, runId: run.id, text: PREVIEW_REQUEST });
      onChat(run.id);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  const team = ws.teamById.get(issue.teamId);
  const developers = ws.members.filter((m) => memberCanSeeTeam(m, issue.teamId, team?.private ?? true) && m.role !== 'viewer');
  const runAsId = form.runAsUserId ?? issue.assigneeIds[0] ?? ws.me.userId;
  const runAs = ws.memberById.get(runAsId);
  const now = Date.now();
  const deviceNote = (id: string) => {
    const d = devices.data.find((x) => x.id === id);
    if (!d || !form.repoId) return '';
    const ok = deviceEligible(d, { repoId: form.repoId, runAsUserId: runAsId, runAsEmail: runAs?.email ?? null, agent: form.agent });
    return ok.ok ? (deviceOnline(d, now) ? 'online' : 'offline — run waits') : ok.reason.toLowerCase();
  };
  const missing = readiness.checks.filter((c) => c.required && !c.ok).length;

  return (
    <section className="mt-6 rounded-lg border border-border bg-elevated" aria-labelledby="agent-heading">
      <div className="flex flex-wrap items-center gap-2 px-3 py-2">
        <button onClick={() => setOpen((o) => !o)} className="flex min-w-0 items-center gap-2 rounded text-sm font-medium" aria-expanded={open} id="agent-heading">
          {open ? <ChevronDown size={14} className="text-fg-subtle" /> : <ChevronRight size={14} className="text-fg-subtle" />}
          <Bot size={15} className="text-fg-muted" />Agent brief
        </button>
        {!stored.data ? <span className="text-xs text-fg-subtle">Not written yet</span>
          : missing ? <span className="text-xs text-warning">{missing} required item{missing > 1 ? 's' : ''} missing</span>
            : <span className="text-xs text-success">Ready for an agent</span>}
        {active && <RunStatusBadge status={active.status} />}
        <div className="ml-auto flex items-center gap-1">
          {active && canRun && <Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => cancel(active)}><Square size={12} />Cancel run</Button>}
          {!active && canRun && canEdit && (
            <select aria-label="Agent for this run" className="h-7 rounded-md border border-border bg-bg px-1.5 text-xs" value={agent} disabled={busy !== null}
              onChange={(e) => { const next = e.target.value as AgentBriefFields['agent']; setPicked(next); if (dirty) set('agent', next); }}>
              {AGENT_KINDS.map((k) => <option key={k} value={k}>{AGENT_LABEL[k]}</option>)}
            </select>
          )}
          {!active && canRun && (
            <Button size="sm" variant="primary" disabled={!readiness.ready || busy !== null} onClick={start} title={readiness.ready ? 'Start a coding agent on a device' : 'Complete the brief first'}>
              <Play size={12} />{busy === 'start' ? 'Starting…' : runs.data.length ? 'Run again' : 'Start agent'}
            </Button>
          )}
        </div>
      </div>

      {runs.data[0]?.status === 'failed' && (
        <div className="border-t border-border bg-danger/10 px-3 py-2" role="alert">
          <p className="flex items-center gap-2 text-sm font-medium text-danger"><TriangleAlert size={14} />The agent could not finish</p>
          {runs.data[0].error && <p className="mt-1 max-h-32 overflow-y-auto text-xs break-words whitespace-pre-wrap text-fg-muted">{runs.data[0].error}</p>}
        </div>
      )}

      {runs.data[0]?.pr?.build === 'failing' && (
        <p className="flex items-center gap-2 border-t border-border bg-danger/10 px-3 py-2 text-sm font-medium text-danger" role="alert">
          <TriangleAlert size={14} />The build on {runs.data[0].pr.base} failed after this was merged
        </p>
      )}

      {runs.data[0] && (
        <div className="flex flex-wrap items-center gap-2 border-t border-border px-3 py-2">
          <Button size="sm" onClick={() => onChat(runs.data[0]!.id)}>
            <MessageSquare size={13} />{runs.data[0].waiting ? 'The agent has a question. Answer it' : 'Chat with the agent'}
          </Button>
          {canPreview && (
            <Button size="sm" variant="primary" disabled={busy !== null} onClick={() => void preview(runs.data[0]!)}>
              <Play size={12} />Preview
            </Button>
          )}
        </div>
      )}

      {!active && runs.data[0]?.status === 'review' && <PullRequestPanel key={runs.data[0].id} issue={issue} run={runs.data[0]} />}

      {!!stored.data?.repoQuestion?.length && !form.repoId && canEdit && (
        <div className="flex flex-wrap items-center gap-2 border-t border-border px-3 py-2 text-sm" role="group" aria-label="Which repository?">
          <span className="mr-auto">Which repository is this about?</span>
          {repos.data.filter((r) => stored.data!.repoQuestion!.includes(r.id)).map((r) => (
            <Button key={r.id} size="sm" disabled={busy !== null} onClick={() => { set('repoId', r.id); setOpen(true); }}>{r.name}</Button>
          ))}
        </div>
      )}
      {stored.data?.repoReason && stored.data.repoId === form.repoId && (
        <p className="border-t border-border px-3 py-1.5 text-xs text-fg-muted">
          Repository: {repos.data.find((r) => r.id === form.repoId)?.name} · {stored.data.repoReason}
        </p>
      )}

      {open && (
        <div className="space-y-4 border-t border-border p-4">
          <fieldset disabled={!canEdit} className="space-y-4">
            <Field label="Goal" hint="What should be true when the work is done, in a sentence or two.">
              <textarea className={areaCls} value={form.goal} maxLength={2000} onChange={(e) => set('goal', e.target.value)} placeholder="Users land back on the page they came from after signing in." />
            </Field>
            <div>
              <span className="mb-1 block text-sm font-medium text-fg-muted">Acceptance criteria</span>
              <ul className="space-y-1.5">
                {form.acceptanceCriteria.map((c, i) => (
                  <li key={i} className="flex items-center gap-2">
                    <Check size={13} className="shrink-0 text-fg-subtle" />
                    <input className={inputCls} value={c} maxLength={500} aria-label={`Acceptance criterion ${i + 1}`}
                      onChange={(e) => set('acceptanceCriteria', form.acceptanceCriteria.map((x, j) => (j === i ? e.target.value : x)))} />
                    <Button size="icon" variant="ghost" aria-label={`Remove criterion ${i + 1}`} onClick={() => set('acceptanceCriteria', form.acceptanceCriteria.filter((_, j) => j !== i))}><X size={13} /></Button>
                  </li>
                ))}
              </ul>
              <Button size="sm" className="mt-1.5" disabled={form.acceptanceCriteria.length >= 30} onClick={() => set('acceptanceCriteria', [...form.acceptanceCriteria, ''])}><Plus size={13} />Add criterion</Button>
            </div>
            <Field label="Context" hint="Background, where the code lives, how it works today. Markdown. The issue description is included too.">
              <textarea className={areaCls} value={form.context} maxLength={20000} onChange={(e) => set('context', e.target.value)} />
            </Field>
            <div className="grid gap-4 md:grid-cols-2">
              <Field label="How to verify" hint="Commands, pages to check, cases to cover.">
                <textarea className={areaCls} value={form.testPlan} maxLength={5000} onChange={(e) => set('testPlan', e.target.value)} />
              </Field>
              <Field label="Out of scope / don’t touch">
                <textarea className={areaCls} value={form.constraints} maxLength={5000} onChange={(e) => set('constraints', e.target.value)} />
              </Field>
            </div>
            <div>
              <span className="mb-1 block text-sm font-medium text-fg-muted">References</span>
              <ul className="space-y-1.5">
                {form.references.map((r, i) => (
                  <li key={i} className="flex items-center gap-2">
                    <input className={cn(inputCls, 'w-40')} value={r.label} maxLength={120} placeholder="Label" aria-label={`Reference ${i + 1} label`}
                      onChange={(e) => set('references', form.references.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))} />
                    <input className={inputCls} value={r.url} maxLength={2048} placeholder="https://…" aria-label={`Reference ${i + 1} URL`}
                      onChange={(e) => set('references', form.references.map((x, j) => (j === i ? { ...x, url: e.target.value.trim() } : x)))} />
                    <Button size="icon" variant="ghost" aria-label={`Remove reference ${i + 1}`} onClick={() => set('references', form.references.filter((_, j) => j !== i))}><X size={13} /></Button>
                  </li>
                ))}
              </ul>
              <Button size="sm" className="mt-1.5" disabled={form.references.length >= 20} onClick={() => set('references', [...form.references, { label: '', url: '' }])}><Plus size={13} />Add link</Button>
            </div>

            <div className="grid gap-3 md:grid-cols-3">
              <Field label="Repository">
                <select className={inputCls} value={form.repoId ?? ''} onChange={(e) => set('repoId', e.target.value || null)}>
                  <option value="">Choose…</option>
                  {repos.data.filter((r) => !r.teamIds.length || r.teamIds.includes(issue.teamId) || r.id === form.repoId).map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
                </select>
              </Field>
              <Field label="Device">
                <select className={inputCls} value={form.deviceId ?? ''} onChange={(e) => set('deviceId', e.target.value || null)}>
                  <option value="">Any free device</option>
                  {devices.data.map((d) => { const note = deviceNote(d.id); return <option key={d.id} value={d.id}>{d.name}{note ? ` (${note})` : ''}</option>; })}
                </select>
              </Field>
              <Field label="Works for">
                <select className={inputCls} value={form.runAsUserId ?? ''} onChange={(e) => set('runAsUserId', e.target.value || null)}>
                  <option value="">{issue.assigneeIds[0] ? `Assignee (${ws.memberById.get(issue.assigneeIds[0])?.displayName ?? '…'})` : 'Whoever starts it'}</option>
                  {developers.map((m) => <option key={m.userId} value={m.userId}>{m.displayName || m.email}</option>)}
                </select>
              </Field>
              <Field label="Agent">
                <select className={inputCls} value={form.agent} onChange={(e) => { setPicked(e.target.value as AgentBriefFields['agent']); set('agent', e.target.value as AgentBriefFields['agent']); }}>
                  {AGENT_KINDS.map((k) => <option key={k} value={k}>{AGENT_LABEL[k]}</option>)}
                </select>
              </Field>
              <Field label="Model" hint="Optional; device default when empty.">
                <input className={inputCls} value={form.model ?? ''} maxLength={64} onChange={(e) => set('model', e.target.value.trim() || null)} />
              </Field>
              <Field label="Effort">
                <select className={inputCls} value={form.effort ?? ''} onChange={(e) => set('effort', (e.target.value || null) as AgentBriefFields['effort'])}>
                  <option value="">Default</option>
                  {AGENT_EFFORTS.map((x) => <option key={x} value={x}>{x}</option>)}
                </select>
              </Field>
              <Field label="Base branch" hint="Empty = the repository’s default.">
                <input className={inputCls} value={form.baseBranch ?? ''} maxLength={120} onChange={(e) => set('baseBranch', e.target.value.trim() || null)} />
              </Field>
            </div>
          </fieldset>

          <ul className="grid gap-1 text-sm sm:grid-cols-2" aria-label="Readiness">
            {readiness.checks.map((c) => (
              <li key={c.key} className={cn('flex items-center gap-2', c.ok ? 'text-fg-muted' : c.required ? 'text-warning' : 'text-fg-subtle')}>
                {c.ok ? <Check size={13} className="text-success" /> : <Circle size={11} />}{c.label}{!c.required && !c.ok && ' (recommended)'}
              </li>
            ))}
          </ul>
          {canEdit && (
            <div className="flex justify-end gap-2">
              {dirty && <Button variant="ghost" onClick={() => { setForm(pick(stored.data)); setDirty(false); }}>Discard</Button>}
              <Button variant="primary" disabled={!dirty || busy !== null} onClick={() => void save()}>{busy === 'save' ? 'Saving…' : 'Save brief'}</Button>
            </div>
          )}
        </div>
      )}

      {runs.data.length > 0 && (
        <ul className="space-y-2 border-t border-border p-3" aria-label="Agent runs">
          {runs.data.map((r) => <RunRow key={r.id} ws={ws} run={r} />)}
        </ul>
      )}
    </section>
  );
}
