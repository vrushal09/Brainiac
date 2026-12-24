import { useCallback, useEffect, useMemo, useState } from 'react';
import { ChevronRight, FlaskConical, Plus, Trash2, X, Zap } from 'lucide-react';
import { toast } from 'sonner';
import {
  ACTIVE_STATUS_CATEGORIES, STATUS_CATEGORY_LABEL, PRIORITY_LABEL, automationCreateSchema,
  type Automation, type AutomationAction, type AutomationTrigger, type Priority, type StatusCategory, type Webhook,
} from '@brainiac/domain';
import { useDevices } from '@/data/agents';
import { useWorkspace, type WorkspaceData } from '@/data/workspace';
import { useProjectScope } from '@/data/project-scope';
import { rest, restJson } from '@/lib/rest';
import { cn, timeAgo } from '@/lib/utils';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { EmptyState, Field, inputCls } from '@/components/ui/misc';

/** Automation rules (admins), shown on the Automations page. Thin client over the REST automation API (docs/AUTOMATIONS.md). */

type Condition = Automation['conditions'][number];
interface Run { id: string; at: number; issueId: string; actions: AutomationAction[]; error?: string }

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const PRIORITIES: Priority[] = [1, 2, 3, 4, 0];
const TRIGGERS: { value: AutomationTrigger['type']; label: string }[] = [
  { value: 'issue.created', label: 'Issue is created' },
  { value: 'issue.status_changed', label: 'Status changes' },
  { value: 'issue.assigned', label: 'Issue is assigned' },
  { value: 'issue.priority_changed', label: 'Priority changes' },
  { value: 'issue.label_added', label: 'A label is added' },
  { value: 'comment.created', label: 'A comment is added' },
  { value: 'issue.due_soon', label: 'Due date is near (daily)' },
];
const CONDITION_FIELDS = [
  { value: 'statusCategory', label: 'Status category is' },
  { value: 'statusId', label: 'Status is' },
  { value: 'priority', label: 'Priority is' },
  { value: 'teamId', label: 'Project is' },
  { value: 'projectId', label: 'Old project is' },
  { value: 'labelIds', label: 'Labels include' },
  { value: 'assigneeIds', label: 'Assignees include' },
  { value: 'assigneeIds:empty', label: 'Has no assignee' },
  { value: 'title', label: 'Title contains' },
  { value: 'description', label: 'Description contains' },
] as const;
type ConditionKey = (typeof CONDITION_FIELDS)[number]['value'];
const ACTIONS: { value: AutomationAction['type']; label: string }[] = [
  { value: 'set_status', label: 'Set status' },
  { value: 'set_priority', label: 'Set priority' },
  { value: 'add_label', label: 'Add label' },
  { value: 'remove_label', label: 'Remove label' },
  { value: 'assign_user', label: 'Assign' },
  { value: 'unassign_user', label: 'Unassign' },
  { value: 'set_project', label: 'Set old project' },
  { value: 'add_comment', label: 'Add comment' },
  { value: 'notify_users', label: 'Notify people' },
  { value: 'send_webhook', label: 'Send to webhook' },
  { value: 'start_agent_run', label: 'Start coding agent' },
];

/** Status options for the automation's team scope (all teams when unscoped), labelled with their team. */
function statusOptions(ws: WorkspaceData, teamIds: string[]) {
  const teams = teamIds.length ? ws.teams.filter((t) => teamIds.includes(t.id)) : ws.teams;
  return teams.flatMap((t) => (ws.statusesByTeam.get(t.id) ?? []).map((s) => ({ value: s.id, label: teams.length > 1 ? `${t.key} · ${s.name}` : s.name })));
}

/** False when a project condition keeps the automation from ever running on this project's issues. */
/** Inside a project, lists what can run on its issues. */
export function AutomationRules() {
  const ws = useWorkspace();
  const { project } = useProjectScope();
  const base = `/workspaces/${ws.workspace.id}/automations`;
  const [items, setItems] = useState<Automation[] | null>(null);
  const [editing, setEditing] = useState<Automation | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [webhooks, setWebhooks] = useState<Webhook[]>([]);
  const load = useCallback(() => restJson<Automation[]>(base).then(setItems).catch((e) => toast.error(message(e))), [base]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    if (ws.can('webhooks.manage')) restJson<Webhook[]>(`/workspaces/${ws.workspace.id}/webhooks`).then(setWebhooks).catch(() => setWebhooks([]));
  }, [ws]);

  const toggle = async (a: Automation) => {
    setItems((list) => list?.map((x) => (x.id === a.id ? { ...x, enabled: !a.enabled } : x)) ?? null);
    try { await rest(`${base}/${a.id}`, { method: 'PATCH', body: { enabled: !a.enabled } }); } catch (e) { toast.error(message(e)); }
    void load();
  };
  const shown = items && project ? items.filter((a) => !a.teamIds?.length || a.teamIds.includes(project.id)) : items;
  const takeOver = async (a: Automation) => {
    if (!confirm(`Run “${a.name}” on your PC from now on? It stops running on ${ws.memberById.get(a.createdBy)?.displayName ?? 'its maker'}’s PC.`)) return;
    try { await rest(`${base}/${a.id}/take-over`, { method: 'POST', body: {} }); toast.success('This automation now runs on your PC'); } catch (e) { toast.error(message(e)); }
    void load();
  };
  const remove = async (a: Automation) => {
    if (!confirm(`Delete automation “${a.name}”? Its run history is deleted too.`)) return;
    try { await rest(`${base}/${a.id}`, { method: 'DELETE' }); toast.success('Automation deleted'); } catch (e) { toast.error(message(e)); }
    void load();
  };

  return (
    <>
      <p className="mb-4 text-sm text-fg-muted">
        When something happens to an issue, rules check conditions and run actions. They act with their creator&apos;s current
        permissions, never trigger themselves in a loop, and are capped at 500 runs per hour.
      </p>
      {shown === null ? <p className="text-sm text-fg-muted">Loading…</p> : shown.length === 0 ? (
        <EmptyState icon={<Zap size={20} />} title="No automations" body="Example: when an issue moves to Done, add a comment and notify the reporter." />
      ) : (
        <ul className="divide-y divide-border rounded-lg border border-border bg-elevated">
          {shown.map((a) => (
            <li key={a.id} className="px-4 py-3">
              <div className="flex items-center gap-3">
                <button type="button" aria-label={`${open === a.id ? 'Hide' : 'Show'} runs for ${a.name}`} aria-expanded={open === a.id} onClick={() => setOpen(open === a.id ? null : a.id)} className="rounded p-0.5 hover:bg-hover">
                  <ChevronRight size={14} className={cn('transition-transform', open === a.id && 'rotate-90')} />
                </button>
                <button type="button" className="min-w-0 flex-1 text-left" onClick={() => setEditing(a)}>
                  <span className="block truncate font-medium hover:underline">{a.name}</span>
                  <span className="block truncate text-xs text-fg-muted">
                    {TRIGGERS.find((t) => t.value === a.trigger.type)?.label} · {a.conditions.length} condition{a.conditions.length === 1 ? '' : 's'} · {a.actions.length} action{a.actions.length === 1 ? '' : 's'}
                    {' · '}{a.runCount} run{a.runCount === 1 ? '' : 's'}{a.lastRunAt ? `, last ${timeAgo(a.lastRunAt)}` : ''}
                  </span>
                  {a.lastError && <span className="block truncate text-xs text-danger">Last error: {a.lastError}</span>}
                </button>
                {a.createdBy !== ws.me.userId && (
                  <Button size="sm" variant="ghost" title={`Runs on ${ws.memberById.get(a.createdBy)?.displayName ?? 'its maker'}’s PC, while their Brainiac is open`} onClick={() => void takeOver(a)}>Run on my PC</Button>
                )}
                <label className="flex items-center gap-2 text-xs text-fg-muted">
                  <input type="checkbox" role="switch" aria-label={`Enable ${a.name}`} checked={a.enabled} onChange={() => void toggle(a)} className="accent-[var(--brainiac-accent)]" />
                  {a.enabled ? 'On' : 'Off'}
                </label>
                <Button size="icon" variant="ghost" aria-label={`Delete ${a.name}`} onClick={() => void remove(a)}><Trash2 size={13} /></Button>
              </div>
              {open === a.id && <RunsPanel base={`${base}/${a.id}`} />}
            </li>
          ))}
        </ul>
      )}
      {editing && <AutomationDialog base={base} automation={editing} teamId={project?.id} webhooks={webhooks} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); void load(); }} />}
    </>
  );
}

function RunsPanel({ base }: { base: string }) {
  const [runs, setRuns] = useState<Run[] | null>(null);
  const [issue, setIssue] = useState('');
  const [preview, setPreview] = useState<AutomationAction[] | null>(null);
  useEffect(() => { restJson<Run[]>(`${base}/runs?limit=20`).then(setRuns).catch((e) => toast.error(message(e))); }, [base]);
  const test = async () => {
    try { setPreview((await restJson<{ actions: AutomationAction[] }>(`${base}/test`, { method: 'POST', body: { issueId: issue.trim() } })).actions); } catch (e) { toast.error(message(e)); }
  };
  return (
    <div className="mt-3 space-y-3 pl-7">
      <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); if (issue.trim()) void test(); }}>
        <Field label="Dry run against issue"><input className={cn(inputCls, 'w-40')} placeholder="ENG-12" value={issue} onChange={(e) => { setIssue(e.target.value); setPreview(null); }} /></Field>
        <Button type="submit"><FlaskConical size={13} />Preview</Button>
      </form>
      {preview && (
        <p className="text-sm" role="status">
          {preview.length ? <>Would run: {preview.map((a) => ACTIONS.find((x) => x.value === a.type)?.label).join(', ')}</> : 'Conditions don’t match this issue: nothing would run.'}
          <span className="ml-1 text-fg-subtle">(nothing was changed)</span>
        </p>
      )}
      {runs === null ? <p className="text-sm text-fg-muted">Loading runs…</p> : runs.length === 0 ? <p className="text-sm text-fg-muted">No runs in the last 30 days.</p> : (
        <table className="w-full text-sm">
          <caption className="sr-only">Recent runs</caption>
          <thead><tr className="text-left text-xs text-fg-subtle"><th className="py-1 font-normal">When</th><th className="font-normal">Issue</th><th className="font-normal">Result</th></tr></thead>
          <tbody>
            {runs.map((r) => (
              <tr key={r.id} className="border-t border-border">
                <td className="py-1 pr-3 whitespace-nowrap">{timeAgo(r.at)}</td>
                <td className="pr-3 font-mono text-xs">{r.issueId.slice(0, 10)}</td>
                <td className={r.error ? 'text-danger' : 'text-fg-muted'}>{r.error ?? `${r.actions.length} action${r.actions.length === 1 ? '' : 's'}`}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

/* ───────────────────────────── Builder ───────────────────────────── */

function defaultCondition(key: ConditionKey, ws: WorkspaceData): Condition {
  switch (key) {
    case 'statusCategory': return { field: 'statusCategory', op: 'in', value: ['started'] };
    case 'statusId': return { field: 'statusId', op: 'in', value: [ws.statuses[0]?.id ?? 'none'] };
    case 'priority': return { field: 'priority', op: 'in', value: [1] };
    case 'teamId': return { field: 'teamId', op: 'in', value: [ws.teams[0]?.id ?? 'none'] };
    case 'projectId': return { field: 'projectId', op: 'equals', value: ws.projects[0]?.id ?? null };
    case 'labelIds': return { field: 'labelIds', op: 'contains', value: ws.labels[0]?.id ?? 'none' };
    case 'assigneeIds': return { field: 'assigneeIds', op: 'contains', value: ws.me.userId };
    case 'assigneeIds:empty': return { field: 'assigneeIds', op: 'empty' };
    case 'title': return { field: 'title', op: 'contains', value: '' };
    case 'description': return { field: 'description', op: 'contains', value: '' };
  }
}
const conditionKey = (c: Condition): ConditionKey => (c.field === 'assigneeIds' && c.op === 'empty' ? 'assigneeIds:empty' : c.field as ConditionKey);

function defaultAction(type: AutomationAction['type'], ws: WorkspaceData, teamIds: string[], webhooks: Webhook[]): AutomationAction {
  switch (type) {
    case 'set_status': return { type, statusId: statusOptions(ws, teamIds)[0]?.value ?? '' };
    case 'set_priority': return { type, priority: 1 };
    case 'add_label': case 'remove_label': return { type, labelId: ws.labels[0]?.id ?? '' };
    case 'assign_user': case 'unassign_user': return { type, userId: ws.me.userId };
    case 'set_project': return { type, projectId: null };
    case 'add_comment': return { type, body: '' };
    case 'notify_users': return { type, userIds: [ws.me.userId] };
    case 'send_webhook': return { type, webhookId: webhooks[0]?.id ?? '' };
    case 'start_agent_run': return { type, deviceId: null };
  }
}

function AutomationDialog({ base, automation, teamId, webhooks, onClose, onSaved }: {
  base: string; automation: Automation | null; teamId?: string; webhooks: Webhook[]; onClose: () => void; onSaved: () => void;
}) {
  const ws = useWorkspace();
  const [name, setName] = useState(automation?.name ?? '');
  const [teamIds, setTeamIds] = useState<string[]>(automation?.teamIds ?? (teamId ? [teamId] : []));
  const [trigger, setTrigger] = useState<AutomationTrigger>(automation?.trigger ?? { type: 'issue.status_changed', to: { statusCategory: 'completed' } });
  const [conditions, setConditions] = useState<Condition[]>(automation?.conditions ?? []);
  const [actions, setActions] = useState<AutomationAction[]>(automation?.actions ?? [{ type: 'add_comment', body: '' }]);
  const [busy, setBusy] = useState(false);
  const statuses = useMemo(() => statusOptions(ws, teamIds), [ws, teamIds]);

  const save = async () => {
    const input = { name, enabled: automation?.enabled ?? true, trigger, conditions, actions, ...(teamIds.length ? { teamIds } : {}) };
    const parsed = automationCreateSchema.safeParse(input);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      toast.error(`${issue?.path.join(' › ') || 'Automation'}: ${issue?.message ?? 'invalid'}`);
      return;
    }
    setBusy(true);
    try {
      if (automation) await rest(`${base}/${automation.id}`, { method: 'PATCH', body: { ...parsed.data, teamIds: teamIds.length ? teamIds : null } });
      else await rest(base, { method: 'POST', body: parsed.data, idempotencyKey: crypto.randomUUID() });
      toast.success(automation ? 'Automation saved' : 'Automation created');
      onSaved();
    } catch (e) { toast.error(message(e)); } finally { setBusy(false); }
  };

  const setAt = <T,>(list: T[], i: number, v: T) => list.map((x, j) => (j === i ? v : x));
  const triggerTo = trigger.type === 'issue.status_changed' ? trigger.to : undefined;

  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()} title={automation ? `Edit “${automation.name}”` : 'New automation'} className="max-w-2xl">
      <form className="max-h-[75vh] space-y-5 overflow-y-auto p-4" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <Field label="Name"><input required maxLength={80} className={cn(inputCls, 'w-full')} value={name} onChange={(e) => setName(e.target.value)} placeholder="Close the loop on done issues" /></Field>

        {!ws.singleTeam && (
        <fieldset>
          <legend className="mb-1 text-xs font-medium text-fg-muted">Projects (none selected = all projects)</legend>
          <div className="flex flex-wrap gap-3">
            {ws.teams.map((t) => (
              <label key={t.id} className="flex items-center gap-1.5 text-sm">
                <input type="checkbox" className="accent-[var(--brainiac-accent)]" checked={teamIds.includes(t.id)} onChange={(e) => setTeamIds(e.target.checked ? [...teamIds, t.id] : teamIds.filter((x) => x !== t.id))} />
                {t.name}
              </label>
            ))}
          </div>
        </fieldset>
        )}

        <section aria-labelledby="when" className="space-y-2">
          <h3 id="when" className="text-sm font-semibold">When</h3>
          <div className="flex flex-wrap items-end gap-2">
            <Field label="Trigger">
              <select className={cn(inputCls, 'w-56')} value={trigger.type} onChange={(e) => {
                const type = e.target.value as AutomationTrigger['type'];
                setTrigger(type === 'issue.due_soon' ? { type, days: 1 } : type === 'issue.status_changed' ? { type, to: { statusCategory: 'completed' } } : { type } as AutomationTrigger);
              }}>
                {TRIGGERS.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
              </select>
            </Field>
            {trigger.type === 'issue.status_changed' && (
              <Field label="To status">
                <select className={cn(inputCls, 'w-52')} value={triggerTo?.statusId ? `s:${triggerTo.statusId}` : triggerTo?.statusCategory ? `c:${triggerTo.statusCategory}` : ''}
                  onChange={(e) => {
                    const v = e.target.value;
                    setTrigger({ type: 'issue.status_changed', ...(v ? { to: v.startsWith('s:') ? { statusId: v.slice(2) } : { statusCategory: v.slice(2) as StatusCategory } } : {}) });
                  }}>
                  <option value="">Any status</option>
                  <optgroup label="Category">{ACTIVE_STATUS_CATEGORIES.map((c) => <option key={c} value={`c:${c}`}>{STATUS_CATEGORY_LABEL[c]}</option>)}</optgroup>
                  <optgroup label="Status">{statuses.map((s) => <option key={s.value} value={`s:${s.value}`}>{s.label}</option>)}</optgroup>
                </select>
              </Field>
            )}
            {trigger.type === 'issue.due_soon' && (
              <Field label="Days before due">
                <input type="number" min={0} max={30} className={cn(inputCls, 'w-24')} value={trigger.days} onChange={(e) => setTrigger({ type: 'issue.due_soon', days: Math.max(0, Math.min(30, Number(e.target.value) || 0)) })} />
              </Field>
            )}
          </div>
        </section>

        <section aria-labelledby="if" className="space-y-2">
          <h3 id="if" className="text-sm font-semibold">Only if <span className="font-normal text-fg-muted">(all must match)</span></h3>
          {conditions.map((c, i) => (
            <div key={i} className="flex flex-wrap items-center gap-2">
              <select aria-label={`Condition ${i + 1} field`} className={cn(inputCls, 'w-48')} value={conditionKey(c)} onChange={(e) => setConditions(setAt(conditions, i, defaultCondition(e.target.value as ConditionKey, ws)))}>
                {CONDITION_FIELDS.filter((f) => (f.value !== 'teamId' || !ws.singleTeam) && (f.value !== 'projectId' || c.field === 'projectId')).map((f) => <option key={f.value} value={f.value}>{f.label}</option>)}
              </select>
              <ConditionValue c={c} index={i} statuses={statuses} onChange={(v) => setConditions(setAt(conditions, i, v))} />
              <Button size="icon" variant="ghost" type="button" aria-label={`Remove condition ${i + 1}`} onClick={() => setConditions(conditions.filter((_, j) => j !== i))}><X size={13} /></Button>
            </div>
          ))}
          <Button type="button" size="sm" disabled={conditions.length >= 10} onClick={() => setConditions([...conditions, defaultCondition('statusCategory', ws)])}><Plus size={13} />Add condition</Button>
        </section>

        <section aria-labelledby="then" className="space-y-2">
          <h3 id="then" className="text-sm font-semibold">Then</h3>
          {actions.map((a, i) => (
            <div key={i} className="flex flex-wrap items-start gap-2">
              <select aria-label={`Action ${i + 1}`} className={cn(inputCls, 'w-44')} value={a.type} onChange={(e) => setActions(setAt(actions, i, defaultAction(e.target.value as AutomationAction['type'], ws, teamIds, webhooks)))}>
                {ACTIONS.filter((x) => (x.value !== 'send_webhook' || webhooks.length > 0 || a.type === 'send_webhook') && (x.value !== 'set_project' || a.type === 'set_project')).map((x) => <option key={x.value} value={x.value}>{x.label}</option>)}
              </select>
              <ActionValue a={a} index={i} statuses={statuses} webhooks={webhooks} onChange={(v) => setActions(setAt(actions, i, v))} />
              <Button size="icon" variant="ghost" type="button" aria-label={`Remove action ${i + 1}`} disabled={actions.length === 1} onClick={() => setActions(actions.filter((_, j) => j !== i))}><X size={13} /></Button>
            </div>
          ))}
          <Button type="button" size="sm" disabled={actions.length >= 10} onClick={() => setActions([...actions, defaultAction('set_priority', ws, teamIds, webhooks)])}><Plus size={13} />Add action</Button>
        </section>

        <div className="flex justify-end gap-2 border-t border-border pt-3">
          <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={busy}>{automation ? 'Save' : 'Create automation'}</Button>
        </div>
      </form>
    </Dialog>
  );
}

function Multi<T extends string | number>({ label, options, value, onChange }: { label: string; options: { value: T; label: string }[]; value: T[]; onChange: (v: T[]) => void }) {
  return (
    <select multiple aria-label={label} className={cn(inputCls, 'h-20 w-56 py-1')} value={value.map(String)}
      onChange={(e) => { const picked = new Set([...e.target.selectedOptions].map((o) => o.value)); onChange(options.filter((o) => picked.has(String(o.value))).map((o) => o.value)); }}>
      {options.map((o) => <option key={String(o.value)} value={String(o.value)}>{o.label}</option>)}
    </select>
  );
}

function ConditionValue({ c, index, statuses, onChange }: { c: Condition; index: number; statuses: { value: string; label: string }[]; onChange: (c: Condition) => void }) {
  const ws = useWorkspace();
  const label = `Condition ${index + 1} value`;
  const opSelect = 'op' in c && (c.op === 'in' || c.op === 'not-in') && (
    <select aria-label={`Condition ${index + 1} operator`} className={cn(inputCls, 'w-28')} value={c.op} onChange={(e) => onChange({ ...c, op: e.target.value as 'in' | 'not-in' } as Condition)}>
      <option value="in">any of</option><option value="not-in">none of</option>
    </select>
  );
  if (c.field === 'statusCategory' && c.op !== 'equals') return <>{opSelect}<Multi label={label} value={c.value} onChange={(v) => onChange({ ...c, value: v })} options={ACTIVE_STATUS_CATEGORIES.map((x) => ({ value: x, label: STATUS_CATEGORY_LABEL[x] }))} /></>;
  if (c.field === 'statusId' && c.op !== 'equals') return <>{opSelect}<Multi label={label} value={c.value} onChange={(v) => onChange({ ...c, value: v })} options={statuses} /></>;
  if (c.field === 'priority' && c.op !== 'equals') return <>{opSelect}<Multi label={label} value={c.value} onChange={(v) => onChange({ ...c, value: v })} options={PRIORITIES.map((p) => ({ value: p, label: PRIORITY_LABEL[p] }))} /></>;
  if (c.field === 'teamId' && c.op !== 'equals') return <>{opSelect}<Multi label={label} value={c.value} onChange={(v) => onChange({ ...c, value: v })} options={ws.teams.map((t) => ({ value: t.id, label: t.name }))} /></>;
  if (c.field === 'projectId' && c.op === 'equals') {
    return (
      <select aria-label={label} className={cn(inputCls, 'w-56')} value={c.value ?? ''} onChange={(e) => onChange({ ...c, value: e.target.value || null })}>
        <option value="">No project</option>{ws.projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
      </select>
    );
  }
  if (c.field === 'labelIds') {
    return <select aria-label={label} className={cn(inputCls, 'w-56')} value={c.value} onChange={(e) => onChange({ ...c, value: e.target.value })}>{ws.labels.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select>;
  }
  if (c.field === 'assigneeIds' && c.op === 'contains') {
    return <select aria-label={label} className={cn(inputCls, 'w-56')} value={c.value} onChange={(e) => onChange({ ...c, value: e.target.value })}>{ws.members.map((m) => <option key={m.userId} value={m.userId}>{m.displayName}</option>)}</select>;
  }
  if ((c.field === 'title' || c.field === 'description') && c.op === 'contains') {
    return <input aria-label={label} maxLength={255} className={cn(inputCls, 'w-56')} value={c.value} onChange={(e) => onChange({ ...c, value: e.target.value })} placeholder="text (case-insensitive)" />;
  }
  return null;
}

function ActionValue({ a, index, statuses, webhooks, onChange }: {
  a: AutomationAction; index: number; statuses: { value: string; label: string }[]; webhooks: Webhook[]; onChange: (a: AutomationAction) => void;
}) {
  const ws = useWorkspace();
  const label = `Action ${index + 1} value`;
  const sel = (value: string, options: { value: string; label: string }[], set: (v: string) => void, width = 'w-56') => (
    <select aria-label={label} className={cn(inputCls, width)} value={value} onChange={(e) => set(e.target.value)}>
      {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
    </select>
  );
  const members = ws.members.map((m) => ({ value: m.userId, label: m.displayName }));
  switch (a.type) {
    case 'set_status': return sel(a.statusId, statuses, (v) => onChange({ ...a, statusId: v }));
    case 'set_priority': return sel(String(a.priority), PRIORITIES.map((p) => ({ value: String(p), label: PRIORITY_LABEL[p] })), (v) => onChange({ ...a, priority: Number(v) as Priority }));
    case 'add_label': case 'remove_label': return sel(a.labelId, ws.labels.map((l) => ({ value: l.id, label: l.name })), (v) => onChange({ ...a, labelId: v }));
    case 'assign_user': case 'unassign_user': return sel(a.userId, members, (v) => onChange({ ...a, userId: v }));
    case 'set_project': return sel(a.projectId ?? '', [{ value: '', label: 'No project' }, ...ws.projects.map((p) => ({ value: p.id, label: p.name }))], (v) => onChange({ ...a, projectId: v || null }));
    case 'add_comment':
      return <textarea aria-label={label} maxLength={20000} rows={2} className={cn(inputCls, 'h-auto w-72 py-1')} value={a.body} onChange={(e) => onChange({ ...a, body: e.target.value })} placeholder="Markdown comment, posted as Brainiac Automation" />;
    case 'notify_users': return <Multi label={label} value={a.userIds} onChange={(v) => onChange({ ...a, userIds: v })} options={members} />;
    case 'send_webhook': return sel(a.webhookId, webhooks.map((h) => ({ value: h.id, label: new URL(h.url).host })), (v) => onChange({ ...a, webhookId: v }));
    case 'start_agent_run': return <AgentDeviceSelect label={label} value={a.deviceId} onChange={(deviceId) => onChange({ ...a, deviceId })} />;
  }
}

/** Device for the "Start coding agent" action. Issues in a project with no code set up are skipped by the server. */
function AgentDeviceSelect({ label, value, onChange }: { label: string; value: string | null; onChange: (id: string | null) => void }) {
  const ws = useWorkspace();
  const devices = useDevices(ws);
  return (
    <div className="flex flex-col gap-1">
      <select aria-label={label} className={cn(inputCls, 'w-56')} value={value ?? ''} onChange={(e) => onChange(e.target.value || null)}>
        <option value="">Any free device</option>
        {devices.data.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
      </select>
      <span className="max-w-56 text-xs text-fg-subtle">Only projects with their code set up.</span>
    </div>
  );
}
