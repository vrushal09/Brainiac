import { create } from 'zustand';

/** The task just moved to In progress, and the status it came from in case the person says no. */
export const useStartTask = create<{ task: { issueId: string; fromStatusId: string } | null; offer(issueId: string, fromStatusId: string): void; close(): void }>((set) => ({
  task: null,
  offer: (issueId, fromStatusId) => set({ task: { issueId, fromStatusId } }),
  close: () => set({ task: null }),
}));
