import { useEffect } from 'react';
import { collection, deleteDoc, doc, limit, orderBy, query, setDoc, updateDoc, writeBatch } from '@brainiac/localdb/client';
import { Star } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/Button';
import { errorMessage } from '@/lib/api';
import { auth, db } from '@/lib/local';
import { cn } from '@/lib/utils';
import { useLiveQuery } from '@/hooks/useLive';
import { useWorkspace } from './workspace';

export interface Recent { id: string; workspaceId: string; kind: string; targetId: string; label: string; visitedAt: number }
export interface Favorite { id: string; workspaceId: string; kind: string; targetId: string; label: string; createdAt: number; position: number }

/** Records a visit (one small write, debounced by doc id = kind_target). */
export function RecordRecent({ kind, targetId, label }: { kind: string; targetId: string; label: string }) {
  const ws = useWorkspace();
  useEffect(() => {
    const uid = auth.currentUser?.uid;
    if (!uid) return;
    const t = window.setTimeout(() => {
      void setDoc(doc(db, `users/${uid}/recents/${ws.workspace.id}_${kind}_${targetId}`), {
        workspaceId: ws.workspace.id, kind, targetId, label: label.slice(0, 200), visitedAt: Date.now(),
      }).catch(() => undefined);
    }, 1500);
    return () => clearTimeout(t);
  }, [ws.workspace.id, kind, targetId, label]);
  return null;
}

export function useRecents() {
  const uid = auth.currentUser?.uid;
  return useLiveQuery<Recent>(uid ? query(collection(db, `users/${uid}/recents`), orderBy('visitedAt', 'desc'), limit(20)) : null, (id, d) => ({ ...(d as unknown as Recent), id }), [uid]);
}

export function useFavorites() {
  const uid = auth.currentUser?.uid;
  const res = useLiveQuery<Favorite>(uid ? query(collection(db, `users/${uid}/favorites`), orderBy('createdAt', 'asc'), limit(50)) : null, (id, d) => ({ ...(d as unknown as Favorite), id }), [uid]);
  // `position` is the user's own order (drag to reorder in the sidebar); new favorites go last.
  return { ...res, data: [...res.data].sort((a, b) => (a.position ?? a.createdAt) - (b.position ?? b.createdAt)) };
}

export async function toggleFavorite(workspaceId: string, kind: string, targetId: string, label: string, on: boolean) {
  const uid = auth.currentUser!.uid;
  const ref = doc(db, `users/${uid}/favorites/${workspaceId}_${kind}_${targetId}`);
  if (on) await setDoc(ref, { workspaceId, kind, targetId, label: label.slice(0, 200), createdAt: Date.now(), position: Date.now() });
  else await deleteDoc(ref);
}

/** Saves a new order for the given favorites (ids in display order). Only changed positions are written. */
export async function reorderFavorites(ordered: Favorite[]) {
  const uid = auth.currentUser!.uid;
  const batch = writeBatch(db);
  let n = 0;
  ordered.forEach((f, i) => {
    const position = i + 1;
    if (f.position === position) return;
    batch.update(doc(db, `users/${uid}/favorites/${f.id}`), { position });
    n++;
  });
  if (n) await batch.commit();
}

/** Keeps a favorite's label in step with a renamed target. */
export function SyncFavoriteLabel({ fav, label }: { fav: Favorite | undefined; label: string }) {
  useEffect(() => {
    const uid = auth.currentUser?.uid;
    if (!uid || !fav || !label || fav.label === label.slice(0, 200)) return;
    void updateDoc(doc(db, `users/${uid}/favorites/${fav.id}`), { label: label.slice(0, 200) }).catch(() => undefined);
  }, [fav, label]);
  return null;
}

/** Star toggle for a team, project, view… in the current workspace. */
export function FavoriteButton({ kind, targetId, label }: { kind: string; targetId: string; label: string }) {
  const ws = useWorkspace();
  const favs = useFavorites();
  const fav = favs.data.find((f) => f.workspaceId === ws.workspace.id && f.kind === kind && f.targetId === targetId);
  const on = !!fav;
  return (
    <>
      <SyncFavoriteLabel fav={fav} label={label} />
      <Button size="icon" variant="ghost" aria-label={on ? 'Remove from favorites' : 'Add to favorites'} aria-pressed={on} title={on ? 'Remove from favorites' : 'Add to favorites'}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          toggleFavorite(ws.workspace.id, kind, targetId, label, !on)
            .then(() => toast.success(on ? 'Removed from favorites' : 'Added to favorites'))
            .catch((err: unknown) => toast.error(errorMessage(err)));
        }}>
        <Star size={14} className={cn('transition-transform', on ? 'scale-110 fill-warning text-warning' : 'text-fg-subtle')} />
      </Button>
    </>
  );
}
