/**
 * People: which vBot member a Linear/Plane person acts as. Matching by email is automatic; explicit links
 * (an admin's choice, or a member proving their account by signing in to the provider) override it, so
 * people who use a different email in Linear or Plane still work as themselves in vBot: their remote
 * assignments show up in "My issues", their remote comments carry their name, and assigning them in vBot
 * assigns their remote account. Explicit links live in server-only `_server/integrationPeople/items`.
 */
import type { Integration, IntegrationPerson, MyIntegrationAccount, PersonMatch } from '@yg/domain';
import { db, now } from '../core/admin.js';
import type { LoadedIntegration } from './engine.js';
import type { RemoteUser } from './providers/types.js';
import { integrationsCol, metaRef, syncStates, type SyncState } from './store.js';

export const peopleRef = (integrationId: string) => db.doc(`_server/integrationPeople/items/${integrationId}`);

export interface PersonLink { uid: string; match: Exclude<PersonMatch, 'email'>; name: string; email: string | null; at: number }
interface StoredPeople { workspaceId: string; people: Record<string, PersonLink> }

export async function explicitPeople(ws: string, integrationId: string): Promise<Record<string, PersonLink>> {
  const d = (await peopleRef(integrationId).get()).data() as StoredPeople | undefined;
  return d && d.workspaceId === ws ? d.people ?? {} : {};
}

/** Active members by id and by (lower-cased) email. */
async function activeMembers(ws: string) {
  const snap = await db.collection(`workspaces/${ws}/members`).limit(1000).get();
  const byEmail = new Map<string, string>();
  const active = new Set<string>();
  for (const m of snap.docs) {
    if (m.get('deactivated')) continue;
    active.add(m.id);
    const email = String(m.get('email') ?? '').toLowerCase();
    if (email) byEmail.set(email, m.id);
  }
  return { active, byEmail };
}

/**
 * The effective matching: explicit links first, then same-email matches for everyone else.
 * memberToUser prefers an explicit link when a member has several remote accounts.
 */
export function resolvePeople(users: RemoteUser[], explicit: Record<string, PersonLink>, active: Set<string>, byEmail: Map<string, string>) {
  const userToMember = new Map<string, string>();
  const matchOf = new Map<string, PersonMatch>();
  for (const [remoteId, link] of Object.entries(explicit)) {
    if (!active.has(link.uid)) continue;
    userToMember.set(remoteId, link.uid);
    matchOf.set(remoteId, link.match);
  }
  for (const u of users) {
    if (userToMember.has(u.id) || u.id in explicit) continue; // an explicit "nobody" (removed link) is not re-matched by email
    const uid = u.email ? byEmail.get(u.email.toLowerCase()) : undefined;
    if (!uid) continue;
    userToMember.set(u.id, uid);
    matchOf.set(u.id, 'email');
  }
  const memberToUser = new Map<string, string>();
  for (const [remoteId, uid] of userToMember) {
    if (!memberToUser.has(uid) || matchOf.get(remoteId) !== 'email') memberToUser.set(uid, remoteId);
  }
  return { userToMember, memberToUser, matchOf };
}

async function cachedUsers(loaded: LoadedIntegration): Promise<RemoteUser[]> {
  const ref = metaRef(loaded.integration.id);
  const cached = (await ref.get()).data() as { users?: RemoteUser[]; fetchedAt?: number } | undefined;
  if (cached?.users && now() - (cached.fetchedAt ?? 0) < 5 * 60_000) return cached.users;
  const users = (await loaded.provider.listUsers()).slice(0, 2000);
  await ref.set({ users, fetchedAt: now() }, { merge: true });
  return users;
}

export async function listPeople(ws: string, loaded: LoadedIntegration): Promise<IntegrationPerson[]> {
  const [users, explicit, { active, byEmail }] = await Promise.all([cachedUsers(loaded), explicitPeople(ws, loaded.integration.id), activeMembers(ws)]);
  const { userToMember, matchOf } = resolvePeople(users, explicit, active, byEmail);
  return users.map((u) => ({
    remoteUserId: u.id, name: u.name, email: u.email, uid: userToMember.get(u.id) ?? null, match: matchOf.get(u.id) ?? null,
  })).sort((a, b) => a.name.localeCompare(b.name));
}

/** Records (or with uid = null, blocks) a match and updates already-synced issues and comments. */
export async function setPerson(
  ws: string, integration: Integration, remote: { id: string; name: string; email: string | null }, uid: string | null, match: PersonLink['match'],
): Promise<{ updatedIssues: number; updatedComments: number }> {
  await peopleRef(integration.id).set({
    workspaceId: ws,
    people: { [remote.id]: uid ? { uid, match, name: remote.name.slice(0, 120), email: remote.email, at: now() } : { uid: '', match, name: remote.name.slice(0, 120), email: remote.email, at: now() } },
  }, { merge: true });
  await db.doc(`workspaces/${ws}/integrations/${integration.id}`).update({ updatedAt: now() }).catch(() => undefined);
  return uid ? applyMatch(ws, integration, remote.id, uid) : { updatedIssues: 0, updatedComments: 0 };
}

/**
 * Brings existing synced data in line with a new match: the person's remote assignments become vBot
 * assignments, and comments they wrote remotely are shown under their vBot name. Bounded to 5,000 issues.
 */
async function applyMatch(ws: string, integration: Integration, remoteUserId: string, uid: string) {
  let updatedIssues = 0;
  let updatedComments = 0;
  let after: string | null = null;
  for (let page = 0; page < 20; page++) {
    let q = syncStates.where('integrationId', '==', integration.id).orderBy('__name__').limit(250);
    if (after) q = q.startAfter(after);
    const snap = await q.get();
    for (const doc of snap.docs) {
      const s = doc.data() as SyncState;
      if (s.workspaceId !== ws || !s.linked) continue;
      const issueRef = db.doc(`workspaces/${ws}/issues/${s.issueId}`);
      const remoteAssignees = (s.snapshot?.remote?.assignees as string[] | undefined) ?? [];
      if (remoteAssignees.includes(remoteUserId)) {
        const changed = await db.runTransaction(async (tx) => {
          const [issue, state] = await Promise.all([tx.get(issueRef), tx.get(doc.ref)]);
          if (!issue.exists || issue.get('deletedAt')) return false;
          const ids = (issue.get('assigneeIds') as string[] | undefined) ?? [];
          const snapLocal = ((state.get('snapshot') as SyncState['snapshot'])?.local?.assignees as string[] | undefined) ?? [];
          if (ids.includes(uid)) return false;
          const t = now();
          tx.update(issueRef, {
            assigneeIds: [...ids, uid].slice(0, 20), subscriberIds: [...new Set([...((issue.get('subscriberIds') as string[] | undefined) ?? []), uid])].slice(0, 100),
            updatedAt: t, lastActorId: integration.provider, lastVia: 'integration',
            backfilledAt: t, // old assignments becoming visible, not new work (auto-start.ts)
          });
          tx.update(doc.ref, { 'snapshot.local.assignees': [...new Set([...snapLocal, uid])].sort() });
          return true;
        });
        if (changed) updatedIssues++;
      }
      const comments = await issueRef.collection('comments').where('external.authorRemoteId', '==', remoteUserId).limit(100).get();
      for (const c of comments.docs) {
        if (c.get('authorId') === uid) continue;
        await c.ref.update({ authorId: uid, authorName: null });
        updatedComments++;
      }
    }
    if (snap.size < 250) break;
    after = snap.docs[snap.docs.length - 1]!.id;
  }
  return { updatedIssues, updatedComments };
}

/** For "Settings → Linked accounts": the workspace's integrations and what acts as me in each. */
export async function myAccounts(ws: string, uid: string, selfLink: (i: Integration) => boolean): Promise<MyIntegrationAccount[]> {
  const [integrations, { byEmail }] = await Promise.all([integrationsCol(ws).limit(10).get(), activeMembers(ws)]);
  const myEmail = [...byEmail.entries()].find(([, id]) => id === uid)?.[0] ?? null;
  const out: MyIntegrationAccount[] = [];
  for (const d of integrations.docs) {
    const integration = { ...(d.data() as Integration), id: d.id };
    const [explicit, meta] = await Promise.all([explicitPeople(ws, d.id), metaRef(d.id).get()]);
    const accounts: MyIntegrationAccount['accounts'] = Object.entries(explicit)
      .filter(([, l]) => l.uid === uid)
      .map(([remoteUserId, l]) => ({ remoteUserId, name: l.name, email: l.email, match: l.match }));
    const users = (meta.get('users') as RemoteUser[] | undefined) ?? [];
    if (myEmail) {
      for (const u of users) {
        if (u.email?.toLowerCase() === myEmail && !(u.id in explicit)) accounts.push({ remoteUserId: u.id, name: u.name, email: u.email, match: 'email' });
      }
    }
    out.push({ integrationId: d.id, provider: integration.provider, name: integration.name, accounts, canSelfLink: integration.status === 'active' && selfLink(integration) });
  }
  return out;
}

/** Removes explicit links when an integration goes away. */
export async function deletePeople(integrationId: string) {
  await peopleRef(integrationId).delete();
}
