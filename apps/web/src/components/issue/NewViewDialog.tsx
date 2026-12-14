import { useState } from 'react';
import { useNavigate } from 'react-router';
import { ACTIVE_STATUS_CATEGORIES, PRIORITY_LABEL, atLeast, type IssueFilter, type Team, type ViewDisplay } from '@yg/domain';
import { saveView } from '@/data/views';
import { useWorkspace } from '@/data/workspace';
import { useProjectScope } from '@/data/project-scope';
import { errorMessage } from '@/lib/api';
import { Avatar } from '../ui/Avatar';
import { Button } from '../ui/Button';
import { Dialog } from '../ui/Dialog';
import { LabelDot, PriorityIcon, StatusIcon } from '../ui/icons';
import { Field, inputCls } from '../ui/misc';
import { Picker, type PickerOption } from '../ui/Picker';
import { ProjectIcon } from '../ui/ProjectIcon';
import { PRIORITY_ORDER } from './properties';

const CATEGORY_LABEL = { triage: 'Triage', backlog: 'Backlog', unstarted: 'Todo', started: 'In progress', blocked: 'Blocked', completed: 'Done', canceled: 'Canceled' } as const;
const LAYOUTS = [['list', 'List'], ['board', 'Board'], ['calendar', 'Calendar']] as const;

function Filter({ label, selected, options, onToggle }: { label: string; selected: string[]; options: PickerOption[]; onToggle: (value: string) => void }) {
  const names = options.filter((o) => selected.includes(o.value)).map((o) => o.label);
  return (
    <Picker multi placeholder={`Filter by ${label.toLowerCase()}…`} value={selected} onChange={onToggle} options={options}
      trigger={<button type="button" className="flex h-8 w-full items-center gap-2 rounded-md border border-border px-2.5 text-left text-sm hover:bg-hover">
        <span className="w-20 shrink-0 text-fg-muted">{label}</span>
        <span className={names.length ? 'truncate' : 'text-fg-subtle'}>{names.length ? names.join(', ') : 'Any'}</span>
      </button>} />
  );
}

/** Builds a saved view from a choice of filters; inside a project it is that project's view. */
export function NewViewDialog({ onClose }: { onClose: () => void }) {
  const ws = useWorkspace();
  const { project, base } = useProjectScope();
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [shared, setShared] = useState(false);
  const [layout, setLayout] = useState<ViewDisplay['layout']>('list');
  const [picked, setPicked] = useState<Record<'projects' | 'statuses' | 'priorities' | 'assignees' | 'labels', string[]>>({ projects: [], statuses: [], priorities: [], assignees: [], labels: [] });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const toggle = (key: keyof typeof picked) => (value: string) =>
    setPicked((p) => ({ ...p, [key]: p[key].includes(value) ? p[key].filter((v) => v !== value) : [...p[key], value] }));

  const submit = async () => {
    if (!name.trim() || busy) return;
    setBusy(true);
    setError('');
    try {
      const teamIds = project ? [project.id] : picked.projects;
      const filters: IssueFilter = {
        ...(teamIds.length > 1 ? { teamIds } : {}),
        ...(picked.statuses.length ? { statusCategories: picked.statuses as IssueFilter['statusCategories'] } : {}),
        ...(picked.priorities.length ? { priorities: picked.priorities.map(Number) as IssueFilter['priorities'] } : {}),
        ...(picked.assignees.length ? { assigneeIds: picked.assignees.map((a) => (a === '__none' ? null : a)) } : {}),
        ...(picked.labels.length ? { labelIds: picked.labels } : {}),
      };
      const id = await saveView(ws, {
        name, shared, filters,
        // One project is the view's scope, so it is listed with that project.
        sourceFilter: teamIds.length === 1 ? { teamIds } : {},
        display: { layout, groupBy: 'status', orderBy: 'manual', showCompleted: 'all', showSubIssues: true },
      });
      onClose();
      navigate(`${base}/view/${id}`);
    } catch (failure) {
      setError(errorMessage(failure));
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }} title="Create view" className="max-w-md">
      <form className="space-y-3 p-4" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <Field label="Name"><input className={inputCls} value={name} autoFocus required maxLength={120} onChange={(e) => setName(e.target.value)} /></Field>
        <div className="space-y-1.5">
          <span className="block text-sm font-medium">Filters</span>
          {!project && !ws.singleTeam && <Filter label="Project" selected={picked.projects} onToggle={toggle('projects')}
            options={ws.teams.map((t: Team) => ({ value: t.id, label: t.name, icon: <ProjectIcon project={t} size={14} /> }))} />}
          <Filter label="Status" selected={picked.statuses} onToggle={toggle('statuses')}
            options={ACTIVE_STATUS_CATEGORIES.map((c) => ({ value: c, label: CATEGORY_LABEL[c], icon: <StatusIcon category={c} color="var(--yg-fg-muted)" /> }))} />
          <Filter label="Priority" selected={picked.priorities} onToggle={toggle('priorities')}
            options={PRIORITY_ORDER.map((p) => ({ value: String(p), label: PRIORITY_LABEL[p], icon: <PriorityIcon priority={p} /> }))} />
          <Filter label="Assignee" selected={picked.assignees} onToggle={toggle('assignees')}
            options={[{ value: '__none', label: 'Unassigned' }, ...ws.members.map((m) => ({ value: m.userId, label: m.displayName, icon: <Avatar id={m.userId} name={m.displayName} photoURL={m.photoURL} /> }))]} />
          <Filter label="Label" selected={picked.labels} onToggle={toggle('labels')}
            options={ws.labels.map((l) => ({ value: l.id, label: l.name, icon: <LabelDot color={l.color} /> }))} />
        </div>
        <Field label="Layout">
          <select className={inputCls} value={layout} onChange={(e) => setLayout(e.target.value as ViewDisplay['layout'])}>
            {LAYOUTS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </Field>
        {atLeast(ws.me.role, 'member') && (
          <Field label="Visibility">
            <select className={inputCls} value={shared ? 'shared' : 'private'} onChange={(e) => setShared(e.target.value === 'shared')}>
              <option value="private">Private · only you</option><option value="shared">Shared · workspace members</option>
            </select>
          </Field>
        )}
        {error && <p className="text-sm text-danger" role="alert">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button disabled={busy} onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={busy || !name.trim()}>Create view</Button>
        </div>
      </form>
    </Dialog>
  );
}
