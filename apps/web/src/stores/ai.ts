import { create } from 'zustand';
import type { AgentEffort, DesktopMessage, DesktopPermission } from '@brainiac/domain';
import { errorMessage } from '@/lib/api';
import { desktop } from '@/lib/desktop';

/** The open desktop AI conversation. Kept outside the page so a running turn survives navigation. */
interface AiState {
  accountId: string;
  sessionId: string | null;
  folder: string | null;
  messages: DesktopMessage[];
  runId: string | null;
  busy: boolean;
  error: string | null;
  model: string;
  effort: AgentEffort | '';
  permission: DesktopPermission;
  set(patch: Partial<AiState>): void;
  open(sessionId: string | null, folder: string | null): Promise<void>;
  send(prompt: string): Promise<boolean>;
  stop(): void;
}

export const useAi = create<AiState>((set, get) => ({
  accountId: 'default', sessionId: null, folder: null, messages: [], runId: null, busy: false, error: null,
  model: '', effort: '', permission: 'edit',
  set: (patch) => set(patch),
  open: async (sessionId, folder) => {
    if (get().busy) return;
    set({ sessionId, folder, messages: [], error: null });
    if (!sessionId) return;
    try {
      const messages = await desktop!.transcript(get().accountId, sessionId);
      if (get().sessionId === sessionId) set({ messages });
    } catch (e) {
      set({ error: errorMessage(e) });
    }
  },
  send: async (prompt) => {
    const s = get();
    if (s.busy) return false;
    set({ busy: true, error: null, runId: null, messages: [...s.messages, { role: 'user', text: prompt }] });
    try {
      const { runId } = await desktop!.send({
        accountId: s.accountId, sessionId: s.sessionId, folder: s.folder, prompt,
        model: s.model || null, effort: s.effort || null, permission: s.permission,
      });
      if (get().busy) set({ runId });
      return true;
    } catch (e) {
      set({ busy: false, error: errorMessage(e), messages: s.messages });
      return false;
    }
  },
  stop: () => { const { runId } = get(); if (runId) void desktop!.stop(runId); },
}));

// One turn runs at a time, so every event belongs to the open conversation.
desktop?.onEvent((event) => {
  if (event.kind === 'message') useAi.setState((s) => ({ messages: [...s.messages, event.message] }));
  else useAi.setState((s) => ({ busy: false, runId: null, error: event.error, sessionId: event.sessionId ?? s.sessionId }));
});
