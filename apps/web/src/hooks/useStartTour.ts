import { useCallback } from 'react';
import { useWorkspace } from '@/data/workspace';
import { useTour } from '@/stores/tour';

/** Starts the tour in this workspace, on the project that is open or else its first one. It ends back on this page. */
export function useStartTour() {
  const { workspace, teams, can } = useWorkspace();
  return useCallback(() => {
    if (useTour.getState().place) return;
    const open = teams.find((t) => location.pathname.startsWith(`/${workspace.id}/team/${t.id}`)) ?? teams[0];
    const place = { workspaceId: workspace.id, teamId: open?.id ?? null, from: location.pathname + location.search, runAgents: can('agents.run') };
    // After the menu it was chosen from has closed and given focus back, so the tour's own button keeps it.
    setTimeout(() => useTour.getState().start(place), 50);
  }, [workspace.id, teams, can]);
}
