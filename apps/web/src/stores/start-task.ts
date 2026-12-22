import { create } from 'zustand';

/** The task just moved to In progress, and the status it came from in case the person says no. */
type Pending = { issueId: string; fromStatusId: string };
export const useStartTask = create<{
  task: Pending | null; offer(issueId: string, fromStatusId: string): void; close(): void;
  /** A task moved to In progress with nobody on it: asks who should work on it. */
  assign: Pending | null; offerAssign(issueId: string, fromStatusId: string): void; closeAssign(): void;
  /** A task someone else is assigned to can't be started by this person: ask them, or take it over. */
  blocked: { issueId: string; toStatusId: string } | null; offerBlocked(issueId: string, toStatusId: string): void; closeBlocked(): void;
}>((set) => ({
  blocked: null,
  offerBlocked: (issueId, toStatusId) => set({ blocked: { issueId, toStatusId } }),
  closeBlocked: () => set({ blocked: null }),
  task: null,
  offer: (issueId, fromStatusId) => set({ task: { issueId, fromStatusId } }),
  close: () => set({ task: null }),
  assign: null,
  offerAssign: (issueId, fromStatusId) => set({ assign: { issueId, fromStatusId } }),
  closeAssign: () => set({ assign: null }),
}));
