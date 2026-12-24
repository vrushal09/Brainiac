import { create } from 'zustand';
import type { WorkItem } from '@/pages/work-items';

const KEY = 'brainiac.seen.work';
const KEEP = 500;

/** A task counts as new again when its run moves on: another status, or a question for you. */
export const seenKey = (item: WorkItem) => `${item.key}:${item.run?.status ?? ''}:${item.run?.waiting ? 'ask' : ''}`;

function stored(): string[] {
  try {
    const list: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export const useSeen = create<{ keys: Set<string>; mark(items: WorkItem[]): void }>((set, get) => ({
  keys: new Set(stored()),
  mark: (items) => {
    const fresh = items.map(seenKey).filter((k) => !get().keys.has(k));
    if (!fresh.length) return;
    const next = [...get().keys, ...fresh].slice(-KEEP);
    localStorage.setItem(KEY, JSON.stringify(next));
    set({ keys: new Set(next) });
  },
}));
