import { useCallback, useEffect } from 'react';
import { create } from 'zustand';
import type { Transfer } from '@brainiac/domain';
import { api } from '@/lib/api';
import { useWorkspace } from '@/data/workspace';

export interface Transfers { incoming: Transfer[]; outgoing: Transfer[] }
const none: Transfers = { incoming: [], outgoing: [] };

const useStore = create<{ byWorkspace: Record<string, Transfers> }>(() => ({ byWorkspace: {} }));

/** Project transfer requests of this workspace, for its owners and admins. Asked again every 15 seconds. */
export function useTransfers() {
  const ws = useWorkspace();
  const id = ws.workspace.id;
  const manage = ws.can('teams.manage');
  const data = useStore((s) => s.byWorkspace[id]) ?? none;
  const refresh = useCallback(async () => {
    if (!manage) return;
    const next = (await api.transfers({ action: 'list', workspaceId: id })) as Transfers;
    useStore.setState((s) => ({ byWorkspace: { ...s.byWorkspace, [id]: next } }));
  }, [id, manage]);
  useEffect(() => {
    const load = () => void refresh().catch(() => undefined);
    load();
    const timer = setInterval(load, 15_000);
    return () => clearInterval(timer);
  }, [refresh]);
  return { ...data, refresh };
}
