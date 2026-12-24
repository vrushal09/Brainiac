import { collection, limit, orderBy, query, where } from '@brainiac/localdb/client';
import type { Notification } from '@brainiac/domain';
import { useLiveQuery } from '@/hooks/useLive';
import { auth, db } from '@/lib/local';

/** The signed-in user's newest unarchived notifications in one workspace. */
export function useNotifications(workspaceId: string) {
  const uid = auth.currentUser!.uid;
  return useLiveQuery<Notification>(
    query(collection(db, `users/${uid}/notifications`), where('workspaceId', '==', workspaceId), where('archivedAt', '==', null), orderBy('createdAt', 'desc'), limit(100)),
    (id, d) => ({ ...(d as unknown as Notification), id }),
    [uid, workspaceId],
  );
}
