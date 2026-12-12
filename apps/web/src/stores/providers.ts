import { create } from 'zustand';
import { toast } from 'sonner';
import type { AgentKind, DesktopProviders } from '@yg/domain';
import { errorMessage } from '@/lib/api';
import { desktop } from '@/lib/desktop';

/** Which AI CLIs this PC has, and the one in use. Desktop app only. */
export const useProviders = create<{
  data: DesktopProviders | null;
  busy: AgentKind | null;
  load(): Promise<void>;
  use(agent: AgentKind): Promise<void>;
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
    if (!desktop || get().busy) return;
    set({ busy: agent });
    try { set({ data: await desktop.useProvider(agent) }); }
    catch (e) { toast.error(errorMessage(e)); }
    finally { set({ busy: null }); }
  },
  disconnect: async () => {
    if (!desktop || get().busy) return;
    try { set({ data: await desktop.disconnectProvider() }); }
    catch (e) { toast.error(errorMessage(e)); }
  },
}));
