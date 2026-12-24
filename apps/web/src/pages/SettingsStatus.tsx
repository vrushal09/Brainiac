import { useState } from 'react';
import { ArrowDown, ArrowUp, Check, Plus, Trash2 } from 'lucide-react';
import { Popover } from 'radix-ui';
import { toast } from 'sonner';
import { ACTIVE_STATUS_CATEGORIES, STATUS_CATEGORY_LABEL, workspaceStatuses, type StatusAction, type StatusCategory, type WorkflowStatus } from '@brainiac/domain';
import { useWorkspace } from '@/data/workspace';
import { api, errorMessage } from '@/lib/api';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Field, inputCls } from '@/components/ui/misc';
import { LabelDot, StatusIcon } from '@/components/ui/icons';

const COLORS = ['#EF4444', '#F97316', '#EAB308', '#22C55E', '#14B8A6', '#3B82F6', '#FD5F8E', '#38BDF8', '#EC4899', '#64748B'];

function ColorPicker({ value, onChange, label }: { value: string; onChange: (c: string) => void; label: string }) {
  const [open, setOpen] = useState(false);
  const [custom, setCustom] = useState(value);
  const valid = /^#[0-9a-f]{6}$/i.test(custom);
  const pick = (c: string) => { setOpen(false); if (c.toUpperCase() !== value.toUpperCase()) onChange(c.toUpperCase()); };
  return (
    <Popover.Root open={open} onOpenChange={(o) => { setOpen(o); if (o) setCustom(value); }}>
      <Popover.Trigger asChild>
        <button type="button" className="flex h-8 items-center gap-2 rounded-md border border-border px-2" aria-label={label}><LabelDot color={value} /></button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="end" sideOffset={4} className="z-50 w-52 animate-in space-y-3 rounded-lg bg-elevated p-3 shadow-pop">
          <div className="grid grid-cols-5 gap-2">
            {COLORS.map((c) => (
              <button key={c} type="button" onClick={() => pick(c)} title={c} aria-label={c} aria-pressed={c === value.toUpperCase()}
                className={cn('h-7 w-7 rounded-full border-2 border-transparent', c === value.toUpperCase() && 'border-fg')} style={{ background: c }} />
            ))}
          </div>
          <div className="border-t border-border pt-2">
            <p className="mb-1.5 text-xs text-fg-subtle">Custom color</p>
            <div className="flex items-center gap-1.5">
              <input type="color" aria-label="Choose a custom color" value={valid ? custom : '#000000'} onChange={(e) => setCustom(e.target.value)} className="h-8 w-9 shrink-0 cursor-pointer rounded border border-border bg-transparent p-0.5" />
              <input aria-label="Color code" maxLength={7} value={custom} onChange={(e) => setCustom(e.target.value.trim())}
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); if (valid) pick(custom); } }} className={cn(inputCls, 'h-8 min-w-0 flex-1 font-mono text-xs')} />
              <Button size="icon" variant="primary" aria-label="Use custom color" disabled={!valid} onClick={() => pick(custom)}><Check size={13} /></Button>
            </div>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** The statuses an issue moves through: one list for the workspace, the same in every project. */
export function StatusSettings() {
  const ws = useWorkspace();
  const statuses = workspaceStatuses(ws.statuses);
  const [name, setName] = useState('');
  const [category, setCategory] = useState<StatusCategory>('started');
  const [color, setColor] = useState(COLORS[5]!);
  const [removing, setRemoving] = useState<WorkflowStatus | null>(null);
  const workspaceId = ws.workspace.id;
  const change = async (input: StatusAction) => {
    try { await api.statuses(input); return true; } catch (e) { toast.error(errorMessage(e)); return false; }
  };
  const move = (i: number, dir: -1 | 1) => {
    const ids = statuses.map((s) => s.id);
    [ids[i], ids[i + dir]] = [ids[i + dir]!, ids[i]!];
    void change({ action: 'order', workspaceId, statusIds: ids });
  };
  return (
    <>
      <div className="mb-6">
        <h1 className="text-xl font-semibold">Status</h1>
        <p className="mt-1 text-sm text-fg-muted">Used by every project in this workspace. The category decides how an issue counts and can't change after creation.</p>
      </div>
      <div className="mb-6 rounded-lg border border-border bg-elevated p-4">
        <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => {
          e.preventDefault();
          if (name.trim()) void change({ action: 'add', workspaceId, name: name.trim(), category: category as Exclude<StatusCategory, 'triage'>, color }).then((ok) => { if (ok) setName(''); });
        }}>
          <Field label="New status"><input required maxLength={60} className={cn(inputCls, 'w-56')} value={name} onChange={(e) => setName(e.target.value)} /></Field>
          <Field label="Category">
            <select className={cn(inputCls, 'w-36')} value={category} onChange={(e) => setCategory(e.target.value as StatusCategory)}>
              {ACTIVE_STATUS_CATEGORIES.map((c) => <option key={c} value={c}>{STATUS_CATEGORY_LABEL[c]}</option>)}
            </select>
          </Field>
          <ColorPicker value={color} onChange={setColor} label="Status color" />
          <Button type="submit" variant="primary"><Plus size={14} />Add status</Button>
        </form>
      </div>
      <div className="divide-y divide-border rounded-lg border border-border bg-elevated">
        {statuses.map((s, i) => (
          <div key={s.id} className="flex items-center gap-3 px-4 py-2">
            <StatusIcon category={s.category} color={s.color} />
            <input
              key={s.name} defaultValue={s.name} maxLength={60} aria-label={`Name of ${s.name}`}
              onBlur={(e) => {
                const input = e.target;
                const v = input.value.trim();
                if (v && v !== s.name) void change({ action: 'update', workspaceId, statusId: s.id, name: v }).then((ok) => { if (!ok) input.value = s.name; });
                else input.value = s.name;
              }}
              className="h-7 flex-1 rounded-md bg-transparent px-1.5 hover:bg-hover focus:bg-bg focus:outline-1"
            />
            <span className="w-24 text-xs text-fg-subtle">{STATUS_CATEGORY_LABEL[s.category]}</span>
            <ColorPicker value={s.color} onChange={(c) => void change({ action: 'update', workspaceId, statusId: s.id, color: c })} label={`Color of ${s.name}`} />
            <Button size="icon" variant="ghost" aria-label={`Move ${s.name} up`} disabled={i === 0} onClick={() => move(i, -1)}><ArrowUp size={13} /></Button>
            <Button size="icon" variant="ghost" aria-label={`Move ${s.name} down`} disabled={i === statuses.length - 1} onClick={() => move(i, 1)}><ArrowDown size={13} /></Button>
            <Button size="icon" variant="ghost" aria-label={`Delete ${s.name}`} disabled={statuses.length < 2} onClick={() => setRemoving(s)}><Trash2 size={13} /></Button>
          </div>
        ))}
      </div>
      {removing && <DeleteStatus status={removing} others={statuses.filter((s) => s.id !== removing.id)} onClose={() => setRemoving(null)} />}
    </>
  );
}

function DeleteStatus({ status, others, onClose }: { status: WorkflowStatus; others: WorkflowStatus[]; onClose: () => void }) {
  const ws = useWorkspace();
  const [replacement, setReplacement] = useState(others.find((s) => s.category === status.category)?.id ?? others[0]?.id ?? '');
  const [busy, setBusy] = useState(false);
  const remove = async () => {
    setBusy(true);
    try {
      await api.statuses({ action: 'delete', workspaceId: ws.workspace.id, statusId: status.id, replacementId: replacement });
      toast.success(`Deleted ${status.name}`);
      onClose();
    } catch (e) { toast.error(errorMessage(e)); setBusy(false); }
  };
  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()} title={`Delete ${status.name}?`}>
      <form className="space-y-3 p-4" onSubmit={(e) => { e.preventDefault(); void remove(); }}>
        <Field label="Move its issues, in every project, to">
          <select className={inputCls} value={replacement} onChange={(e) => setReplacement(e.target.value)}>
            {others.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </Field>
        <div className="flex justify-end gap-2"><Button variant="ghost" disabled={busy} onClick={onClose}>Cancel</Button><Button type="submit" variant="danger" disabled={busy || !replacement}>Delete status</Button></div>
      </form>
    </Dialog>
  );
}
