import { create } from 'zustand';
import type { Issue } from '@brainiac/domain';

interface UiState {
  focusedIssueId: string | null;
  selected: Set<string>;
  createOpen: boolean;
  createDefaults: Partial<Pick<Issue, 'teamId' | 'statusId' | 'priority' | 'assigneeIds' | 'projectId' | 'parentId'>>;
  paletteOpen: boolean;
  shortcutsOpen: boolean;
  setFocused: (id: string | null) => void;
  toggleSelected: (id: string) => void;
  setSelected: (ids: string[]) => void;
  clearSelected: () => void;
  openCreate: (defaults?: UiState['createDefaults']) => void;
  closeCreate: () => void;
  setPalette: (o: boolean) => void;
  setShortcuts: (o: boolean) => void;
}

export const useUi = create<UiState>((set) => ({
  focusedIssueId: null,
  selected: new Set(),
  createOpen: false,
  createDefaults: {},
  paletteOpen: false,
  shortcutsOpen: false,
  setFocused: (focusedIssueId) => set({ focusedIssueId }),
  toggleSelected: (id) => set((s) => { const n = new Set(s.selected); if (n.has(id)) n.delete(id); else n.add(id); return { selected: n }; }),
  setSelected: (ids) => set({ selected: new Set(ids) }),
  clearSelected: () => set({ selected: new Set() }),
  openCreate: (createDefaults = {}) => set({ createOpen: true, createDefaults }),
  closeCreate: () => set({ createOpen: false }),
  setPalette: (paletteOpen) => set({ paletteOpen }),
  setShortcuts: (shortcutsOpen) => set({ shortcutsOpen }),
}));
