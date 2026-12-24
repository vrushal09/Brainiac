import { useEffect, useRef } from 'react';
import { doc, updateDoc } from '@brainiac/localdb/client';
import { create } from 'zustand';
import type { AgentKind } from '@brainiac/domain';
import type { WorkspaceData } from '@/data/workspace';
import { desktop } from '@/lib/desktop';
import { db } from '@/lib/local';
import { useProviders } from './providers';

/** Which AI each member of the open workspace uses, for the badge behind their picture. */
export const useMemberAgents = create<{ byId: ReadonlyMap<string, AgentKind> }>(() => ({ byId: new Map() }));

/**
 * Fills the badges from the members list, and (in the desktop app, the only place an AI can be
 * connected) keeps this person's own one up to date: it follows the provider in use and goes away
 * when that one is no longer signed in.
 */
export function useAgentBadges(ws: WorkspaceData) {
  const data = useProviders((s) => s.data);
  const load = useProviders((s) => s.load);
  useEffect(() => {
    void load();
    // Signing in or out can happen outside Brainiac, so look again on return.
    const recheck = () => void load();
    window.addEventListener('focus', recheck);
    return () => window.removeEventListener('focus', recheck);
  }, [load]);
  const mine = data?.list.find((p) => p.agent === data.selected && p.connected)?.agent ?? null;
  const loaded = !!data;
  const { userId, aiAgent } = ws.me;
  const workspaceId = ws.workspace.id;
  useEffect(() => {
    const byId = new Map([...ws.memberById.values()].flatMap((m) => (m.aiAgent ? [[m.userId, m.aiAgent] as const] : [])));
    // What this PC reports wins for its own user, so the badge changes at once.
    if (desktop && loaded) {
      if (mine) byId.set(userId, mine);
      else byId.delete(userId);
    }
    useMemberAgents.setState({ byId });
    return () => useMemberAgents.setState({ byId: new Map() });
  }, [ws.memberById, loaded, mine, userId]);
  // One try per value: a refused write rolls back locally, which would otherwise start it again, forever.
  const tried = useRef('');
  useEffect(() => {
    if (!desktop || !loaded || (aiAgent ?? null) === mine) return;
    const attempt = `${workspaceId}/${userId}/${mine}`;
    if (tried.current === attempt) return;
    tried.current = attempt;
    // Refused until the matching security rules are deployed; the badge is not worth an error message.
    updateDoc(doc(db, `workspaces/${workspaceId}/members/${userId}`), { aiAgent: mine }).catch((e: unknown) => console.warn('Could not share the AI in use', e));
  }, [loaded, mine, aiAgent, userId, workspaceId]);
}
