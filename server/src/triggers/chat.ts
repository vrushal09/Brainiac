/** Notifies people mentioned in a chat message, and applies the issue updates written in group chats. */
import { onDocumentCreated } from '../platform/events.js';
import { AUTO_MESSAGE_PREFIX, parseChatId } from '@brainiac/domain';
import { db, now, REGION } from '../core/admin.js';
import { applyChatCommands } from '../services/chat-actions.js';
import { chatParticipants, chatTarget } from '../services/chats.js';

export const onChatMessageCreated = onDocumentCreated(
  { document: 'workspaces/{ws}/chats/{chatId}/messages/{messageId}', region: REGION, maxInstances: 3 },
  async (event) => {
    const { ws, chatId, messageId } = event.params;
    const message = event.data?.data();
    const chat = parseChatId(chatId);
    if (!message || !chat) return;
    const authorId = String(message.authorId);
    const mentions: string[] = Array.isArray(message.mentions) ? message.mentions.filter((m: unknown) => typeof m === 'string').slice(0, 50) : [];
    const direct = chat.kind === 'dm' ? chat.userIds : [];
    const allowed = await chatParticipants(ws, chatId, [...mentions, ...direct, authorId]);
    // Rules already stopped outsiders posting; check again, since what follows writes with admin rights.
    if (!allowed.delete(authorId)) return;

    // The event can be delivered twice; creating the marker first means updates are applied once.
    const t = now();
    const first = await db.doc(`_server/events/processed/${event.id}`).create({ at: t, expireAt: new Date(t + 7 * 86_400_000) })
      .then(() => true, (error: { code?: number }) => { if (error.code === 6) return false; throw error; });
    if (!first) return;

    // What Brainiac wrote itself (a report quotes task names and states) is never read as an instruction.
    const applied = messageId.startsWith(AUTO_MESSAGE_PREFIX) ? [] : await applyChatCommands(ws, chatId, { authorId, body: String(message.body ?? ''), mentions });
    if (applied.length) await event.data!.ref.update({ applied });
    if (!allowed.size) return;

    const author = (await db.doc(`workspaces/${ws}/members/${authorId}`).get()).get('displayName') ?? 'Someone';
    const where = chat.kind === 'workspace'
      ? 'the workspace chat'
      : chat.kind !== 'dm' ? `${(await chatTarget(ws, chatId))?.get('name') ?? 'a project'} chat` : null;
    const batch = db.batch();
    for (const uid of allowed) {
      const mentioned = mentions.includes(uid);
      if (!mentioned && chat.kind !== 'dm') continue;
      // One notification per message and person, so a redelivered event can't duplicate it.
      const ref = db.doc(`users/${uid}/notifications/chat-${messageId}`);
      batch.set(ref, {
        id: ref.id, workspaceId: ws, kind: mentioned ? 'mentioned' : 'message', chatId, issueId: null, issueIdentifier: null,
        title: mentioned && where ? `${author} mentioned you in ${where}` : `${author} sent you a message`,
        actorId: authorId, createdAt: t, readAt: null, archivedAt: null,
      });
    }
    await batch.commit();
  },
);
