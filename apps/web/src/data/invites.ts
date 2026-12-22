import { create } from 'zustand';
import { api } from '@/lib/api';
import { googleSignIn } from '@/lib/local';

type Invite = Awaited<ReturnType<typeof api.listMyInvites>>[number];

/** Invitations addressed to the signed-in email; the sidebar counts them. */
export const useInvites = create<{ items: Invite[]; loaded: boolean; load(): Promise<void>; remove(inviteId: string): void }>((set) => ({
  items: [],
  loaded: false,
  load: async () => {
    if (!googleSignIn) return set({ loaded: true });
    try { set({ items: await api.listMyInvites(), loaded: true }); } catch { set({ loaded: true }); }
  },
  remove: (inviteId) => set((s) => ({ items: s.items.filter((i) => i.inviteId !== inviteId) })),
}));
