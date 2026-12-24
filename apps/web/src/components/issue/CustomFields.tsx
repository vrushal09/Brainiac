import { fieldAppliesTo, validateCustomValue, type CustomFieldDef, type CustomValue, type Issue } from '@brainiac/domain';
import { toast } from 'sonner';
import { useWorkspace } from '@/data/workspace';
import { LabelDot } from '../ui/icons';
import { Picker } from '../ui/Picker';
import { usePatchIssue } from './properties';

const cell = 'h-6 w-full rounded-md bg-transparent px-1.5 text-sm hover:bg-hover focus:bg-bg focus:outline-1';

/** Rows for the issue Properties panel (inside its <dl>): one per custom field that applies to the issue's team. */
export function CustomFieldRows({ issue, disabled }: { issue: Issue; disabled: boolean }) {
  const ws = useWorkspace();
  const patch = usePatchIssue();
  const defs = ws.fields.filter((f) => fieldAppliesTo(f, issue));
  if (defs.length === 0) return null;
  const set = (def: CustomFieldDef, raw: unknown) => {
    const r = validateCustomValue(def, raw);
    if (!r.ok) { toast.error(`${def.name}: ${r.error}`); return; }
    const current = issue.customFields?.[def.id] ?? null;
    if (r.value === current) return;
    const next: Record<string, CustomValue> = { ...(issue.customFields ?? {}) };
    if (r.value === null) delete next[def.id]; else next[def.id] = r.value;
    patch(issue, { customFields: next });
  };
  return (
    <>
      {defs.map((def) => {
        const value = issue.customFields?.[def.id] ?? null;
        return [
          <dt key={`${def.id}-t`} className="truncate text-fg-subtle" title={def.description || def.name}>{def.name}</dt>,
          <dd key={`${def.id}-d`}><FieldEditor def={def} value={value} disabled={disabled} onChange={(v) => set(def, v)} /></dd>,
        ];
      })}
    </>
  );
}

function FieldEditor({ def, value, disabled, onChange }: { def: CustomFieldDef; value: CustomValue; disabled: boolean; onChange: (v: unknown) => void }) {
  const key = `${def.id}:${String(value)}`; // remount inputs when the value changes elsewhere
  switch (def.type) {
    case 'checkbox':
      return <input type="checkbox" aria-label={def.name} checked={value === true} disabled={disabled} onChange={(e) => onChange(e.target.checked)} className="ml-1.5 accent-[var(--brainiac-accent)]" />;
    case 'select': {
      const cur = def.options.find((o) => o.id === value);
      return (
        <Picker
          value={cur?.id ?? null}
          onChange={(v) => onChange(v === cur?.id ? null : v)}
          options={def.options.map((o) => ({ value: o.id, label: o.name, icon: <LabelDot color={o.color} /> }))}
          trigger={
            <button type="button" disabled={disabled} aria-label={`${def.name}: ${cur?.name ?? 'Not set'}`} className="inline-flex h-6 max-w-full items-center gap-1.5 rounded-md px-1.5 text-sm text-fg-muted hover:bg-hover hover:text-fg">
              {cur ? <><LabelDot color={cur.color} /><span className="truncate">{cur.name}</span></> : <span className="text-fg-subtle">Not set</span>}
            </button>
          }
        />
      );
    }
    case 'date':
      return <input key={key} type="date" aria-label={def.name} disabled={disabled} defaultValue={typeof value === 'string' ? value : ''} onChange={(e) => onChange(e.target.value)} className={cell} />;
    case 'number':
      return <input key={key} type="number" aria-label={def.name} disabled={disabled} defaultValue={typeof value === 'number' ? value : ''} placeholder="—" onBlur={(e) => onChange(e.target.value)} className={cell} />;
    case 'url':
      return (
        <div className="flex items-center gap-1">
          <input key={key} type="url" aria-label={def.name} disabled={disabled} defaultValue={typeof value === 'string' ? value : ''} placeholder="https://" onBlur={(e) => onChange(e.target.value.trim())} className={cell} />
          {typeof value === 'string' && <a href={value} target="_blank" rel="noopener noreferrer nofollow" className="shrink-0 text-xs text-accent-text hover:underline" aria-label={`Open ${def.name}`}>Open</a>}
        </div>
      );
    case 'text':
      return <input key={key} type="text" maxLength={2000} aria-label={def.name} disabled={disabled} defaultValue={typeof value === 'string' ? value : ''} placeholder="—" onBlur={(e) => onChange(e.target.value)} className={cell} />;
  }
}
