import { useEffect, useRef } from 'react';

/**
 * Global keyboard shortcuts. Keys: 'c', 'shift+p', 'mod+k', 'g i' (sequence), 'Escape'.
 * Ignored while typing in inputs/editors, and (except mod-combos/Escape) while a
 * dialog or popover is open, so pickers keep their own keyboard handling.
 */
type Handler = (e: KeyboardEvent) => void;
interface Binding { keys: string[]; handler: { current: Handler }; global: boolean; top: boolean }
const bindings = new Set<Binding>();
let pending: string | null = null;
let pendingTimer: number | undefined;

function isTyping(t: EventTarget | null) {
  const el = t as HTMLElement | null;
  if (!el) return false;
  return el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName);
}
function overlayOpen() {
  return !!document.querySelector('[role="dialog"], [data-radix-popper-content-wrapper], [role="menu"]');
}
function norm(e: KeyboardEvent): string {
  const parts: string[] = [];
  if (e.metaKey || e.ctrlKey) parts.push('mod');
  if (e.altKey) parts.push('alt');
  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  if (e.shiftKey && (e.key.length > 1 || /[a-z]/i.test(e.key))) parts.push('shift');
  parts.push(key);
  return parts.join('+');
}

function onKey(e: KeyboardEvent) {
  if (e.defaultPrevented || e.isComposing) return;
  const combo = norm(e);
  const isMod = combo.startsWith('mod+');
  const typing = isTyping(e.target);
  if (typing && !isMod && combo !== 'Escape') return;
  const blocked = overlayOpen() && !isMod;
  // Last registered wins, but the side panel's keys (`top`) beat the page behind it.
  const candidates = [...bindings].reverse().sort((a, b) => Number(b.top) - Number(a.top));
  // Enter on a button or link inside the panel presses it; it doesn't open a row behind.
  if (combo === 'Enter' && (e.target as HTMLElement | null)?.closest?.('[data-panel] :is(button, a, [role="button"])')) return;
  if (pending) {
    const seq = `${pending} ${combo}`;
    pending = null;
    const b = candidates.find((x) => x.keys.includes(seq));
    if (b && !blocked) { e.preventDefault(); b.handler.current(e); return; }
  }
  if (!blocked && !isMod && candidates.some((b) => b.keys.some((k) => k.startsWith(`${combo} `)))) {
    pending = combo;
    clearTimeout(pendingTimer);
    pendingTimer = window.setTimeout(() => (pending = null), 900);
    return;
  }
  const b = candidates.find((x) => x.keys.includes(combo) && (!blocked || x.global));
  if (b) { e.preventDefault(); b.handler.current(e); }
}

if (typeof window !== 'undefined') window.addEventListener('keydown', onKey);

export function useShortcut(keys: string | string[], handler: Handler, opts: { enabled?: boolean; global?: boolean; top?: boolean } = {}) {
  const ref = useRef(handler);
  ref.current = handler;
  const list = Array.isArray(keys) ? keys : [keys];
  const keyStr = list.join('|');
  const enabled = opts.enabled ?? true;
  useEffect(() => {
    if (!enabled) return;
    const b: Binding = { keys: keyStr.split('|'), handler: ref, global: !!opts.global, top: !!opts.top };
    bindings.add(b);
    return () => void bindings.delete(b);
  }, [keyStr, enabled, opts.global, opts.top]);
}

export const SHORTCUTS: { group: string; items: [string, string][] }[] = [
  { group: 'General', items: [['mod+k', 'Command palette'], ['c', 'Create issue'], ['/', 'Search'], ['?', 'Keyboard shortcuts'], ['mod+\\', 'Toggle sidebar'], ['mod+u', 'Check for updates']] },
  { group: 'Navigation', items: [['g i', 'Inbox'], ['g p', 'Projects'], ['g v', 'Views'], ['g d', 'Documents'], ['g s', 'Settings']] },
  { group: 'Issue list', items: [['j / k', 'Move down / up'], ['Enter', 'Open issue'], ['x', 'Select'], ['Esc', 'Clear selection']] },
  { group: 'Issue actions', items: [['s', 'Status'], ['p', 'Priority'], ['a', 'Assignee'], ['l', 'Labels'], ['shift+p', 'Project'], ['mod+Enter', 'Save / comment']] },
];
