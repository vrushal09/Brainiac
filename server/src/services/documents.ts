import { buildSearchTokens, idSchema, type Document } from '@brainiac/domain';
import { documentCreate, documentLink, documentUpdate } from '@brainiac/mcp';
import type { DocumentReference, Transaction } from '@brainiac/localdb/admin';
import { db, now } from '../core/admin.js';
import { audit } from '../core/audit.js';
import { authorize, type Actor, type WorkspaceContext } from '../core/authz.js';
import { AppError, parse } from '../core/errors.js';
import { visibleProject } from './projects.js';
import { issueFromSnap } from './issues.js';
import { issueVisible, pageById, visibleTeam, workspaceRef } from './teams.js';

type StoredDocument = Document & { issueIds?: string[] };

function serializeDocument(document: StoredDocument) {
  const { searchTokens: _tokens, ...data } = document;
  return { ...data, issueIds: document.issueIds ?? [] };
}

function documents(workspaceId: string) {
  return workspaceRef(workspaceId).collection('documents');
}

async function readDocument(ref: DocumentReference, tx?: Transaction): Promise<StoredDocument> {
  const snap = tx ? await tx.get(ref) : await ref.get();
  if (!snap.exists || snap.get('archivedAt')) throw new AppError('not-found', 'Document not found');
  return { ...(snap.data() as StoredDocument), id: snap.id };
}

async function visibleLinkedIssue(ctx: WorkspaceContext, id: string, tx?: Transaction) {
  const ref = workspaceRef(ctx.workspaceId).collection('issues').doc(parse(idSchema, id));
  const snap = tx ? await tx.get(ref) : await ref.get();
  if (!snap.exists) throw new AppError('not-found', 'Issue not found');
  const issue = issueFromSnap(snap);
  await visibleTeam(ctx, issue.teamId, tx);
  if (!issueVisible(ctx, issue)) throw new AppError('not-found', 'Issue not found');
}

async function validateVisibility(ctx: WorkspaceContext, original: StoredDocument, tx?: Transaction) {
  const visited = new Set<string>();
  let document = original;
  for (;;) {
    if (visited.size >= 10 || visited.has(document.id)) throw new AppError('not-found', 'Document not found');
    visited.add(document.id);
    if (document.projectId) await visibleProject(ctx, document.projectId, tx);
    if (document.teamId) await visibleTeam(ctx, document.teamId, tx);
    for (const issueId of document.issueIds ?? []) await visibleLinkedIssue(ctx, issueId, tx);
    if (!document.parentId) break;
    document = await readDocument(documents(ctx.workspaceId).doc(parse(idSchema, document.parentId)), tx);
  }
}

export async function visibleDocument(ctx: WorkspaceContext, documentId: string, tx?: Transaction) {
  const document = await readDocument(documents(ctx.workspaceId).doc(parse(idSchema, documentId)), tx);
  await validateVisibility(ctx, document, tx);
  return document;
}

export async function searchDocuments(actor: Actor, workspaceId: string, q: string, limit: number, cursor?: string) {
  const ctx = await authorize(actor, workspaceId, 'documents.read');
  const token = q.toLowerCase().match(/[a-z0-9]{2,}/)?.[0]?.slice(0, 10);
  if (!token) throw new AppError('invalid-argument', 'Search needs a token of at least two letters or digits');
  return pageById(documents(workspaceId).where('searchTokens', 'array-contains', token), limit, cursor, async (snap) => {
    const doc = { ...(snap.data() as StoredDocument), id: snap.id };
    if (doc.archivedAt) return null;
    try {
      await validateVisibility(ctx, doc);
      const { content: _content, ...summary } = serializeDocument(doc);
      return summary;
    } catch (error) {
      if (error instanceof AppError && error.code === 'not-found') return null;
      throw error;
    }
  });
}

export async function getDocument(actor: Actor, workspaceId: string, documentId: string) {
  const ctx = await authorize(actor, workspaceId, 'documents.read');
  return serializeDocument(await visibleDocument(ctx, documentId));
}

function snapshot(tx: Transaction, ref: DocumentReference, document: StoredDocument, editor: string, savedAt: number) {
  tx.create(ref.collection('versions').doc(String(document.version)), {
    version: document.version, title: document.title, content: document.content, icon: document.icon,
    parentId: document.parentId, projectId: document.projectId, issueIds: document.issueIds ?? [],
    editedBy: editor, previousEditor: document.lastEditedBy, savedAt,
  });
}

/**
 * Shared document ACL, also enforced on reads: `restricted` mirrors the linked
 * project's privacy, and a child page always belongs to its parent's project.
 */
async function aclFields(ctx: WorkspaceContext, projectId: string | null, parentId: string | null, tx: Transaction, teamId?: string | null) {
  let team = teamId ?? null;
  if (parentId) {
    const parent = await readDocument(documents(ctx.workspaceId).doc(parse(idSchema, parentId)), tx);
    if ((parent.projectId ?? null) !== projectId) {
      throw new AppError('invalid-argument', "A child document must belong to its parent's project");
    }
    team = parent.teamId ?? null;
  }
  const project = projectId ? await visibleProject(ctx, projectId, tx) : null;
  const teamPrivate = team ? (await visibleTeam(ctx, team, tx)).private === true : false;
  return { projectId, ...(team ? { teamId: team } : {}), restricted: project?.private === true || teamPrivate };
}

export async function createDocument(actor: Actor, workspaceId: string, raw: unknown) {
  const ctx = await authorize(actor, workspaceId, 'documents.write');
  const input = parse(documentCreate, raw);
  const ref = documents(workspaceId).doc();
  const t = now();
  const document: StoredDocument = {
    ...input, id: ref.id, restricted: false, issueIds: [], authorId: actor.uid, lastEditedBy: actor.uid,
    version: 1, createdAt: t, updatedAt: t, archivedAt: null,
    searchTokens: buildSearchTokens(input.title, input.content),
  };
  await db.runTransaction(async (tx) => {
    await validateVisibility(ctx, document, tx);
    Object.assign(document, await aclFields(ctx, input.projectId, input.parentId, tx));
    tx.create(ref, document);
  });
  await audit(workspaceId, actor, 'document.created', 'document', ref.id);
  return serializeDocument(document);
}

async function editDocument(ctx: WorkspaceContext, id: string, version: number, changes:
  (current: StoredDocument, tx: Transaction) => Promise<Partial<StoredDocument>>) {
  const ref = documents(ctx.workspaceId).doc(parse(idSchema, id));
  return db.runTransaction(async (tx) => {
    const document = await visibleDocument(ctx, id, tx);
    if (document.version !== version) {
      throw new AppError('failed-precondition', 'Document version changed', { version: document.version });
    }
    const patch = {
      ...await changes(document, tx),
      version: version + 1, lastEditedBy: ctx.actor.uid, updatedAt: now(),
    };
    const next = { ...document, ...patch };
    tx.update(ref, patch);
    snapshot(tx, ref, document, ctx.actor.uid, patch.updatedAt);
    return serializeDocument(next);
  });
}

export async function updateDocument(actor: Actor, workspaceId: string, documentId: string, raw: unknown) {
  const ctx = await authorize(actor, workspaceId, 'documents.write');
  const { version, ...patch } = parse(documentUpdate, raw);
  const document = await editDocument(ctx, documentId, version, async (current) => ({
    ...patch, searchTokens: buildSearchTokens(patch.title ?? current.title, patch.content ?? current.content),
  }));
  await audit(workspaceId, actor, 'document.updated', 'document', documentId);
  return document;
}

export async function linkDocument(actor: Actor, workspaceId: string, documentId: string, raw: unknown) {
  const ctx = await authorize(actor, workspaceId, 'documents.write');
  const input = parse(documentLink, raw);
  const document = await editDocument(ctx, documentId, input.version, async (current, tx) => {
    if (input.targetType === 'project') {
      // Moving a page into a project changes who can read it; its subtree would keep the old ACL.
      const children = await tx.get(documents(ctx.workspaceId).where('parentId', '==', current.id).limit(1));
      if (!children.empty) throw new AppError('failed-precondition', 'Move or link child documents first');
      return aclFields(ctx, input.targetId, current.parentId, tx, current.teamId);
    }
    await visibleLinkedIssue(ctx, input.targetId, tx);
    const issueIds = [...new Set([...(current.issueIds ?? []), input.targetId])];
    if (issueIds.length > 20) throw new AppError('resource-exhausted', 'Document has reached its issue link limit');
    return { issueIds };
  });
  await audit(workspaceId, actor, 'document.linked', 'document', documentId);
  return document;
}
