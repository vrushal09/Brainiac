/**
 * Invitations in team mode. The invited person's PC holds nothing of the workspace yet, so finding, accepting and
 * declining go straight to Firestore with their own sign-in; the rules check the invitation.
 */
import type { Op } from '@brainiac/localdb/engine';
import type { DocumentData } from '@brainiac/localdb/values';
import { RemoteError, type Rest } from './rest.js';

export interface Me { uid: string; email: string; displayName: string; photoURL: string | null }
type Ids = { workspaceId: string; inviteId: string };

export function teamInvites(rest: Rest, me: Me) {
  const open = (d: DocumentData) => !d.acceptedAt && !d.revokedAt && (d.expiresAt as number) > Date.now();
  const invitePath = (i: Ids) => `workspaces/${i.workspaceId}/invites/${i.inviteId}`;
  const mine = async (i: Ids) => {
    if (![i.workspaceId, i.inviteId].every((v) => /^[A-Za-z0-9_-]{1,128}$/.test(v))) return null;
    const invite = await rest.get(invitePath(i)).catch((e: unknown) => {
      if (e instanceof RemoteError && e.refused) return null;
      throw e;
    });
    return invite && invite.email === me.email && open(invite) ? invite : null;
  };
  const set = (path: string, data: DocumentData): Op => ({ path, kind: 'set', data, fields: Object.keys(data) });

  return {
    async list() {
      const found = await rest.query('invites', [['email', 'EQUAL', me.email]], true);
      return found.filter((d) => open(d.data)).slice(0, 50).map((d) => {
        const [, workspaceId, , inviteId] = d.path.split('/') as [string, string, string, string];
        return { workspaceId, inviteId, role: d.data.role as string, workspaceName: (d.data.workspaceName as string) ?? 'Workspace' };
      });
    },

    /** Returns null when there is no such invitation for this person. */
    async accept(ids: Ids) {
      const invite = await mine(ids);
      if (!invite) return null;
      const { workspaceId, inviteId } = ids;
      const base = `workspaces/${workspaceId}`;
      const before = await rest.get(`${base}/members/${me.uid}`).catch(() => null);
      if (before && before.deactivated !== true) return { workspaceId, alreadyMember: true };
      const member = {
        userId: me.uid, role: invite.role, customRoleId: null, displayName: me.displayName, email: me.email, photoURL: me.photoURL,
        joinedAt: Date.now(), teamIds: invite.teamIds ?? [], deactivated: false, projectAccess: invite.projectAccess ?? 'all', inviteId,
      };
      await rest.commit([
        set(invitePath(ids), { acceptedAt: Date.now(), acceptedBy: me.uid }),
        before ? set(`${base}/members/${me.uid}`, member) : { path: `${base}/members/${me.uid}`, kind: 'create', data: member },
      ]);
      await rest.put(`users/${me.uid}/memberships/${workspaceId}`, { workspaceId, name: invite.workspaceName, role: invite.role, joinedAt: member.joinedAt });
      for (const id of (invite.projectIds as string[] | undefined) ?? []) {
        await rest.join(`${base}/projects/${id}`, 'memberIds', me.uid).catch((e: unknown) => console.error('Not added to an invited project', id, e));
      }
      // Tells the others' apps that there is someone new.
      await rest.commit([], [{ path: `${base}/changes/join-${me.uid}-${member.joinedAt}`, data: { by: me.uid, paths: [`${base}/members/${me.uid}`, invitePath(ids)] } }]);
      return { workspaceId, alreadyMember: false };
    },

    async decline(ids: Ids) {
      if (!await mine(ids)) return null;
      await rest.commit([set(invitePath(ids), { revokedAt: Date.now(), declinedAt: Date.now() })]);
      return { ok: true };
    },
  };
}

/**
 * Has Firebase email the person a link to the hosted page (needs the Email link provider). The mail is only a
 * notice: they still sign in with Google in the app. Returns false when Firebase would not send it.
 */
export async function sendInviteEmail(apiKey: string, projectId: string, email: string): Promise<boolean> {
  const res = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:sendOobCode?key=${encodeURIComponent(apiKey)}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ requestType: 'EMAIL_SIGNIN', email, continueUrl: `https://${projectId}.web.app/?invited=1`, canHandleCodeInApp: true }),
  }).catch(() => null);
  if (!res?.ok) console.error('The invitation email was not sent', res ? (await res.text()).slice(0, 300) : 'offline');
  return !!res?.ok;
}
