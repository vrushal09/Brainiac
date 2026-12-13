import { create } from 'zustand';

/** The task just moved to In progress, waiting for "which branch?" before the agent takes it. */
export const useStartTask = create<{ issueId: string | null; offer(issueId: string): void; close(): void }>((set) => ({
  issueId: null,
  offer: (issueId) => set({ issueId }),
  close: () => set({ issueId: null }),
}));
