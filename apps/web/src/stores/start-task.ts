import { create } from 'zustand';

/** The task just moved to In progress, and the status it came from in case the person says no. */
type Pending = { issueId: string; fromStatusId: string };
export const useStartTask = create<{
  task: Pending | null; offer(issueId: string, fromStatusId: string): void; close(): void;
  /** A task moved to In progress with nobody on it: asks who should work on it. */
  assign: Pending | null; offerAssign(issueId: string, fromStatusId: string): void; closeAssign(): void;
}>((set) => ({
  task: null,
  offer: (issueId, fromStatusId) => set({ task: { issueId, fromStatusId } }),
  close: () => set({ task: null }),
  assign: null,
  offerAssign: (issueId, fromStatusId) => set({ assign: { issueId, fromStatusId } }),
  closeAssign: () => set({ assign: null }),
}));
