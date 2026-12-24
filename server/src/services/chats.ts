import { AUTO_MESSAGE_PREFIX, canAccessChat, MAX_CHAT_FILE_BYTES, parseChatId, sniffAttachment, isRasterAttachment, type ChatMessage } from '@brainiac/domain';
import { db, now } from '../core/admin.js';
import { authorize, type Actor } from '../core/authz.js';
import { AppError } from '../core/errors.js';
import { attachmentBucket } from './attachments.js';

/** The document that decides who is in a project chat: the project (a team), or an old grouping project. */
export async function chatTarget(ws: string, chatId: string) {
  const chat = parseChatId(chatId);
  if (chat?.kind === 'team') return db.doc(`workspaces/${ws}/teams/${chat.teamId}`).get();
  return chat?.kind === 'project' ? db.doc(`workspaces/${ws}/projects/${chat.projectId}`).get() : null;
}

/** Which of these users can currently take part in the chat. Ids come from clients: validate against member docs. */
export async function chatParticipants(ws: string, chatId: string, uids: string[]): Promise<Set<string>> {
  const chat = parseChatId(chatId);
  const ids = [...new Set(uids)].filter((u) => /^[A-Za-z0-9_-]{1,128}$/.test(u)).slice(0, 100);
  if (!chat || !ids.length) return new Set();
  const project = (await chatTarget(ws, chatId))?.data() ?? null;
  const snaps = await db.getAll(...ids.map((u) => db.doc(`workspaces/${ws}/members/${u}`)));
  return new Set(snaps.filter((snap) => {
    const m = snap.data();
    return m && canAccessChat(chatId, { userId: snap.id, role: m.role, deactivated: m.deactivated, teamIds: m.teamIds }, project);
  }).map((snap) => snap.id));
}

/**
 * Posts a message Brainiac wrote in a member's name (an assigned task, a workflow report). The member must be able to
 * take part in the chat themself. The same `key` is only ever posted once.
 */
export async function postAutoMessage(ws: string, chatId: string, authorId: string, key: string, body: string): Promise<boolean> {
  if (!(await chatParticipants(ws, chatId, [authorId])).has(authorId)) return false;
  const id = `${AUTO_MESSAGE_PREFIX}${key}`.slice(0, 128);
  await db.doc(`workspaces/${ws}/chats/${chatId}/messages/${id}`)
    .create({ id, authorId, body, mentions: [], file: null, createdAt: now(), deletedAt: null })
    .catch((error: { code?: number }) => { if (error.code !== 6) throw error; });
  return true;
}

export async function downloadChatFile(actor: Actor, ws: string, chatId: string, messageId: string) {
  // Chat is for people: API and agent tokens never read it.
  if (actor.token) throw new AppError('permission-denied', 'Chat is not available to tokens');
  await authorize(actor, ws, 'workspace.read');
  if (!(await chatParticipants(ws, chatId, [actor.uid])).has(actor.uid)) throw new AppError('not-found', 'File not found');
  const message = (await db.doc(`workspaces/${ws}/chats/${chatId}/messages/${messageId}`).get()).data() as ChatMessage | undefined;
  if (!message?.file || message.deletedAt) throw new AppError('not-found', 'File not found');
  const file = attachmentBucket().file(`workspaces/${ws}/chats/${chatId}/${message.file.id}/${message.file.name}`);
  const [metadata] = await file.getMetadata().catch(() => { throw new AppError('not-found', 'File not found'); });
  if (Number(metadata.size) > MAX_CHAT_FILE_BYTES) throw new AppError('not-found', 'File not found');
  const [bytes] = await file.download({ decompress: false });
  const contentType = sniffAttachment(bytes, message.file.name);
  if (!contentType) throw new AppError('failed-precondition', 'This file type is not allowed');
  return {
    bytes,
    contentType,
    disposition: `${isRasterAttachment(contentType) ? 'inline' : 'attachment'}; filename="${message.file.name}"`,
  };
}
