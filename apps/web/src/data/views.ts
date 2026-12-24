import { collection, doc, limit, orderBy, query, setDoc, updateDoc, where } from '@brainiac/localdb/client';
import { atLeast, type IssueFilter, type View } from '@brainiac/domain';
import { useLiveDoc, useLiveQuery } from '@/hooks/useLive';
import { db } from '@/lib/local';
import type { WorkspaceData } from './workspace';

export interface SavedView extends View {
  /** Base scope of a team, project or My issues page. Applied alongside the toolbar filters. */
  sourceFilter?: IssueFilter;
}

const viewsRef = (workspaceId: string) => collection(db, `workspaces/${workspaceId}/views`);
const mapView = (id: string, data: Record<string, unknown>) => ({ ...(data as unknown as SavedView), id });

export function useSavedViews(ws: WorkspaceData) {
  const workspaceId = ws.workspace.id;
  const ownerId = ws.me.userId;
  const views = viewsRef(workspaceId);
  const mine = useLiveQuery(query(views, where('ownerId', '==', ownerId), orderBy('updatedAt', 'desc'), limit(200)),
    mapView, [workspaceId, ownerId]);
  const shared = useLiveQuery(query(views, where('shared', '==', true), orderBy('updatedAt', 'desc'), limit(200)),
    mapView, [workspaceId, ownerId]);
  const entries = new Map([...mine.data, ...shared.data].map((view) => [view.id, view]));
  // A view made only for projects that are gone goes with them.
  const gone = (f: IssueFilter | undefined) => !!f?.teamIds?.length && f.teamIds.every((id) => ws.archivedTeamIds.has(id));
  return {
    data: [...entries.values()].filter((v) => !gone(v.filters) && !gone(v.sourceFilter)).sort((a, b) => b.updatedAt - a.updatedAt || a.name.localeCompare(b.name)),
    loading: mine.loading || shared.loading, error: mine.error ?? shared.error,
  };
}

export function useSavedView(ws: WorkspaceData, viewId: string | undefined) {
  return useLiveDoc(viewId ? doc(viewsRef(ws.workspace.id), viewId) : null, mapView, [ws.workspace.id, ws.me.userId, viewId]);
}

export async function saveView(ws: WorkspaceData, input: Pick<SavedView, 'name' | 'shared' | 'filters' | 'display' | 'sourceFilter'>) {
  const name = input.name.trim();
  if (!name) throw new Error('Enter a name for the view.');
  if (input.shared && !atLeast(ws.me.role, 'member')) throw new Error('Only workspace members can share views.');
  const ref = doc(viewsRef(ws.workspace.id));
  const time = Date.now();
  await setDoc(ref, {
    ...input, name, id: ref.id, ownerId: ws.me.userId, createdAt: time, updatedAt: time,
  } satisfies SavedView);
  return ref.id;
}

export async function setViewShared(ws: WorkspaceData, view: SavedView, shared: boolean) {
  if (view.ownerId !== ws.me.userId) throw new Error('Only the person who made a view can change who sees it.');
  if (shared && !atLeast(ws.me.role, 'member')) throw new Error('Only workspace members can share views.');
  await updateDoc(doc(viewsRef(ws.workspace.id), view.id), { shared, updatedAt: Date.now() });
}
