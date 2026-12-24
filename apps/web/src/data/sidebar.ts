import { useCallback, useEffect, useState } from 'react';
import { doc, onSnapshot, setDoc } from '@brainiac/localdb/client';
import { auth, db } from '@/lib/local';

/**
 * Per-user, per-workspace sidebar layout: the order of teams and which sections/teams are collapsed.
 * Stored in `users/{uid}/preferences/sidebar_{workspaceId}` so it follows the user across devices,
 * with a localStorage copy so the sidebar renders in the right shape before the database answers.
 */
export interface SidebarPrefs {
  teamOrder: string[];
  collapsed: string[];
}

const EMPTY: SidebarPrefs = { teamOrder: [], collapsed: [] };
const MAX = 150;

function readLocal(key: string): SidebarPrefs {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? 'null') as Partial<SidebarPrefs> | null;
    return { teamOrder: Array.isArray(v?.teamOrder) ? v.teamOrder : [], collapsed: Array.isArray(v?.collapsed) ? v.collapsed : [] };
  } catch {
    return EMPTY;
  }
}

export function useSidebarPrefs(workspaceId: string) {
  const uid = auth.currentUser?.uid;
  const localKey = `brainiac.sidebar.${workspaceId}`;
  // Remember which workspace the state belongs to, so switching workspaces reads that workspace's copy at once.
  const [state, setState] = useState<{ key: string; prefs: SidebarPrefs }>(() => ({ key: localKey, prefs: readLocal(localKey) }));
  const prefs = state.key === localKey ? state.prefs : readLocal(localKey);
  const setPrefs = useCallback((p: SidebarPrefs) => setState({ key: localKey, prefs: p }), [localKey]);

  useEffect(() => {
    if (!uid) return;
    return onSnapshot(doc(db, `users/${uid}/preferences/sidebar_${workspaceId}`), (snap) => {
      if (!snap.exists()) return;
      const d = snap.data() as Partial<SidebarPrefs>;
      const next = { teamOrder: Array.isArray(d.teamOrder) ? d.teamOrder : [], collapsed: Array.isArray(d.collapsed) ? d.collapsed : [] };
      localStorage.setItem(localKey, JSON.stringify(next));
      setPrefs(next);
    }, () => undefined);
  }, [uid, workspaceId, localKey, setPrefs]);

  const save = useCallback((patch: Partial<SidebarPrefs>) => {
    const next = { teamOrder: (patch.teamOrder ?? prefs.teamOrder).slice(0, MAX), collapsed: (patch.collapsed ?? prefs.collapsed).slice(0, MAX) };
    setPrefs(next);
    localStorage.setItem(localKey, JSON.stringify(next));
    if (uid) void setDoc(doc(db, `users/${uid}/preferences/sidebar_${workspaceId}`), next).catch(() => undefined);
  }, [prefs, uid, workspaceId, localKey, setPrefs]);

  const isCollapsed = useCallback((id: string) => prefs.collapsed.includes(id), [prefs.collapsed]);
  const toggleCollapsed = useCallback((id: string) => {
    save({ collapsed: prefs.collapsed.includes(id) ? prefs.collapsed.filter((x) => x !== id) : [...prefs.collapsed, id] });
  }, [prefs.collapsed, save]);

  return { prefs, save, isCollapsed, toggleCollapsed };
}

/** Teams in the user's chosen order; teams not yet placed keep their default order at the end. */
export function orderTeams<T extends { id: string }>(teams: T[], order: string[]): T[] {
  const rank = new Map(order.map((id, i) => [id, i]));
  return teams
    .map((t, i) => ({ t, i }))
    .sort((a, b) => (rank.get(a.t.id) ?? order.length + a.i) - (rank.get(b.t.id) ?? order.length + b.i))
    .map((x) => x.t);
}
