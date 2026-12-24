import { pipeline } from 'node:stream/promises';
import { attachmentSchema, idSchema } from '@brainiac/domain';
import type { Response } from '../platform/https.js';
import { z } from 'zod';
import type { Actor } from '../core/authz.js';
import { deleteAttachment, downloadAttachment, listAttachments } from '../services/attachments.js';
import { downloadChatFile } from '../services/chats.js';

const issue = z.strictObject({ workspaceId: idSchema, issueId: idSchema });
const attachment = issue.extend({ attachmentId: idSchema });
const chatFile = z.strictObject({ workspaceId: idSchema, chatId: z.string().regex(/^[A-Za-z0-9_~-]{1,260}$/), messageId: idSchema });
const empty = z.strictObject({});
const base = '/workspaces/{workspaceId}/issues/{issueId}/attachments';

/** Path parameters of every file route; chat downloads use chatId and messageId in place of issueId. */
export type Path = { workspaceId: string; issueId: string; attachmentId?: string; chatId?: string; messageId?: string };

interface Route {
  name: string;
  method: 'GET' | 'DELETE';
  path: string;
  description: string;
  params: typeof issue | typeof attachment | typeof chatFile;
  binary?: boolean;
  response?: z.ZodType;
  execute: (actor: Actor, path: Path, res: Response) => Promise<void>;
}

const routes: Route[] = [
  {
    name: 'listAttachments', method: 'GET', path: base, params: issue,
    description: 'List up to 50 attachments on a visible issue',
    response: z.array(attachmentSchema),
    execute: async (actor, { workspaceId, issueId }, res) => {
      res.json({ data: await listAttachments(actor, workspaceId, issueId) });
    },
  },
  {
    name: 'downloadAttachment', method: 'GET', path: base + '/{attachmentId}/content', params: attachment,
    description: 'Stream verified content. Use issue document IDs. Only verified raster images are inline.',
    binary: true,
    execute: async (actor, { workspaceId, issueId, attachmentId }, res) => {
      const download = await downloadAttachment(actor, workspaceId, issueId, attachmentId!);
      res.set({
        // Keep the HTTP response fixed-length while piping from Storage.
        'Content-Length': String(download.contentLength),
        'Content-Type': download.contentType,
        'Content-Disposition': download.disposition,
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "sandbox; default-src 'none'",
        'Cache-Control': 'private, no-store',
      });
      await pipeline(download.stream, res);
    },
  },
  {
    name: 'deleteAttachment', method: 'DELETE', path: base + '/{attachmentId}', params: attachment,
    description: 'Delete an attachment as its uploader with issue write permission or as a workspace admin',
    response: z.strictObject({ id: idSchema, deleted: z.literal(true) }),
    execute: async (actor, { workspaceId, issueId, attachmentId }, res) => {
      res.json({ data: await deleteAttachment(actor, workspaceId, issueId, attachmentId!) });
    },
  },
  {
    name: 'downloadChatFile', method: 'GET', path: '/workspaces/{workspaceId}/chats/{chatId}/messages/{messageId}/file', params: chatFile,
    description: 'Download a file shared in a chat you take part in (signed-in users only, not tokens)',
    binary: true,
    execute: async (actor, { workspaceId, chatId, messageId }, res) => {
      const download = await downloadChatFile(actor, workspaceId, chatId!, messageId!);
      res.set({
        'Content-Type': download.contentType,
        'Content-Disposition': download.disposition,
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "sandbox; default-src 'none'",
        'Cache-Control': 'private, no-store',
      });
      res.send(download.bytes);
    },
  },
];

export const attachmentRoutes = routes.map((route) => ({
  ...route,
  query: empty,
  body: empty,
  success: '200',
  permission: route.method === 'GET' ? 'issues.read' : 'issues.update (uploader) or issues.delete (admin)',
  test: new RegExp(`^/api/v1${route.path.replace(/\{(\w+)\}/g, '(?<$1>[^/]+)')}/?$`),
}));
