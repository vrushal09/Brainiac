import {
  atLeast,
  canAccessChat,
  isActiveRunStatus,
  MAX_CHAT_BODY,
  MAX_CHAT_MENTIONS,
  MAX_RUN_MESSAGES,
  parseChatId,
  RUN_MESSAGE_MAX,
  type AgentRun,
  type AgentRunEvent,
  type ChatMessage,
  type Comment,
  type Document as YgDocument,
  type Issue,
  type Label,
  type Member,
  type Notification as YgNotification,
  type Role,
  type RunMessage,
  type Team,
  type Workflow,
  type WorkflowRun,
  type WorkflowStatus,
  type Workspace,
  recolor,
} from '@yg/domain';
import type { User } from 'firebase/auth';
import {
  arrayUnion,
  collection,
  collectionGroup,
  doc,
  getDoc,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type Unsubscribe,
} from 'firebase/firestore';
import { createContext, useContext, useEffect, useMemo, useState } from 'react';
import { db } from '@/lib/firebase';
import { randomId } from '@/lib/utils';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface MobileMembership {
  workspaceId: string;
  name: string;
  role: Role;
  joinedAt?: number;
}

export interface MobileInvitation {
  workspaceId: string;
  inviteId: string;
  workspaceName: string;
  role: Role;
  email: string;
  invitedBy: string;
  createdAt: number;
  expiresAt: number;
  teamIds: string[];
  projectIds: string[];
  projectAccess: 'all' | 'current' | 'custom';
}

export interface MobileWorkspaceContext {
  workspace: Workspace;
  me: Member;
  isAdmin: boolean;
  members: Member[];
  memberById: Map<string, Member>;
  teams: Team[];
  teamById: Map<string, Team>;
  statuses: WorkflowStatus[];
  statusById: Map<string, WorkflowStatus>;
  labels: Label[];
  labelById: Map<string, Label>;
}

const WorkspaceCtx = createContext<MobileWorkspaceContext | null>(null);
export const MobileWorkspaceProvider = WorkspaceCtx.Provider;

export function useMobileWorkspace(): MobileWorkspaceContext {
  const ctx = useContext(WorkspaceCtx);
  if (!ctx) throw new Error('useMobileWorkspace must be used inside MobileWorkspaceProvider');
  return ctx;
}

// ---------------------------------------------------------------------------
// Helpers: notify Brainiac PC via workspaces/{ws}/changes feed
// ---------------------------------------------------------------------------

function recordWorkspaceChange(
  batch: ReturnType<typeof writeBatch>,
  workspaceId: string,
  uid: string,
  paths: string[],
) {
  const changeRef = doc(db, 'workspaces', workspaceId, 'changes', `mob-${randomId(16)}`);
  batch.set(changeRef, {
    by: uid,
    paths: paths.slice(0, 500),
    at: serverTimestamp(),
  });
}

// ---------------------------------------------------------------------------
// 1. User Memberships & Workspace Metadata
// ---------------------------------------------------------------------------

export function useMobileMemberships(uid: string | undefined) {
  const [data, setData] = useState<MobileMembership[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!uid) {
      setData([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    const q = query(collection(db, 'users', uid, 'memberships'), limit(50));
    return onSnapshot(
      q,
      (snap) => {
        const items = snap.docs
          .map((d) => {
            const raw = d.data();
            return {
              workspaceId: String(raw.workspaceId ?? d.id),
              name: String(raw.name ?? 'Workspace'),
              role: (raw.role as Role | undefined) ?? 'member',
              joinedAt: typeof raw.joinedAt === 'number' ? raw.joinedAt : undefined,
            };
          })
          .sort((a, b) => a.name.localeCompare(b.name));
        setData(items);
        setLoading(false);
      },
      () => {
        setData([]);
        setLoading(false);
      },
    );
  }, [uid]);

  return { data, loading };
}

export function useWorkspaceCardMeta(workspaceId: string) {
  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  useEffect(() => {
    if (!workspaceId) return;
    return onSnapshot(
      doc(db, 'workspaces', workspaceId),
      (snap) => setWorkspace(snap.exists() ? ({ ...(snap.data() as Workspace), id: snap.id }) : null),
      () => setWorkspace(null),
    );
  }, [workspaceId]);
  return workspace;
}

// ---------------------------------------------------------------------------
// 2. Workspace Invitations (Live + Accept / Decline)
// ---------------------------------------------------------------------------

export function useMobileInvitations(email: string | null | undefined) {
  const [items, setItems] = useState<MobileInvitation[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const normalized = email?.trim().toLowerCase();
    if (!normalized) {
      setItems([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    const q = query(collectionGroup(db, 'invites'), where('email', '==', normalized), limit(50));
    return onSnapshot(
      q,
      (snap) => {
        const now = Date.now();
        const open: MobileInvitation[] = [];
        for (const d of snap.docs) {
          const raw = d.data();
          if (raw.acceptedAt != null || raw.revokedAt != null) continue;
          const expiresAt = Number(raw.expiresAt ?? 0);
          if (expiresAt <= now) continue;
          const segments = d.ref.path.split('/');
          // workspaces/{ws}/invites/{inviteId}
          if (segments.length !== 4 || segments[0] !== 'workspaces') continue;
          const workspaceId = segments[1]!;
          open.push({
            workspaceId,
            inviteId: d.id,
            workspaceName: String(raw.workspaceName ?? 'Workspace'),
            role: (raw.role as Role | undefined) ?? 'member',
            email: normalized,
            invitedBy: String(raw.invitedBy ?? ''),
            createdAt: Number(raw.createdAt ?? now),
            expiresAt,
            teamIds: Array.isArray(raw.teamIds) ? (raw.teamIds as string[]) : [],
            projectIds: Array.isArray(raw.projectIds) ? (raw.projectIds as string[]) : [],
            projectAccess:
              raw.projectAccess === 'current' || raw.projectAccess === 'custom' ? raw.projectAccess : 'all',
          });
        }
        open.sort((a, b) => b.createdAt - a.createdAt);
        setItems(open);
        setLoading(false);
      },
      () => {
        setItems([]);
        setLoading(false);
      },
    );
  }, [email]);

  return { items, loading };
}

/**
 * Accepts a workspace invitation directly against Firestore using the exact atomic batch
 * structure required by firestore.rules (mirrors server/src/cloud/team-invites.ts).
 */
export async function acceptMobileInvitation(user: User, invite: MobileInvitation): Promise<void> {
  const email = user.email?.toLowerCase();
  if (!email) throw new Error('A verified Google email is required to accept invitations.');

  const { workspaceId, inviteId } = invite;
  const inviteRef = doc(db, 'workspaces', workspaceId, 'invites', inviteId);
  const memberRef = doc(db, 'workspaces', workspaceId, 'members', user.uid);
  const existingSnap = await getDoc(memberRef).catch(() => null);
  if (existingSnap?.exists() && existingSnap.data()?.deactivated !== true) {
    return;
  }

  const joinedAt = Date.now();
  const displayName = (user.displayName ?? email).slice(0, 120);
  const photoURL = user.photoURL && user.photoURL.length <= 2048 ? user.photoURL : null;

  const memberRecord = {
    userId: user.uid,
    role: invite.role,
    customRoleId: null,
    displayName,
    email,
    photoURL,
    joinedAt,
    teamIds: invite.teamIds.slice(0, 100),
    deactivated: false,
    projectAccess: invite.projectAccess,
    inviteId,
    ...(existingSnap?.exists() && typeof existingSnap.data()?.membershipGeneration === 'number'
      ? { membershipGeneration: Number(existingSnap.data()?.membershipGeneration) + 1 }
      : {}),
  };

  const batch = writeBatch(db);
  batch.update(inviteRef, { acceptedAt: joinedAt, acceptedBy: user.uid });
  if (existingSnap?.exists()) {
    batch.set(memberRef, memberRecord);
  } else {
    batch.set(memberRef, memberRecord);
  }
  batch.set(doc(db, 'users', user.uid, 'memberships', workspaceId), {
    workspaceId,
    name: invite.workspaceName,
    role: invite.role,
    joinedAt,
  });
  recordWorkspaceChange(batch, workspaceId, user.uid, [
    `workspaces/${workspaceId}/members/${user.uid}`,
    `workspaces/${workspaceId}/invites/${inviteId}`,
  ]);
  await batch.commit();

  for (const projectId of invite.projectIds) {
    await updateDoc(doc(db, 'workspaces', workspaceId, 'projects', projectId), {
      memberIds: arrayUnion(user.uid),
    }).catch(() => undefined);
  }
}

export async function declineMobileInvitation(invite: MobileInvitation): Promise<void> {
  const now = Date.now();
  const inviteRef = doc(db, 'workspaces', invite.workspaceId, 'invites', invite.inviteId);
  await updateDoc(inviteRef, { revokedAt: now, declinedAt: now });
}

// ---------------------------------------------------------------------------
// 3. Live User Notifications (Task start/end, agent questions, chat mentions)
// ---------------------------------------------------------------------------

export function useMobileNotifications(uid: string | undefined) {
  const [data, setData] = useState<YgNotification[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!uid) {
      setData([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    const q = query(collection(db, 'users', uid, 'notifications'), orderBy('createdAt', 'desc'), limit(100));
    return onSnapshot(
      q,
      (snap) => {
        const list = snap.docs
          .map((d) => ({ ...(d.data() as YgNotification), id: d.id }))
          .filter((n) => !n.archivedAt);
        setData(list);
        setLoading(false);
      },
      () => {
        setData([]);
        setLoading(false);
      },
    );
  }, [uid]);

  return { data, loading };
}

export async function markAllWorkspaceNotificationsRead(
  uid: string,
  notifications: readonly YgNotification[],
) {
  const unread = notifications.filter((n) => !n.readAt).slice(0, 100);
  if (!unread.length) return;
  const batch = writeBatch(db);
  const now = Date.now();
  for (const n of unread) {
    batch.update(doc(db, 'users', uid, 'notifications', n.id), { readAt: now });
  }
  await batch.commit().catch(() => undefined);
}

// ---------------------------------------------------------------------------
// 4. Workspace Loader (Role-Aware Queries Matching firestore.rules)
// ---------------------------------------------------------------------------

export function useMobileWorkspaceLoader(workspaceId: string, uid: string | undefined) {
  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  const [me, setMe] = useState<Member | null>(null);
  const [wsLoaded, setWsLoaded] = useState(false);
  const [meLoaded, setMeLoaded] = useState(false);

  const [members, setMembers] = useState<Member[]>([]);
  const [statuses, setStatuses] = useState<WorkflowStatus[]>([]);
  const [labels, setLabels] = useState<Label[]>([]);
  const [publicTeams, setPublicTeams] = useState<Team[]>([]);
  const [directTeams, setDirectTeams] = useState<Team[]>([]);

  useEffect(() => {
    if (!workspaceId || !uid) return;
    setWsLoaded(false);
    setMeLoaded(false);
    const unsubs: Unsubscribe[] = [];

    unsubs.push(
      onSnapshot(
        doc(db, 'workspaces', workspaceId),
        (s) => {
          setWorkspace(s.exists() ? ({ ...(s.data() as Workspace), id: s.id }) : null);
          setWsLoaded(true);
        },
        () => {
          setWorkspace(null);
          setWsLoaded(true);
        },
      ),
    );

    unsubs.push(
      onSnapshot(
        doc(db, 'workspaces', workspaceId, 'members', uid),
        (s) => {
          const data = s.exists() ? (s.data() as Member) : null;
          setMe(data && !data.deactivated ? { ...data, userId: s.id } : null);
          setMeLoaded(true);
        },
        () => {
          setMe(null);
          setMeLoaded(true);
        },
      ),
    );

    return () => unsubs.forEach((u) => u());
  }, [workspaceId, uid]);

  const role = me?.role;
  const isAdmin = role ? atLeast(role, 'admin') : false;
  const myTeamIdsKey = (me?.teamIds ?? []).join(',');

  useEffect(() => {
    if (!workspaceId || !me || !role) {
      setMembers([]);
      setStatuses([]);
      setLabels([]);
      setPublicTeams([]);
      setDirectTeams([]);
      return;
    }

    const unsubs: Unsubscribe[] = [];
    const base = ['workspaces', workspaceId] as const;

    unsubs.push(
      onSnapshot(
        query(collection(db, ...base, 'members'), limit(200)),
        (s) => setMembers(s.docs.map((d) => ({ ...(d.data() as Member), userId: d.id }))),
        () => setMembers([]),
      ),
    );

    unsubs.push(
      onSnapshot(
        query(collection(db, ...base, 'statuses'), limit(200)),
        (s) => setStatuses(s.docs.map((d) => recolor({ ...(d.data() as WorkflowStatus), id: d.id }))),
        () => setStatuses([]),
      ),
    );

    unsubs.push(
      onSnapshot(
        query(collection(db, ...base, 'labels'), limit(200)),
        (s) => setLabels(s.docs.map((d) => recolor({ ...(d.data() as Label), id: d.id }))),
        () => setLabels([]),
      ),
    );

    if (isAdmin) {
      unsubs.push(
        onSnapshot(
          query(collection(db, ...base, 'teams'), limit(100)),
          (s) => setPublicTeams(s.docs.map((d) => ({ ...(d.data() as Team), id: d.id }))),
          () => setPublicTeams([]),
        ),
      );
      setDirectTeams([]);
    } else {
      if (role === 'member') {
        unsubs.push(
          onSnapshot(
            query(collection(db, ...base, 'teams'), where('private', '==', false), limit(100)),
            (s) => setPublicTeams(s.docs.map((d) => ({ ...(d.data() as Team), id: d.id }))),
            () => setPublicTeams([]),
          ),
        );
      } else {
        setPublicTeams([]);
      }

      const myTeams = (me.teamIds ?? []).slice(0, 40);
      if (!myTeams.length) {
        setDirectTeams([]);
      } else {
        const byId = new Map<string, Team>();
        for (const tid of myTeams) {
          unsubs.push(
            onSnapshot(
              doc(db, ...base, 'teams', tid),
              (s) => {
                if (s.exists()) byId.set(s.id, { ...(s.data() as Team), id: s.id });
                else byId.delete(s.id);
                setDirectTeams([...byId.values()]);
              },
              () => undefined,
            ),
          );
        }
      }
    }

    return () => unsubs.forEach((u) => u());
  }, [workspaceId, me?.userId, role, isAdmin, myTeamIdsKey]);

  const context = useMemo<MobileWorkspaceContext | null>(() => {
    if (!workspace || !me) return null;
    const mergedTeams = [...new Map([...publicTeams, ...directTeams].map((t) => [t.id, t])).values()]
      .filter((t) => !t.archivedAt)
      .sort((a, b) => a.name.localeCompare(b.name));
    const activeMembers = members.filter((m) => !m.deactivated);
    return {
      workspace,
      me,
      isAdmin,
      members: activeMembers,
      memberById: new Map(members.map((m) => [m.userId, m])),
      teams: mergedTeams,
      teamById: new Map(mergedTeams.map((t) => [t.id, t])),
      statuses,
      statusById: new Map(statuses.map((s) => [s.id, s])),
      labels,
      labelById: new Map(labels.map((l) => [l.id, l])),
    };
  }, [workspace, me, isAdmin, members, publicTeams, directTeams, statuses, labels]);

  if (!wsLoaded || !meLoaded) return { status: 'loading' as const };
  if (!context) return { status: 'missing' as const };
  return { status: 'ready' as const, data: context };
}

// ---------------------------------------------------------------------------
// 5. Role-Aware Workspace Collections (Issues, AgentRuns, Workflows, Docs)
// ---------------------------------------------------------------------------

function useTeamScopedCollection<T extends { id: string }>(
  ws: MobileWorkspaceContext,
  collectionName: 'issues' | 'agentRuns' | 'workflows',
  maxPerQuery: number,
  sorter: (a: T, b: T) => number,
) {
  const [data, setData] = useState<T[]>([]);
  const [loading, setLoading] = useState(true);
  const wsId = ws.workspace.id;
  const teamIdsKey = ws.teams.map((t) => t.id).join(',');
  const myTeamsSet = useMemo(() => new Set(ws.me.teamIds ?? []), [ws.me.teamIds]);

  useEffect(() => {
    setLoading(true);
    const col = collection(db, 'workspaces', wsId, collectionName);

    if (ws.isAdmin) {
      return onSnapshot(
        query(col, limit(maxPerQuery)),
        (snap) => {
          const items = snap.docs.map((d) => ({ ...(d.data() as T), id: d.id })).sort(sorter);
          setData(items);
          setLoading(false);
        },
        () => {
          setData([]);
          setLoading(false);
        },
      );
    }

    if (!ws.teams.length) {
      setData([]);
      setLoading(false);
      return;
    }

    const buckets = new Map<string, T[]>();
    let settled = 0;
    const unsubs = ws.teams.map((team) => {
      const constraints = myTeamsSet.has(team.id)
        ? [where('teamId', '==', team.id), limit(maxPerQuery)]
        : [where('teamId', '==', team.id), where('teamPrivate', '==', false), limit(maxPerQuery)];
      return onSnapshot(
        query(col, ...constraints),
        (snap) => {
          buckets.set(
            team.id,
            snap.docs.map((d) => ({ ...(d.data() as T), id: d.id })),
          );
          settled++;
          const merged = [...new Map([...buckets.values()].flat().map((x) => [x.id, x])).values()].sort(sorter);
          setData(merged);
          if (settled >= ws.teams.length) setLoading(false);
        },
        () => {
          settled++;
          if (settled >= ws.teams.length) setLoading(false);
        },
      );
    });

    return () => unsubs.forEach((u) => u());
  }, [wsId, ws.isAdmin, teamIdsKey]);

  return { data, loading };
}

export function useMobileIssues(ws: MobileWorkspaceContext) {
  const res = useTeamScopedCollection<Issue>(
    ws,
    'issues',
    300,
    (a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0),
  );
  const filtered = useMemo(
    () =>
      res.data.filter(
        (i) => !i.draft && i.deletedAt == null && i.archivedAt == null && ws.teamById.has(i.teamId),
      ),
    [res.data, ws.teamById],
  );
  return { data: filtered, loading: res.loading };
}

export function useMobileAgentRuns(ws: MobileWorkspaceContext) {
  const res = useTeamScopedCollection<AgentRun>(
    ws,
    'agentRuns',
    150,
    (a, b) => (b.updatedAt ?? b.createdAt ?? 0) - (a.updatedAt ?? a.createdAt ?? 0),
  );
  const filtered = useMemo(
    () => res.data.filter((r) => ws.teamById.has(r.teamId)),
    [res.data, ws.teamById],
  );
  return { data: filtered, loading: res.loading };
}

export function useMobileWorkflows(ws: MobileWorkspaceContext) {
  const res = useTeamScopedCollection<Workflow>(
    ws,
    'workflows',
    100,
    (a, b) => a.name.localeCompare(b.name),
  );
  const filtered = useMemo(
    () => res.data.filter((w) => w.test && ws.teamById.has(w.teamId)),
    [res.data, ws.teamById],
  );
  return { data: filtered, loading: res.loading };
}

export function useMobileWorkflowRuns(workspaceId: string, workflowId: string | null) {
  const [data, setData] = useState<WorkflowRun[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!workspaceId || !workflowId) {
      setData([]);
      return;
    }
    setLoading(true);
    const q = query(
      collection(db, 'workspaces', workspaceId, 'workflows', workflowId, 'runs'),
      orderBy('at', 'desc'),
      limit(50),
    );
    return onSnapshot(
      q,
      (snap) => {
        setData(snap.docs.map((d) => ({ ...(d.data() as WorkflowRun), id: d.id })));
        setLoading(false);
      },
      () => {
        setData([]);
        setLoading(false);
      },
    );
  }, [workspaceId, workflowId]);

  return { data, loading };
}

export function useMobileDocuments(ws: MobileWorkspaceContext) {
  const [openDocs, setOpenDocs] = useState<YgDocument[]>([]);
  const [privateDocs, setPrivateDocs] = useState<YgDocument[]>([]);
  const [loading, setLoading] = useState(true);
  const wsId = ws.workspace.id;
  const privateTeamIds = useMemo(
    () =>
      ws.isAdmin
        ? []
        : ws.teams
            .filter((t) => t.private && (ws.me.teamIds ?? []).includes(t.id))
            .map((t) => t.id)
            .slice(0, 20),
    [ws.isAdmin, ws.teams, ws.me.teamIds],
  );
  const privateKey = privateTeamIds.join(',');

  useEffect(() => {
    setLoading(true);
    const col = collection(db, 'workspaces', wsId, 'documents');
    const unsubs: Unsubscribe[] = [];

    const mainQ = ws.isAdmin
      ? query(col, orderBy('updatedAt', 'desc'), limit(200))
      : query(col, where('restricted', '==', false), limit(200));

    unsubs.push(
      onSnapshot(
        mainQ,
        (snap) => {
          setOpenDocs(snap.docs.map((d) => ({ ...(d.data() as YgDocument), id: d.id })));
          setLoading(false);
        },
        () => {
          setOpenDocs([]);
          setLoading(false);
        },
      ),
    );

    if (!privateTeamIds.length) {
      setPrivateDocs([]);
    } else {
      const buckets = new Map<string, YgDocument[]>();
      for (const tid of privateTeamIds) {
        unsubs.push(
          onSnapshot(
            query(col, where('teamId', '==', tid), limit(100)),
            (snap) => {
              buckets.set(
                tid,
                snap.docs.map((d) => ({ ...(d.data() as YgDocument), id: d.id })),
              );
              setPrivateDocs([...buckets.values()].flat());
            },
            () => undefined,
          ),
        );
      }
    }

    return () => unsubs.forEach((u) => u());
  }, [wsId, ws.isAdmin, privateKey]);

  const data = useMemo(
    () =>
      [...new Map([...openDocs, ...privateDocs].map((d) => [d.id, d])).values()]
        .filter((d) => d.archivedAt == null && (!d.teamId || ws.teamById.has(d.teamId)))
        .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0)),
    [openDocs, privateDocs, ws.teamById],
  );

  return { data, loading };
}

export function useMobileIssueComments(workspaceId: string, issueId: string | null) {
  const [data, setData] = useState<Comment[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!workspaceId || !issueId) {
      setData([]);
      return;
    }
    setLoading(true);
    const q = query(
      collection(db, 'workspaces', workspaceId, 'issues', issueId, 'comments'),
      orderBy('createdAt', 'asc'),
      limit(100),
    );
    return onSnapshot(
      q,
      (snap) => {
        setData(
          snap.docs
            .map((d) => ({ ...(d.data() as Comment), id: d.id }))
            .filter((c) => c.deletedAt == null),
        );
        setLoading(false);
      },
      () => {
        setData([]);
        setLoading(false);
      },
    );
  }, [workspaceId, issueId]);

  return { data, loading };
}

// ---------------------------------------------------------------------------
// 6. Inbox Chat (Read + Send Messages Synced with Brainiac PC)
// ---------------------------------------------------------------------------

export function useMobileChatMessages(workspaceId: string, chatId: string | null) {
  const [data, setData] = useState<ChatMessage[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!workspaceId || !chatId) {
      setData([]);
      return;
    }
    setLoading(true);
    const q = query(
      collection(db, 'workspaces', workspaceId, 'chats', chatId, 'messages'),
      orderBy('createdAt', 'desc'),
      limit(100),
    );
    return onSnapshot(
      q,
      (snap) => {
        const list = snap.docs
          .map((d) => ({ ...(d.data() as ChatMessage), id: d.id }))
          .reverse();
        setData(list);
        setLoading(false);
      },
      () => {
        setData([]);
        setLoading(false);
      },
    );
  }, [workspaceId, chatId]);

  return { data, loading };
}

export async function sendMobileChatMessage(
  ws: MobileWorkspaceContext,
  chatId: string,
  body: string,
  mentionIds: string[] = [],
): Promise<void> {
  if (ws.workspace.pausedAt) throw new Error('This workspace is paused and read-only.');
  if (!atLeast(ws.me.role, 'guest')) throw new Error('Viewers cannot send chat messages.');
  const trimmed = body.trim();
  if (!trimmed) return;
  if (trimmed.length > MAX_CHAT_BODY) throw new Error(`Message must be under ${MAX_CHAT_BODY} characters.`);

  const parsed = parseChatId(chatId);
  if (!parsed) throw new Error('Invalid conversation.');
  const team = parsed.kind === 'team' ? ws.teamById.get(parsed.teamId) : null;
  if (!canAccessChat(chatId, ws.me, team)) throw new Error('You do not have access to this chat.');

  const uid = ws.me.userId;
  const messageId = randomId(20);
  const now = Date.now();
  const mentions = [...new Set(mentionIds.filter((m) => ws.memberById.has(m)))].slice(0, MAX_CHAT_MENTIONS);

  const msgPath = `workspaces/${ws.workspace.id}/chats/${chatId}/messages/${messageId}`;
  const batch = writeBatch(db);
  batch.set(doc(db, msgPath), {
    id: messageId,
    authorId: uid,
    body: trimmed,
    mentions,
    file: null,
    createdAt: now,
    deletedAt: null,
  });
  recordWorkspaceChange(batch, ws.workspace.id, uid, [msgPath]);
  await batch.commit();

  // Deliver notifications to direct-message partner and @mentioned members (mirrors server/src/triggers/chat.ts)
  const recipients = new Set<string>(mentions);
  if (parsed.kind === 'dm') {
    for (const id of parsed.userIds) recipients.add(id);
  }
  recipients.delete(uid);

  const authorName = ws.me.displayName || 'Someone';
  const whereLabel =
    parsed.kind === 'workspace'
      ? 'the workspace chat'
      : parsed.kind === 'team'
        ? `${team?.name ?? 'a project'} chat`
        : null;

  await Promise.all(
    [...recipients].map(async (targetUid) => {
      const targetMember = ws.memberById.get(targetUid);
      if (!targetMember || targetMember.deactivated) return;
      if (!canAccessChat(chatId, targetMember, team)) return;
      const mentioned = mentions.includes(targetUid);
      const noticeId = `chat-${messageId}`;
      await setDoc(doc(db, 'users', targetUid, 'notifications', noticeId), {
        id: noticeId,
        workspaceId: ws.workspace.id,
        kind: mentioned ? 'mentioned' : 'message',
        chatId,
        issueId: null,
        issueIdentifier: null,
        title:
          mentioned && whereLabel
            ? `${authorName} mentioned you in ${whereLabel}`
            : `${authorName} sent you a message`,
        actorId: uid,
        createdAt: now,
        readAt: null,
        archivedAt: null,
      }).catch(() => undefined);
    }),
  );
}

// ---------------------------------------------------------------------------
// 7. Live Task / Agent Run Chat (Connected Directly to Brainiac PC Runner)
// ---------------------------------------------------------------------------

export function useMobileRunMessages(workspaceId: string, runId: string | null) {
  const [data, setData] = useState<RunMessage[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!workspaceId || !runId) {
      setData([]);
      return;
    }
    setLoading(true);
    const q = query(
      collection(db, 'workspaces', workspaceId, 'agentRuns', runId, 'messages'),
      orderBy('at', 'desc'),
      limit(200),
    );
    return onSnapshot(
      q,
      (snap) => {
        const list = snap.docs
          .map((d) => ({ ...(d.data() as RunMessage), id: d.id }))
          .reverse();
        setData(list);
        setLoading(false);
      },
      () => {
        setData([]);
        setLoading(false);
      },
    );
  }, [workspaceId, runId]);

  return { data, loading };
}

export function useMobileRunEvents(workspaceId: string, runId: string | null) {
  const [data, setData] = useState<AgentRunEvent[]>([]);
  useEffect(() => {
    if (!workspaceId || !runId) {
      setData([]);
      return;
    }
    const q = query(
      collection(db, 'workspaces', workspaceId, 'agentRuns', runId, 'events'),
      orderBy('at', 'asc'),
      limit(100),
    );
    return onSnapshot(
      q,
      (snap) => setData(snap.docs.map((d) => ({ ...(d.data() as AgentRunEvent), id: d.id }))),
      () => setData([]),
    );
  }, [workspaceId, runId]);
  return data;
}

export function mobileRunReplyBlocker(ws: MobileWorkspaceContext, run: AgentRun): string | null {
  if (ws.workspace.pausedAt) return 'Workspace is paused';
  const mayReply = atLeast(ws.me.role, 'member') && (run.runAsUserId === ws.me.userId || ws.isAdmin);
  const ownerName = ws.memberById.get(run.runAsUserId)?.displayName ?? 'the developer';
  if (!mayReply) return `Only ${ownerName} or an admin can reply`;
  if (run.status === 'queued' || run.status === 'starting') return 'Agent is starting on PC…';
  if (run.status === 'canceled' || (run.status === 'failed' && !run.chat)) return 'This run has ended';
  if (run.pr && run.pr.state !== 'open') return 'Pull request is already closed';
  if (!run.chat) return 'Live chat is not enabled for this agent';
  if ((run.messageCount ?? 0) >= MAX_RUN_MESSAGES) return 'This run chat is full';
  return null;
}

/**
 * Sends a message from the phone directly to an ongoing (or waiting/review/failed) task on Brainiac PC.
 * Writes `pending: true` to `agentRuns/{runId}/messages`, sets `pendingInput: true` on `agentRuns/{runId}`,
 * and appends a `workspaces/{ws}/changes` entry so Brainiac PC's runner resumes the session within seconds.
 */
export async function sendMobileRunReply(
  ws: MobileWorkspaceContext,
  run: AgentRun,
  text: string,
): Promise<void> {
  const blocker = mobileRunReplyBlocker(ws, run);
  if (blocker) throw new Error(blocker);

  const trimmed = text.trim();
  if (!trimmed) return;
  if (trimmed.length > RUN_MESSAGE_MAX) {
    throw new Error(`Reply must be under ${RUN_MESSAGE_MAX} characters.`);
  }

  const wsId = ws.workspace.id;
  const uid = ws.me.userId;
  const retry = run.status === 'failed';

  // Ensure no newer active run replaced a failed run before retrying
  if (retry) {
    const briefSnap = await getDoc(doc(db, 'workspaces', wsId, 'agentBriefs', run.issueId)).catch(
      () => null,
    );
    const briefData = briefSnap?.exists() ? briefSnap.data() : null;
    if (briefData?.lastRunId && briefData.lastRunId !== run.id) {
      throw new Error('A newer agent run has already replaced this task.');
    }
    if (briefData?.activeRunId && briefData.activeRunId !== run.id) {
      const otherSnap = await getDoc(
        doc(db, 'workspaces', wsId, 'agentRuns', String(briefData.activeRunId)),
      ).catch(() => null);
      const otherStatus = String(otherSnap?.data()?.status ?? '');
      if (otherSnap?.exists() && isActiveRunStatus(otherStatus)) {
        throw new Error('Another agent run is already working on this task.');
      }
    }
  }

  const now = Date.now();
  const messageId = randomId(20);
  const runPath = `workspaces/${wsId}/agentRuns/${run.id}`;
  const msgPath = `${runPath}/messages/${messageId}`;
  const changedPaths = [runPath, msgPath];

  const batch = writeBatch(db);
  batch.set(doc(db, msgPath), {
    id: messageId,
    at: now,
    role: 'user',
    text: trimmed,
    authorId: uid,
    pending: true,
  });

  if (retry) {
    const eventId = randomId(20);
    const eventPath = `${runPath}/events/${eventId}`;
    changedPaths.push(eventPath, `workspaces/${wsId}/agentBriefs/${run.issueId}`);
    batch.update(doc(db, runPath), {
      pendingInput: true,
      waiting: false,
      messageCount: (run.messageCount ?? 0) + 1,
      updatedAt: now,
      status: 'running',
      retry: true,
      error: null,
      finishedAt: null,
    });
    batch.set(
      doc(db, 'workspaces', wsId, 'agentBriefs', run.issueId),
      { issueId: run.issueId, teamId: run.teamId, teamPrivate: run.teamPrivate, activeRunId: run.id, updatedAt: now },
      { merge: true },
    );
    batch.set(doc(db, eventPath), {
      id: eventId,
      at: now,
      kind: 'status',
      status: 'running',
      message: 'Trying again after mobile reply',
    });
  } else {
    batch.update(doc(db, runPath), {
      pendingInput: true,
      waiting: false,
      messageCount: (run.messageCount ?? 0) + 1,
      updatedAt: now,
    });
  }

  recordWorkspaceChange(batch, wsId, uid, changedPaths);
  await batch.commit();
}
