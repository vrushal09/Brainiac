import { create } from 'zustand';

const KEY = 'brainiac.tour';

/** The workspace and project the tour walks through, and the page to come back to. */
export interface TourPlace { workspaceId: string; teamId: string | null; from: string; runAgents: boolean }

/** The first-run tour: "pending" from someone's first workspace until it is finished or skipped, then "done". */
export const useTour = create<{ place: TourPlace | null; start: (place: TourPlace) => void; stop: () => void }>((set) => ({
  place: null,
  start: (place) => set({ place }),
  stop: () => { localStorage.setItem(KEY, 'done'); set({ place: null }); },
}));

export const tourPending = () => localStorage.getItem(KEY) === 'pending';
/** Asked for: it starts as soon as a workspace is open. */
export const requestTour = () => localStorage.setItem(KEY, 'pending');
/** The first workspace makes this a new user. Someone who finished or skipped the tour never gets it again on their own. */
export const requestFirstTour = () => { if (localStorage.getItem(KEY) === null) requestTour(); };
