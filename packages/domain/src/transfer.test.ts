import { describe, expect, it } from 'vitest';
import { unpackProject, type Receiving, type TransferPack } from './transfer.js';

const pack: TransferPack = {
  version: 1,
  workspaceId: 'a',
  team: { id: 't1', data: { id: 't1', name: 'Website', key: 'WEB', private: false, issueCounter: 7 } },
  statuses: [{ id: 's1', data: { id: 's1', teamId: 't1', name: 'Todo' } }],
  labels: [{ id: 'l1', data: { id: 'l1', name: 'Bug', teamId: null } }, { id: 'l2', data: { id: 'l2', name: 'New', teamId: 't1' } }],
  issues: [{
    id: 'i1',
    data: {
      id: 'i1', number: 3, statusId: 's1', labelIds: ['l1', 'l2'], assigneeIds: ['both', 'gone'], subscriberIds: [],
      creatorId: 'gone', parentId: null, description: '![x](/workspaces/a/issues/i1/attachments/f/content)',
    },
    comments: [{ id: 'c1', data: { authorId: 'gone', body: 'hi', mentions: ['gone'] } }],
    activity: [], attachments: [],
  }],
  relations: [{ id: 'r', data: { fromIssueId: 'i1', toIssueId: 'elsewhere' } }],
  documents: [],
  people: { gone: 'Sam' },
};

const to: Receiving = {
  workspaceId: 'b', teamId: 'n', actorId: 'me', members: new Set(['me', 'both']), labels: [{ id: 'own', name: 'bug' }],
  takenKeys: ['WEB'], issueIds: new Map([['i1', 'i1']]), documentIds: new Map(), now: 5,
};

describe('unpackProject', () => {
  it('gives the project a free key and keeps task numbers', () => {
    const out = unpackProject(pack, to);
    expect(out.team.key).not.toBe('WEB');
    expect(out.issues[0]!.data.identifier).toBe(`${String(out.team.key)}-3`);
    expect(out.issueCounter).toBe(7);
  });

  it('keeps only people who are in the receiving workspace, and names the others on their comments', () => {
    const [issue] = unpackProject(pack, to).issues;
    expect(issue!.data).toMatchObject({ assigneeIds: ['both'], creatorId: 'me', statusId: 'n-s1', labelIds: ['own', 'n-l2'] });
    expect(issue!.comments[0]!.data).toMatchObject({ authorName: 'Sam', mentions: [] });
  });

  it('points pictures at their new address and drops links to tasks left behind', () => {
    const out = unpackProject(pack, to);
    expect(out.issues[0]!.data.description).toContain('/workspaces/b/issues/i1/attachments/f/content');
    expect(out.relations).toEqual([]);
    expect(out.labels.map((l) => l.id)).toEqual(['n-l2']);
  });
});
