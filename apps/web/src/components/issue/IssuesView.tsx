import { useMemo, useState, type ReactNode } from 'react';
import { BookmarkPlus, CalendarDays, Columns3, Filter, List, X } from 'lucide-react';
import { useNavigate } from 'react-router';
import { PRIORITY_LABEL, atLeast, matchesFilter, type Issue, type IssueFilter, type IssueOrder, type StatusCategory, type ViewDisplay } from '@brainiac/domain';
import { useWorkspace } from '@/data/workspace';
import { cn } from '@/lib/utils';
import { errorMessage } from '@/lib/api';
import { saveView, type SavedView } from '@/data/views';
import { useUi } from '@/stores/ui';
import { Picker } from '../ui/Picker';
import { EmptyState, Field, inputCls, ListSkeleton } from '../ui/misc';
import { Button } from '../ui/Button';
import { Dialog } from '../ui/Dialog';
import { Avatar } from '../ui/Avatar';
import { LabelDot, PriorityIcon } from '../ui/icons';
import { selectedStatuses, statusIdsFor, statusOptions } from './statusFilter';
import { IssueList, useGroups, type Group, type GroupBy } from './IssueList';
import { IssueBoard } from './IssueBoard';
import { Calendar } from './Calendar';
import { PRIORITY_ORDER } from './properties';
import { AiIssuesProvider } from '../agents/AiBadge';

const layouts = { list: List, board: Columns3, calendar: CalendarDays };
const layoutOptions = ['list', 'board', 'calendar'] as const;
// Timeline lives on the Roadmap now; anything stored with it (or as a table) opens as a list.
const toLayout = (value: string | undefined) => layoutOptions.find((l) => l === value) ?? 'list';
const completionOptions = [
  { value: 'all', label: 'All' },
  { value: 'week', label: 'Last week' },
  { value: 'none', label: 'Hidden' },
] as const;
const groupingOptions = ['status', 'priority', 'assignee', 'none'] as const;

export interface ViewPrefs {
  layout: keyof typeof layouts;
  groupBy: GroupBy;
  order: IssueOrder;
  showCompleted: ViewDisplay['showCompleted'];
  showSubIssues: boolean;
  filter: IssueFilter;
}

const initialPrefs: ViewPrefs = {
  layout: 'list', groupBy: 'status', order: 'manual', showCompleted: 'all', showSubIssues: true, filter: {},
};

/** How a page was last shown is remembered on this PC. A saved view's filters always come from the view itself. */
function usePrefs(key: string, savedView?: SavedView): [ViewPrefs, (p: Partial<ViewPrefs>) => void] {
  const [prefs, setPrefs] = useState<ViewPrefs>(() => {
    let base = initialPrefs;
    if (savedView) {
      const { display, filters } = savedView;
      base = {
        layout: toLayout(display.layout),
        groupBy: display.groupBy === 'cycle' || display.groupBy === 'label' ? 'none' : display.groupBy,
        order: display.orderBy, showCompleted: display.showCompleted, showSubIssues: display.showSubIssues, filter: filters,
      };
    }
    try {
      const stored = JSON.parse(localStorage.getItem(`brainiac.view.${key}`) ?? '{}') as Partial<ViewPrefs> & { showClosed?: boolean };
      const next = { ...base, ...stored };
      return {
        ...next, layout: toLayout(next.layout), filter: savedView ? base.filter : next.filter,
        showCompleted: stored.showCompleted ?? (stored.showClosed === false ? 'week' : base.showCompleted),
      };
    } catch {
      return base;
    }
  });
  return [prefs, (patch) => setPrefs((current) => {
    const next = { ...current, ...patch };
    localStorage.setItem(`brainiac.view.${key}`, JSON.stringify(savedView ? { ...next, filter: undefined } : next));
    return next;
  })];
}

const CLOSED: StatusCategory[] = ['completed', 'canceled'];

interface IssuesViewProps {
  title: string; icon?: ReactNode; issues: Issue[]; loading: boolean; viewKey: string; teamId?: string;
  defaults?: Parameters<ReturnType<typeof useUi.getState>['openCreate']>[0]; actions?: ReactNode; emptyText?: string;
  savedView?: SavedView; scopeFilter?: IssueFilter; allowCreate?: boolean;
  /** A row under the header, e.g. the project filter. */
  subheader?: ReactNode;
}

export function IssuesView(props: IssuesViewProps) {
  return <AiIssuesProvider><IssueLayout key={props.viewKey} {...props} /></AiIssuesProvider>;
}

function IssueLayout({ title, icon, issues, loading, viewKey, teamId, defaults, actions, emptyText, savedView, scopeFilter, allowCreate = true, subheader }: IssuesViewProps) {
  const ws = useWorkspace();
  const { openCreate } = useUi();
  const [prefs, setPrefs] = usePrefs(viewKey, savedView);
  const [saving, setSaving] = useState(false);
  const [weekAgo] = useState(() => Date.now() - 7 * 86_400_000);
  const sourceFilter: IssueFilter = {
    ...(teamId ? { teamIds: [teamId] } : {}),
    ...(defaults?.projectId ? { projectIds: [defaults.projectId] } : {}),
    ...(defaults?.assigneeIds?.length ? { assigneeIds: defaults.assigneeIds } : {}),
    ...scopeFilter,
  };

  const filtered = useMemo(() => {
    return issues.filter((issue) => matchesFilter(issue, prefs.filter) && (!scopeFilter || matchesFilter(issue, scopeFilter))
      && (prefs.showSubIssues || !issue.parentId)
      && (!CLOSED.includes(issue.statusCategory) || prefs.showCompleted === 'all'
        || (prefs.showCompleted === 'week' && (issue.completedAt ?? issue.canceledAt ?? 0) > weekAgo)));
  }, [issues, prefs.filter, prefs.showCompleted, prefs.showSubIssues, scopeFilter, weekAgo]);
  const groups = useGroups(filtered, prefs.groupBy, prefs.order, teamId);
  // Custom values aren't set from the create dialog; a field group's "new issue" starts without one.
  const onCreate = allowCreate && ws.can('issues.create')
    ? ({ customFields: _cf, ...d }: Group['defaults']) => openCreate({ ...defaults, ...d, teamId: teamId ?? defaults?.teamId })
    : undefined;
  const f = prefs.filter;
  const customActive = Object.values(f.customFields ?? {}).filter((v) => v.length).length;
  const activeFilters = Object.entries(f).filter(([k, v]) => k !== 'customFields' && (Array.isArray(v) ? v.length : v)).length + customActive;
  // Custom field filter options, encoded as `${fieldId}|${key}` (key: o:<option>, null, set, true, false).
  const fieldDefs = ws.fields.filter((d) => !teamId || d.teamIds.length === 0 || d.teamIds.includes(teamId));
  const fieldOptions = fieldDefs.flatMap((d) => {
    const opt = (key: string, label: string) => ({ value: `${d.id}|${key}`, label: `${d.name}: ${label}`, keywords: [d.name] });
    if (d.type === 'select') return [...d.options.map((o) => opt(`o:${o.id}`, o.name)), opt('null', 'Not set')];
    if (d.type === 'checkbox') return [opt('true', 'Checked'), opt('false', 'Unchecked')];
    return [opt('set', 'Has a value'), opt('null', 'Empty')];
  });
  const keyValues = (key: string): (string | boolean | null)[] =>
    key === 'null' ? [null] : key === 'set' ? ['__set'] : key === 'true' ? [true] : key === 'false' ? [false, null] : [key.slice(2)];
  const selectedFieldKeys = fieldDefs.flatMap((d) => {
    const vals = f.customFields?.[d.id] ?? [];
    return fieldOptions.filter((o) => o.value.startsWith(`${d.id}|`)).filter((o) => keyValues(o.value.split('|')[1]!).every((v) => vals.includes(v))).map((o) => o.value);
  });
  const toggleField = (encoded: string) => {
    const [fieldId, key] = encoded.split('|') as [string, string];
    const cur = f.customFields?.[fieldId] ?? [];
    const vals = keyValues(key);
    const on = vals.every((v) => cur.includes(v));
    const next = on ? cur.filter((v) => !vals.includes(v as never)) : [...new Set([...cur, ...vals])];
    setPrefs({ filter: { ...f, customFields: { ...f.customFields, [fieldId]: next } } });
  };
  const toggleIn = <K extends keyof IssueFilter>(k: K, v: unknown) => {
    const cur = (f[k] as unknown[] | undefined) ?? [];
    setPrefs({ filter: { ...f, [k]: cur.includes(v) ? cur.filter((x) => x !== v) : [...cur, v] } });
  };
  const toggleStatus = (key: string) => {
    const cur = selectedStatuses(ws.statuses, f);
    const next = cur.includes(key) ? cur.filter((x) => x !== key) : [...cur, key];
    setPrefs({ filter: { ...f, statusIds: statusIdsFor(ws.statuses, next), statusCategories: [] } });
  };
  const btn = 'inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-sm text-fg-muted hover:bg-hover hover:text-fg';

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex min-h-11 shrink-0 items-center gap-2 border-b border-border px-4">
        {icon}
        <h1 className="min-w-0 truncate font-semibold">{title}</h1>
        <span className="text-sm text-fg-subtle">{filtered.length}</span>
        <div className="ml-auto flex shrink-0 items-center gap-1">
          {actions}
          <Button variant="ghost" onClick={() => setSaving(true)}><BookmarkPlus size={14} />Save view</Button>
          <div className="flex rounded-md border border-border p-0.5" role="radiogroup" aria-label="Layout"
            onKeyDown={(event) => {
              const step = event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1
                : event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : 0;
              if (!step) return;
              event.preventDefault();
              const next = (layoutOptions.indexOf(prefs.layout) + step + layoutOptions.length) % layoutOptions.length;
              setPrefs({ layout: layoutOptions[next] });
              event.currentTarget.querySelectorAll('button')[next]?.focus();
            }}>
            {layoutOptions.map((layout) => {
              const Icon = layouts[layout];
              return <button key={layout} role="radio" tabIndex={prefs.layout === layout ? 0 : -1}
                aria-checked={prefs.layout === layout} onClick={() => setPrefs({ layout })}
                className={cn('rounded px-1.5 py-0.5', prefs.layout === layout ? 'bg-active text-fg' : 'text-fg-muted hover:bg-hover')}
                aria-label={`${layout} layout`} title={layout}><Icon size={14} /></button>;
            })}
          </div>
        </div>
      </header>
      {subheader}
      <div className="flex min-h-10 shrink-0 flex-wrap items-center gap-1 border-b border-border px-3 py-1">
        {!teamId && !ws.singleTeam && <Picker
          multi placeholder="Filter by project…" value={f.teamIds ?? []} onChange={(value) => toggleIn('teamIds', value)}
          options={ws.teams.map((team) => ({ value: team.id, label: team.name }))}
          trigger={<button className={btn}>Team{f.teamIds?.length ? ` · ${f.teamIds.length}` : ''}</button>}
        />}
        <Picker
          multi placeholder="Filter by status…" value={selectedStatuses(ws.statuses, f)}
          onChange={toggleStatus}
          options={statusOptions(ws.statuses)}
          trigger={<button className={btn}><Filter size={13} />Status{selectedStatuses(ws.statuses, f).length ? ` · ${selectedStatuses(ws.statuses, f).length}` : ''}</button>}
        />
        <Picker
          multi placeholder="Filter by priority…" value={(f.priorities ?? []).map(String)}
          onChange={(v) => toggleIn('priorities', Number(v))}
          options={PRIORITY_ORDER.map((p) => ({ value: String(p), label: PRIORITY_LABEL[p], icon: <PriorityIcon priority={p} /> }))}
          trigger={<button className={btn}>Priority{f.priorities?.length ? ` · ${f.priorities.length}` : ''}</button>}
        />
        <Picker
          multi placeholder="Filter by assignee…" value={(f.assigneeIds ?? []).map((x) => x ?? '__none')}
          onChange={(v) => toggleIn('assigneeIds', v === '__none' ? null : v)}
          options={[{ value: '__none', label: 'Unassigned' }, ...ws.members.map((m) => ({ value: m.userId, label: m.displayName, icon: <Avatar id={m.userId} name={m.displayName} photoURL={m.photoURL} /> }))]}
          trigger={<button className={btn}>Assignee{f.assigneeIds?.length ? ` · ${f.assigneeIds.length}` : ''}</button>}
        />
        <Picker
          multi placeholder="Filter by label…" value={f.labelIds ?? []}
          onChange={(v) => toggleIn('labelIds', v)}
          options={ws.labels.map((l) => ({ value: l.id, label: l.name, icon: <LabelDot color={l.color} /> }))}
          trigger={<button className={btn}>Label{f.labelIds?.length ? ` · ${f.labelIds.length}` : ''}</button>}
        />
        {fieldOptions.length > 0 && <Picker
          multi placeholder="Filter by custom field…" value={selectedFieldKeys}
          onChange={(v) => toggleField(v)}
          options={fieldOptions}
          trigger={<button className={btn}>Fields{customActive ? ` · ${customActive}` : ''}</button>}
        />}
        <input
          value={f.text ?? ''}
          onChange={(e) => setPrefs({ filter: { ...f, text: e.target.value } })}
          placeholder="Filter by title or ID…"
          aria-label="Filter by text"
          className="h-7 w-44 rounded-md border border-transparent bg-transparent px-2 text-sm outline-none hover:border-border focus:border-accent"
        />
        {activeFilters > 0 && <button className={btn} onClick={() => setPrefs({ filter: {} })}><X size={13} />Clear</button>}
        <div className="ml-auto flex items-center gap-1">
          {(prefs.layout === 'list' || prefs.layout === 'board') && (
            <Picker
              placeholder="Group by…" value={prefs.groupBy}
              onChange={(v) => setPrefs({ groupBy: v as GroupBy })}
              options={[
                ...groupingOptions.map((value) => ({ value, label: value === 'none' ? 'No grouping' : value[0]!.toUpperCase() + value.slice(1) })),
                ...fieldDefs.filter((d) => d.type === 'select').map((d) => ({ value: `field:${d.id}`, label: d.name })),
              ]}
              trigger={<button className={btn}>Group: {prefs.groupBy.startsWith('field:') ? ws.fields.find((d) => `field:${d.id}` === prefs.groupBy)?.name ?? 'none' : prefs.groupBy}</button>}
            />
          )}
          {prefs.layout !== 'calendar' && (
            <Picker
              placeholder="Order by…" value={prefs.order}
              onChange={(v) => setPrefs({ order: v as IssueOrder })}
              options={[
                { value: 'manual', label: 'Manual' }, { value: 'priority', label: 'Priority' }, { value: 'updatedAt', label: 'Last updated' }, { value: 'createdAt', label: 'Created' }, { value: 'dueDate', label: 'Due date' },
                ...fieldDefs.map((d) => ({ value: `field:${d.id}`, label: d.name })),
              ]}
              trigger={<button className={btn}>Order: {prefs.order.startsWith('field:') ? ws.fields.find((d) => `field:${d.id}` === prefs.order)?.name ?? 'manual' : prefs.order}</button>}
            />
          )}
          <Picker placeholder="Closed issues…" value={prefs.showCompleted}
            onChange={(value) => setPrefs({ showCompleted: value as ViewDisplay['showCompleted'] })}
            options={[...completionOptions]} align="end"
            trigger={<button className={btn}>Closed: {completionOptions.find((option) => option.value === prefs.showCompleted)?.label}</button>}
          />
        </div>
      </div>
      <div className="min-h-0 flex-1">
        {loading ? (
          <ListSkeleton />
        ) : prefs.layout === 'calendar' ? (
          <Calendar issues={filtered} />
        ) : filtered.length === 0 ? (
          <EmptyState
            title={activeFilters ? 'No issues match these filters' : emptyText ?? 'No issues yet'}
            body={activeFilters ? 'Try removing a filter.' : allowCreate && ws.can('issues.create') ? 'Press C to create an issue.' : undefined}
          />
        ) : prefs.layout === 'board' ? (
          <IssueBoard groups={groups} onCreate={onCreate} manualOrder={prefs.order === 'manual'} />
        ) : (
          <IssueList groups={groups} onCreate={onCreate} />
        )}
      </div>
      {saving && <SaveViewDialog title={title} prefs={prefs} sourceFilter={sourceFilter} onClose={() => setSaving(false)} />}
    </div>
  );
}

function SaveViewDialog({ title, prefs, sourceFilter, onClose }: { title: string; prefs: ViewPrefs; sourceFilter: IssueFilter; onClose: () => void }) {
  const ws = useWorkspace();
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [shared, setShared] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const mayShare = atLeast(ws.me.role, 'member');

  const submit = async () => {
    if (!name.trim() || busy) return;
    setBusy(true);
    setError('');
    try {
      const display = {
        layout: prefs.layout, groupBy: prefs.groupBy, orderBy: prefs.order, showCompleted: prefs.showCompleted, showSubIssues: prefs.showSubIssues,
      } satisfies ViewDisplay;
      const id = await saveView(ws, { name, shared, filters: prefs.filter, display, sourceFilter });
      onClose();
      navigate(`/${ws.workspace.id}/view/${id}`);
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }} title="Save view" className="max-w-md"
      description={`Save the current filters and layout from ${title}.`}>
      <form className="space-y-3 p-4" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
        <Field label="Name"><input className={inputCls} value={name} placeholder={title} autoFocus required maxLength={120} onChange={(event) => setName(event.target.value)} /></Field>
        {mayShare ? <Field label="Visibility">
          <select className={inputCls} value={shared ? 'shared' : 'private'} onChange={(event) => setShared(event.target.value === 'shared')}>
            <option value="private">Private · only you</option><option value="shared">Shared · workspace members</option>
          </select>
        </Field> : <p className="text-sm text-fg-muted">Only you can open this view.</p>}
        {error && <p className="text-sm text-danger" role="alert">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button disabled={busy} onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={busy || !name.trim()}>Save view</Button>
        </div>
      </form>
    </Dialog>
  );
}
