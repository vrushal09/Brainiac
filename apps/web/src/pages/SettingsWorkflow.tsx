import { useState } from 'react';
import { collection, doc, setDoc, updateDoc, writeBatch } from '@yg/localdb/client';
import { ArrowDown, ArrowUp, Archive, Plus, Trash2, X } from 'lucide-react';
import { toast } from 'sonner';
import {
  CUSTOM_FIELD_TYPES, MAX_CUSTOM_FIELDS, ACTIVE_STATUS_CATEGORIES, STATUS_CATEGORIES, customFieldInput,
  type CustomFieldDef, type CustomFieldOption, type CustomFieldType, type StatusCategory, type WorkflowStatus,
} from '@yg/domain';
import { useWorkspace } from '@/data/workspace';
import { api, errorMessage } from '@/lib/api';
import { db } from '@/lib/local';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { EmptyState, Field, inputCls } from '@/components/ui/misc';
import { Picker } from '@/components/ui/Picker';
import { LabelDot, StatusIcon } from '@/components/ui/icons';

export const COLORS = ['#EF4444', '#F97316', '#EAB308', '#22C55E', '#14B8A6', '#3B82F6', '#2D72BD', '#38BDF8', '#EC4899', '#64748B'];
const CATEGORY_LABEL: Record<StatusCategory, string> = {
  triage: 'Triage', backlog: 'Backlog', unstarted: 'Unstarted', started: 'Started', blocked: 'Blocked', completed: 'Completed', canceled: 'Canceled',
};
const TYPE_LABEL: Record<CustomFieldType, string> = { text: 'Text', number: 'Number', select: 'Select', date: 'Date', checkbox: 'Checkbox', url: 'Link' };

const Heading = ({ children, sub }: { children: React.ReactNode; sub: string }) => (
  <div className="mb-6"><h1 className="text-xl font-semibold">{children}</h1><p className="mt-1 text-sm text-fg-muted">{sub}</p></div>
);
const Card = ({ children, className }: { children: React.ReactNode; className?: string }) => <div className={cn('rounded-lg border border-border bg-elevated', className)}>{children}</div>;

function ColorPicker({ value, onChange, label }: { value: string; onChange: (c: string) => void; label: string }) {
  return (
    <Picker value={value} onChange={onChange} options={COLORS.map((c) => ({ value: c, label: c, icon: <LabelDot color={c} /> }))}
      trigger={<button type="button" className="flex h-8 items-center gap-2 rounded-md border border-border px-2" aria-label={label}><LabelDot color={value} /></button>} />
  );
}

/* ───────────────────────────── Workflow (statuses per team) ───────────────────────────── */

export function WorkflowSettings() {
  const ws = useWorkspace();
  const [teamId, setTeamId] = useState(ws.teams[0]?.id ?? '');
  const statuses = ws.statusesByTeam.get(teamId) ?? [];
  const [name, setName] = useState('');
  const [category, setCategory] = useState<StatusCategory>('started');
  const [color, setColor] = useState(COLORS[5]!);
  const [removing, setRemoving] = useState<WorkflowStatus | null>(null);
  const base = `workspaces/${ws.workspace.id}/statuses`;

  const add = async () => {
    // Place it after the last status of the same category so groups stay in workflow order.
    const sameCat = statuses.filter((s) => s.category === category);
    const order = STATUS_CATEGORIES.indexOf(category);
    const before = sameCat.at(-1) ?? [...statuses].reverse().find((s) => STATUS_CATEGORIES.indexOf(s.category) < order);
    const next = statuses[before ? statuses.indexOf(before) + 1 : 0];
    const position = before && next ? (before.position + next.position) / 2 : before ? before.position + 1 : next ? next.position - 1 : 0;
    const ref = doc(collection(db, base));
    try {
      await setDoc(ref, { id: ref.id, teamId, name: name.trim(), category, color, position, description: '' });
      setName('');
      toast.success('Status added');
    } catch (e) { toast.error(errorMessage(e)); }
  };
  const update = (s: WorkflowStatus, patch: Partial<WorkflowStatus>) =>
    updateDoc(doc(db, `${base}/${s.id}`), patch).catch((e) => toast.error(errorMessage(e)));
  const move = async (i: number, dir: -1 | 1) => {
    const a = statuses[i]; const b = statuses[i + dir];
    if (!a || !b) return;
    const batch = writeBatch(db);
    batch.update(doc(db, `${base}/${a.id}`), { position: b.position });
    batch.update(doc(db, `${base}/${b.id}`), { position: a.position });
    await batch.commit().catch((e) => toast.error(errorMessage(e)));
  };

  if (ws.teams.length === 0) return <EmptyState title="No workflow yet" body="You don't have access to any issues in this workspace." />;
  return (
    <>
      <Heading sub="The statuses an issue moves through. The category decides how an issue counts (open, in progress, done) and can't change after creation.">Workflow</Heading>
      {!ws.singleTeam && (
      <Field label="Project">
        <select className={cn(inputCls, 'mb-4 w-64')} value={teamId} onChange={(e) => setTeamId(e.target.value)}>
          {ws.teams.map((t) => <option key={t.id} value={t.id}>{t.name} ({t.key})</option>)}
        </select>
      </Field>
      )}
      <Card className="mb-6 p-4">
        <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); if (name.trim()) void add(); }}>
          <Field label="New status"><input required maxLength={60} className={cn(inputCls, 'w-56')} value={name} onChange={(e) => setName(e.target.value)} /></Field>
          <Field label="Category">
            <select className={cn(inputCls, 'w-36')} value={category} onChange={(e) => setCategory(e.target.value as StatusCategory)}>
              {ACTIVE_STATUS_CATEGORIES.map((c) => <option key={c} value={c}>{CATEGORY_LABEL[c]}</option>)}
            </select>
          </Field>
          <ColorPicker value={color} onChange={setColor} label="Status color" />
          <Button type="submit" variant="primary"><Plus size={14} />Add status</Button>
        </form>
      </Card>
      <Card className="divide-y divide-border">
        {statuses.map((s, i) => (
          <div key={s.id} className="flex items-center gap-3 px-4 py-2">
            <StatusIcon category={s.category} color={s.color} />
            <input
              key={s.name} defaultValue={s.name} maxLength={60} aria-label={`Name of ${s.name}`}
              onBlur={(e) => { const v = e.target.value.trim(); if (v && v !== s.name) void update(s, { name: v }); else e.target.value = s.name; }}
              className="h-7 flex-1 rounded-md bg-transparent px-1.5 hover:bg-hover focus:bg-bg focus:outline-1"
            />
            <span className="w-24 text-xs text-fg-subtle">{CATEGORY_LABEL[s.category]}</span>
            <ColorPicker value={s.color} onChange={(c) => void update(s, { color: c })} label={`Color of ${s.name}`} />
            <Button size="icon" variant="ghost" aria-label={`Move ${s.name} up`} disabled={i === 0} onClick={() => void move(i, -1)}><ArrowUp size={13} /></Button>
            <Button size="icon" variant="ghost" aria-label={`Move ${s.name} down`} disabled={i === statuses.length - 1} onClick={() => void move(i, 1)}><ArrowDown size={13} /></Button>
            <Button size="icon" variant="ghost" aria-label={`Delete ${s.name}`} disabled={statuses.length < 2} onClick={() => setRemoving(s)}><Trash2 size={13} /></Button>
          </div>
        ))}
      </Card>
      {removing && <DeleteStatusDialog status={removing} others={statuses.filter((s) => s.id !== removing.id)} onClose={() => setRemoving(null)} />}
    </>
  );
}

function DeleteStatusDialog({ status, others, onClose }: { status: WorkflowStatus; others: WorkflowStatus[]; onClose: () => void }) {
  const ws = useWorkspace();
  const [replacementId, setReplacementId] = useState((others.find((s) => s.category === status.category) ?? others[0])?.id ?? '');
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try {
      let moved = 0;
      for (;;) { // the server moves issues in bounded batches
        const r = await api.deleteStatus({ workspaceId: ws.workspace.id, statusId: status.id, replacementId });
        moved += r.moved;
        if (r.done) break;
      }
      toast.success(`Deleted “${status.name}”${moved ? ` and moved ${moved} issue${moved === 1 ? '' : 's'}` : ''}`);
      onClose();
    } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); }
  };
  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()} title={`Delete “${status.name}”`} description="Issues in this status move to the status you choose. This can't be undone.">
      <form className="space-y-4 p-4" onSubmit={(e) => { e.preventDefault(); void run(); }}>
        <Field label="Move issues to">
          <select className={cn(inputCls, 'w-full')} value={replacementId} onChange={(e) => setReplacementId(e.target.value)}>
            {others.map((s) => <option key={s.id} value={s.id}>{s.name} ({CATEGORY_LABEL[s.category]})</option>)}
          </select>
        </Field>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button type="submit" variant="danger" disabled={busy || !replacementId}>{busy ? 'Moving issues…' : 'Delete status'}</Button>
        </div>
      </form>
    </Dialog>
  );
}

/* ───────────────────────────── Custom fields ───────────────────────────── */

function archiveField(workspaceId: string, fieldId: string) {
  const t = Date.now();
  return updateDoc(doc(db, `workspaces/${workspaceId}/fields/${fieldId}`), { archivedAt: t, updatedAt: t });
}

export function FieldSettings() {
  const ws = useWorkspace();
  const [editing, setEditing] = useState<CustomFieldDef | 'new' | null>(null);
  const archive = async (f: CustomFieldDef) => {
    if (!confirm(`Archive “${f.name}”? It disappears from issues; stored values are kept.`)) return;
    await archiveField(ws.workspace.id, f.id).then(() => toast.success('Field archived'), (e) => toast.error(errorMessage(e)));
  };
  return (
    <>
      <Heading sub={`Extra properties on issues, shown in the issue's Properties panel. Up to ${MAX_CUSTOM_FIELDS} fields.`}>Custom fields</Heading>
      <Button variant="primary" className="mb-4" disabled={ws.fields.length >= MAX_CUSTOM_FIELDS} onClick={() => setEditing('new')}><Plus size={14} />New field</Button>
      {ws.fields.length === 0 ? (
        <EmptyState title="No custom fields" body="Add fields such as Severity, Customer or Story points." />
      ) : (
        <Card className="divide-y divide-border">
          {ws.fields.map((f) => (
            <div key={f.id} className="flex items-center gap-3 px-4 py-2.5">
              <button type="button" className="flex-1 text-left font-medium hover:underline" onClick={() => setEditing(f)}>{f.name}</button>
              <span className="text-xs text-fg-subtle">{TYPE_LABEL[f.type]}</span>
              {!ws.singleTeam && <span className="w-32 truncate text-xs text-fg-subtle">{f.teamIds.length ? f.teamIds.map((id) => ws.teamById.get(id)?.key ?? '?').join(', ') : 'All projects'}</span>}
              <Button size="icon" variant="ghost" aria-label={`Archive ${f.name}`} onClick={() => void archive(f)}><Archive size={13} /></Button>
            </div>
          ))}
        </Card>
      )}
      {editing && <FieldDialog field={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </>
  );
}

function FieldDialog({ field, onClose }: { field: CustomFieldDef | null; onClose: () => void }) {
  const ws = useWorkspace();
  const [name, setName] = useState(field?.name ?? '');
  const [description, setDescription] = useState(field?.description ?? '');
  const [type, setType] = useState<CustomFieldType>(field?.type ?? 'text');
  const [options, setOptions] = useState<CustomFieldOption[]>(field?.options ?? []);
  const [teamIds, setTeamIds] = useState<string[]>(field?.teamIds ?? []);
  const [optName, setOptName] = useState('');
  const [busy, setBusy] = useState(false);

  const addOption = () => {
    const n = optName.trim();
    if (!n) return;
    setOptions([...options, { id: crypto.randomUUID().slice(0, 8), name: n, color: COLORS[options.length % COLORS.length]! }]);
    setOptName('');
  };
  const save = async () => {
    const parsed = customFieldInput.safeParse({ name, description, type, options: type === 'select' ? options : [], teamIds });
    if (!parsed.success) { toast.error(parsed.error.issues[0]?.message ?? 'Check the field'); return; }
    setBusy(true);
    const t = Date.now();
    try {
      if (field) {
        await updateDoc(doc(db, `workspaces/${ws.workspace.id}/fields/${field.id}`), { ...parsed.data, type: field.type, updatedAt: t });
      } else {
        const ref = doc(collection(db, `workspaces/${ws.workspace.id}/fields`));
        const position = (ws.fields.at(-1)?.position ?? 0) + 1;
        await setDoc(ref, { id: ref.id, ...parsed.data, position, createdAt: t, updatedAt: t, archivedAt: null });
      }
      toast.success(field ? 'Field saved' : 'Field created');
      onClose();
    } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={field ? `Edit “${field.name}”` : 'New custom field'}>
      <form className="space-y-3 p-4" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <Field label="Name"><input required maxLength={60} className={cn(inputCls, 'w-full')} value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label="Description"><input maxLength={500} className={cn(inputCls, 'w-full')} value={description} onChange={(e) => setDescription(e.target.value)} /></Field>
        <Field label="Type">
          <select className={cn(inputCls, 'w-full')} value={type} disabled={!!field} onChange={(e) => setType(e.target.value as CustomFieldType)}>
            {CUSTOM_FIELD_TYPES.map((t) => <option key={t} value={t}>{TYPE_LABEL[t]}</option>)}
          </select>
        </Field>
        {field && <p className="text-xs text-fg-subtle">The type can't change once a field exists.</p>}
        {type === 'select' && (
          <fieldset className="space-y-1.5">
            <legend className="mb-1 text-xs font-medium text-fg-muted">Options</legend>
            {options.map((o, i) => (
              <div key={o.id} className="flex items-center gap-2">
                <ColorPicker value={o.color} label={`Color of ${o.name}`} onChange={(c) => setOptions(options.map((x, j) => (j === i ? { ...x, color: c } : x)))} />
                <input aria-label="Option name" maxLength={60} className={cn(inputCls, 'flex-1')} value={o.name} onChange={(e) => setOptions(options.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} />
                <Button size="icon" variant="ghost" type="button" aria-label={`Remove ${o.name}`} onClick={() => setOptions(options.filter((_, j) => j !== i))}><X size={13} /></Button>
              </div>
            ))}
            <div className="flex gap-2">
              <input aria-label="New option" placeholder="Add option" maxLength={60} className={cn(inputCls, 'flex-1')} value={optName}
                onChange={(e) => setOptName(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addOption(); } }} />
              <Button type="button" onClick={addOption}>Add</Button>
            </div>
            {field && <p className="text-xs text-fg-subtle">Removing an option leaves issues that used it showing “Not set”.</p>}
          </fieldset>
        )}
        {!ws.singleTeam && (
        <fieldset>
          <legend className="mb-1 text-xs font-medium text-fg-muted">Projects (none selected = all projects)</legend>
          <div className="flex flex-wrap gap-3">
            {ws.teams.map((t) => (
              <label key={t.id} className="flex items-center gap-1.5 text-sm">
                <input type="checkbox" className="accent-[var(--yg-accent)]" checked={teamIds.includes(t.id)}
                  onChange={(e) => setTeamIds(e.target.checked ? [...teamIds, t.id] : teamIds.filter((x) => x !== t.id))} />
                {t.name}
              </label>
            ))}
          </div>
        </fieldset>
        )}
        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={busy}>{field ? 'Save' : 'Create field'}</Button>
        </div>
      </form>
    </Dialog>
  );
}
