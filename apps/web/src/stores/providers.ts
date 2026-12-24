import { create } from 'zustand';
import { toast } from 'sonner';
import type { AgentKind, DesktopProviders } from '@brainiac/domain';
import { errorMessage } from '@/lib/api';
import { desktop } from '@/lib/desktop';

/** Which AI CLIs this PC has, and the one in use. Desktop app only. */
export const useProviders = create<{
  data: DesktopProviders | null;
  busy: AgentKind | null;
  load(): Promise<void>;
  use(agent: AgentKind): Promise<DesktopProviders | null>;
  setPriority(priority: AgentKind[]): Promise<DesktopProviders | null>;
  disconnect(): Promise<void>;
}>((set, get) => ({
  data: null,
  busy: null,
  load: async () => {
    if (!desktop) return;
    try { set({ data: await desktop.providers() }); }
    catch (e) { toast.error(errorMessage(e)); }
  },
  use: async (agent) => {
    if (!desktop || get().busy) return null;
    set({ busy: agent });
    try {
      const next = await desktop.useProvider(agent);
      set({ data: next });
      return next;
    } catch (e) {
      toast.error(errorMessage(e));
      return null;
    } finally { set({ busy: null }); }
  },
  setPriority: async (priority) => {
    if (!desktop || get().busy) return null;
    try {
      const next = await desktop.setProviderPriority(priority);
      set({ data: next });
      return next;
    } catch (e) {
      toast.error(errorMessage(e));
      return null;
    }
  },
  disconnect: async () => {
    if (!desktop || get().busy) return;
    try { set({ data: await desktop.disconnectProvider() }); }
    catch (e) { toast.error(errorMessage(e)); }
  },
}));
