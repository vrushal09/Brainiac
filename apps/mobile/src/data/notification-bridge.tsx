import type { AgentRun, AgentRunStatus } from '@yg/domain';
import { collection, limit, onSnapshot, query } from 'firebase/firestore';
import { useEffect, useRef } from 'react';
import { useNavigate } from 'react-router';
import {
  useMobileInvitations,
  useMobileMemberships,
  useMobileNotifications,
} from '@/data/firestore-sync';
import { db } from '@/lib/firebase';
import {
  attachNotificationNavigation,
  ensureNotificationPermissions,
  haptic,
  pushPhoneNotification,
  setBackgroundLiveSync,
} from '@/lib/native';
import { useMobileSession } from '@/stores/session';

const SEEN_NOTICES_KEY = 'yg.mobile.seen_notices';
const SEEN_INVITES_KEY = 'yg.mobile.seen_invites';

function readSeenSet(key: string): Set<string> {
  try {
    const raw = localStorage.getItem(key);
    return raw ? new Set(JSON.parse(raw) as string[]) : new Set();
  } catch {
    return new Set();
  }
}

function writeSeenSet(key: string, set: Set<string>) {
  const arr = [...set].slice(-300);
  localStorage.setItem(key, JSON.stringify(arr));
}

/**
 * Global real-time push alert bridge between Brainiac PC and Brainiac Mobile.
 * Fires native phone notifications whenever:
 *  - A new workspace invitation arrives
 *  - A task starts, asks a question, finishes (review), or fails on Brainiac PC
 *  - A direct message or @mention lands in Inbox
 */
export function MobileNotificationBridge() {
  const navigate = useNavigate();
  const user = useMobileSession((s) => s.user);
  const liveSyncEnabled = useMobileSession((s) => s.liveSyncEnabled);

  const invitations = useMobileInvitations(user?.email);
  const notifications = useMobileNotifications(user?.uid);
  const memberships = useMobileMemberships(user?.uid);

  const invitesSeeded = useRef(false);
  const noticesSeeded = useRef(false);
  const runStates = useRef<Map<string, { status: AgentRunStatus; waiting: boolean }>>(new Map());

  // Request OS notification permission and keep Android LiveSync foreground service aligned
  useEffect(() => {
    if (!user) return;
    attachNotificationNavigation((route) => navigate(route));
    void ensureNotificationPermissions(true);
    void setBackgroundLiveSync(liveSyncEnabled);
    return () => {
      void setBackgroundLiveSync(false);
    };
  }, [user, liveSyncEnabled, navigate]);

  // 1. Live Workspace Invitation Alerts
  useEffect(() => {
    if (!user || invitations.loading) return;
    const seen = readSeenSet(SEEN_INVITES_KEY);

    if (!invitesSeeded.current) {
      invitesSeeded.current = true;
      for (const inv of invitations.items) seen.add(inv.inviteId);
      writeSeenSet(SEEN_INVITES_KEY, seen);
      return;
    }

    let changed = false;
    for (const inv of invitations.items) {
      if (seen.has(inv.inviteId)) continue;
      seen.add(inv.inviteId);
      changed = true;
      void haptic('success');
      void pushPhoneNotification({
        channel: 'invitations',
        title: 'New Workspace Invitation',
        body: `You were invited to join ${inv.workspaceName} as ${inv.role}.`,
        route: '/?tab=invites',
        onOpen: (r) => navigate(r),
      });
    }
    if (changed) writeSeenSet(SEEN_INVITES_KEY, seen);
  }, [user, invitations.loading, invitations.items, navigate]);

  // 2. Live User Notification Stream (Task start/end, agent questions, chat messages)
  useEffect(() => {
    if (!user || notifications.loading) return;
    const seen = readSeenSet(SEEN_NOTICES_KEY);

    if (!noticesSeeded.current) {
      noticesSeeded.current = true;
      for (const n of notifications.data) seen.add(n.id);
      writeSeenSet(SEEN_NOTICES_KEY, seen);
      return;
    }

    let changed = false;
    const freshCutoff = Date.now() - 5 * 60_000;
    for (const n of notifications.data) {
      if (seen.has(n.id)) continue;
      seen.add(n.id);
      changed = true;
      if (n.readAt || (n.createdAt ?? 0) < freshCutoff) continue;

      const isChat = Boolean(n.chatId) || n.kind === 'message' || n.kind === 'mentioned';
      const channel = isChat ? 'messages' : 'automations';
      const route = isChat
        ? `/${n.workspaceId}/inbox?chat=${encodeURIComponent(n.chatId ?? 'workspace')}`
        : n.issueId
          ? `/${n.workspaceId}/automations?issue=${encodeURIComponent(n.issueId)}`
          : `/${n.workspaceId}/inbox`;

      const heading = isChat
        ? 'New Message'
        : /started/i.test(n.title)
          ? 'Task Started on PC'
          : /question/i.test(n.title)
            ? 'Agent Needs Your Input'
            : /failed/i.test(n.title)
              ? 'Task Run Failed'
              : /ready|merged/i.test(n.title)
                ? 'Task Finished on PC'
                : 'Brainiac Update';

      void haptic(heading === 'Task Run Failed' ? 'warning' : 'light');
      void pushPhoneNotification({
        channel,
        title: heading,
        body: n.title,
        route,
        onOpen: (r) => navigate(r),
      });
    }
    if (changed) writeSeenSet(SEEN_NOTICES_KEY, seen);
  }, [user, notifications.loading, notifications.data, navigate]);

  // 3. Direct AgentRun Status Watcher for Admin/Owner Workspaces (instant start/end detection even before notification sync)
  const adminWsKey = memberships.data
    .filter((m) => m.role === 'owner' || m.role === 'admin')
    .map((m) => m.workspaceId)
    .slice(0, 5)
    .join(',');

  useEffect(() => {
    if (!user || !adminWsKey) return;
    const wsIds = adminWsKey.split(',').filter(Boolean);
    const unsubs = wsIds.map((wsId) => {
      let initial = true;
      return onSnapshot(
        query(collection(db, 'workspaces', wsId, 'agentRuns'), limit(50)),
        (snap) => {
          for (const d of snap.docs) {
            const run = { ...(d.data() as AgentRun), id: d.id };
            const key = `${wsId}/${run.id}`;
            const prev = runStates.current.get(key);
            const curr = { status: run.status, waiting: Boolean(run.waiting) };
            runStates.current.set(key, curr);
            if (initial || !prev) continue;
            if (run.runAsUserId !== user.uid && run.requestedBy !== user.uid) continue;

            const route = `/${wsId}/automations/run/${run.id}`;
            // Only emit fallback alert if status transitioned and notification stream hasn't already covered it
            if (prev.status !== 'running' && curr.status === 'running' && prev.status === 'starting') {
              // Covered by server `Task started on ...` notification; keep state warm
            } else if (!prev.waiting && curr.waiting) {
              // Covered by `The agent has a question on ...`; keep state warm
            } else if (prev.status === 'running' && curr.status === 'canceled') {
              void pushPhoneNotification({
                channel: 'automations',
                title: 'Task Canceled',
                body: `${run.identifier}: ${run.issueTitle}`,
                route,
                onOpen: (r) => navigate(r),
              });
            }
          }
          initial = false;
        },
        () => undefined,
      );
    });
    return () => unsubs.forEach((u) => u());
  }, [user, adminWsKey, navigate]);

  return null;
}
