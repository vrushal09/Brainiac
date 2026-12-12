import { z } from 'zod';
import { colorSchema, dateOnlySchema, idSchema, type Issue } from './model.js';

/** Workspace-defined issue fields. Values live in `issue.customFields[definitionId]`. */
export const CUSTOM_FIELD_TYPES = ['text', 'number', 'select', 'date', 'checkbox', 'url'] as const;
export type CustomFieldType = (typeof CUSTOM_FIELD_TYPES)[number];
export const MAX_CUSTOM_FIELDS = 50;

export interface CustomFieldOption { id: string; name: string; color: string }
export interface CustomFieldDef {
  id: string;
  name: string;
  description: string;
  type: CustomFieldType;
  /** Select options; empty for other types. */
  options: CustomFieldOption[];
  /** Teams where the field applies; empty = every team. */
  teamIds: string[];
  position: number;
  createdAt: number;
  updatedAt: number;
  archivedAt: number | null;
}

const option = z.strictObject({ id: idSchema, name: z.string().trim().min(1).max(60), color: colorSchema });
export const customFieldInput = z.strictObject({
  name: z.string().trim().min(1).max(60),
  description: z.string().max(500).default(''),
  type: z.enum(CUSTOM_FIELD_TYPES),
  options: z.array(option).max(50).default([]),
  teamIds: z.array(idSchema).max(50).default([]),
}).superRefine((d, ctx) => {
  if (d.type === 'select' && d.options.length === 0) ctx.addIssue({ code: 'custom', path: ['options'], message: 'Add at least one option' });
  if (d.type !== 'select' && d.options.length > 0) ctx.addIssue({ code: 'custom', path: ['options'], message: 'Only select fields have options' });
  if (new Set(d.options.map((o) => o.id)).size !== d.options.length) ctx.addIssue({ code: 'custom', path: ['options'], message: 'Duplicate option' });
  if (new Set(d.options.map((o) => o.name.toLowerCase())).size !== d.options.length) ctx.addIssue({ code: 'custom', path: ['options'], message: 'Option names must be unique' });
});
export type CustomFieldInput = z.input<typeof customFieldInput>;

export type CustomValue = string | number | boolean | null;

/** Normalizes a value for a field, or returns an error message. `null` clears the field. */
export function validateCustomValue(def: Pick<CustomFieldDef, 'type' | 'options'>, raw: unknown): { ok: true; value: CustomValue } | { ok: false; error: string } {
  if (raw === null || raw === undefined || raw === '') return { ok: true, value: null };
  switch (def.type) {
    case 'text': return typeof raw === 'string' && raw.length <= 2000 ? { ok: true, value: raw } : { ok: false, error: 'Text up to 2,000 characters' };
    case 'number': {
      const n = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : NaN;
      return Number.isFinite(n) ? { ok: true, value: n } : { ok: false, error: 'Enter a number' };
    }
    case 'checkbox': return typeof raw === 'boolean' ? { ok: true, value: raw } : { ok: false, error: 'Checked or not' };
    case 'date': return dateOnlySchema.safeParse(raw).success ? { ok: true, value: raw as string } : { ok: false, error: 'Use YYYY-MM-DD' };
    case 'select': return typeof raw === 'string' && def.options.some((o) => o.id === raw) ? { ok: true, value: raw } : { ok: false, error: 'Pick one of the options' };
    case 'url': {
      if (typeof raw !== 'string' || raw.length > 2000) return { ok: false, error: 'Enter a link' };
      try {
        const u = new URL(raw);
        return u.protocol === 'https:' || u.protocol === 'http:' ? { ok: true, value: u.toString() } : { ok: false, error: 'Links must start with http(s)://' };
      } catch {
        return { ok: false, error: 'Enter a valid link' };
      }
    }
  }
}

export const fieldAppliesTo = (def: Pick<CustomFieldDef, 'teamIds' | 'archivedAt'>, issue: Pick<Issue, 'teamId'>) =>
  def.archivedAt === null && (def.teamIds.length === 0 || def.teamIds.includes(issue.teamId));

/**
 * Applies a custom-value patch from an untrusted caller (REST, MCP, callables): every key must be an
 * active field that applies to the issue's team, values are normalized by type, `null` clears a value,
 * and keys not in the patch are kept. Values of archived or out-of-scope fields already stored stay.
 */
export function applyCustomValues(
  defs: CustomFieldDef[],
  teamId: string,
  current: Record<string, CustomValue> | undefined,
  patch: Record<string, unknown>,
): { ok: true; value: Record<string, CustomValue> } | { ok: false; error: string } {
  const next: Record<string, CustomValue> = { ...current };
  for (const [id, raw] of Object.entries(patch)) {
    const def = defs.find((d) => d.id === id);
    if (!def || !fieldAppliesTo(def, { teamId })) return { ok: false, error: `Unknown custom field "${id.slice(0, 64)}" for this team` };
    const r = validateCustomValue(def, raw);
    if (!r.ok) return { ok: false, error: `${def.name}: ${r.error}` };
    if (r.value === null) delete next[id];
    else next[id] = r.value;
  }
  return { ok: true, value: next };
}

/**
 * Orders issues by one custom field: unset values last; numbers and dates ascending; select by option
 * order; checked before unchecked; text and links alphabetically. Ties fall back to `tieBreak`.
 */
export function compareByCustomField(def: Pick<CustomFieldDef, 'id' | 'type' | 'options'>, tieBreak: (a: Issue, b: Issue) => number) {
  const rank = new Map(def.options.map((o, i) => [o.id, i]));
  const key = (i: Issue): number | string | null => {
    const v = i.customFields?.[def.id];
    if (v === null || v === undefined || v === '') return null;
    if (def.type === 'number') return typeof v === 'number' ? v : null;
    if (def.type === 'select') return rank.get(String(v)) ?? null;
    if (def.type === 'checkbox') return v === true ? 0 : null;
    return String(v);
  };
  return (a: Issue, b: Issue): number => {
    const ka = key(a), kb = key(b);
    if (ka === null || kb === null) return ka === kb ? tieBreak(a, b) : ka === null ? 1 : -1;
    const c = typeof ka === 'number' && typeof kb === 'number' ? ka - kb : String(ka).localeCompare(String(kb));
    return c || tieBreak(a, b);
  };
}

/** Converts a CSV/text cell to a raw value for {@link validateCustomValue}: select by option name or id, checkbox yes/no. */
export function customValueFromText(def: Pick<CustomFieldDef, 'type' | 'options'>, text: string): unknown {
  const t = text.trim();
  if (t === '') return null;
  switch (def.type) {
    case 'select':
      return def.options.find((o) => o.name.toLowerCase() === t.toLowerCase())?.id ?? def.options.find((o) => o.id === t)?.id ?? t;
    case 'checkbox': {
      const v = t.toLowerCase();
      return ['true', 'yes', 'y', '1', 'x', '✓'].includes(v) ? true : ['false', 'no', 'n', '0'].includes(v) ? false : t;
    }
    case 'number':
      return /^-?\d+(?:\.\d+)?$/.test(t) ? Number(t) : t;
    default:
      return t;
  }
}

/** Finds the field a `Custom: <name>` header refers to: exact name (case-insensitive) or the export's `Name (id)` form. */
export function fieldForHeader<T extends Pick<CustomFieldDef, 'id' | 'name'>>(defs: readonly T[], header: string): T | undefined {
  const byId = /\(([A-Za-z0-9_-]{1,128})\)$/.exec(header)?.[1];
  return (byId && defs.find((d) => d.id === byId)) || defs.find((d) => d.name.toLowerCase() === header.toLowerCase());
}
