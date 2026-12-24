import { collection, limit, query } from '@brainiac/localdb/client';
import type { Role } from '@brainiac/domain';
import { useLiveQuery } from '@/hooks/useLive';
import { db } from '@/lib/local';
import { useSession } from '@/stores/session';

export interface Membership {
  id: string;
  name: string;
  role: Role;
}

/** The workspaces the signed-in user belongs to (server-written index), live. */
export function useMemberships() {
  const uid = useSession((s) => s.user?.uid ?? null);
  return useLiveQuery<Membership>(
    uid ? query(collection(db, `users/${uid}/memberships`), limit(50)) : null,
    (id, d) => ({ id, name: d.name as string, role: d.role as Role }),
    [uid],
  );
}
