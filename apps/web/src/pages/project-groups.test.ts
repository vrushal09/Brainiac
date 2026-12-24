import { describe, expect, it } from 'vitest';
import type { Document, Team, Workflow } from '@brainiac/domain';
import { groupDocsByProject, groupWorkflowsByProject } from './project-groups';

const team = (id: string, name: string) => ({ id, name } as Team);
const wf = (id: string, teamId: string, name: string, extra?: Partial<Workflow>) => ({ id, teamId, name, ...extra } as Workflow);
const doc = (id: string, teamId: string | null, title: string, updatedAt: number, extra?: Partial<Document>) =>
  ({ id, teamId, title, updatedAt, parentId: null, ...extra } as Document);

describe('groupWorkflowsByProject', () => {
  it('groups workflows by project and sorts projects and workflows alphabetically', () => {
    const teams = new Map([['t1', team('t1', 'Zeta')], ['t2', team('t2', 'Alpha')]]);
    const grouped = groupWorkflowsByProject(
      [wf('w1', 't1', 'Beta'), wf('w2', 't2', 'Nightly'), wf('w3', 't2', 'Daily'), wf('w4', 'missing', 'Orphan')],
      teams,
    );
    expect(grouped.map((g) => [g.team.name, g.workflows.map((w) => w.name)])).toEqual([
      ['Alpha', ['Daily', 'Nightly']],
      ['Zeta', ['Beta']],
    ]);
  });
});

describe('groupDocsByProject', () => {
  it('groups documents by project and nests workflow extra docs and child docs under their parent', () => {
    const teams = new Map([['t1', team('t1', 'Alpha')], ['t2', team('t2', 'Beta')]]);
    const workflows = [wf('w1', 't1', 'Weekly', { documentId: 'd1', extraDocuments: { 'notes.md': 'd2' } })];
    const docs = [
      doc('d1', 't1', 'Weekly', 100),
      doc('d2', 't1', 'Weekly: notes', 200),
      doc('d3', 't1', 'Standalone', 150),
      doc('d4', 't2', 'Beta root', 50),
      doc('d5', 't2', 'Beta child', 60, { parentId: 'd4' }),
      doc('d6', null, 'Workspace note', 300),
    ];
    const grouped = groupDocsByProject(docs, workflows, teams);
    expect(grouped.map((g) => ({
      label: g.label,
      count: g.count,
      tree: g.nodes.map((n) => ({ id: n.doc.id, children: n.children.map((c) => c.id) })),
    }))).toEqual([
      { label: 'Alpha', count: 3, tree: [{ id: 'd1', children: ['d2'] }, { id: 'd3', children: [] }] },
      { label: 'Beta', count: 2, tree: [{ id: 'd4', children: ['d5'] }] },
      { label: 'Workspace', count: 1, tree: [{ id: 'd6', children: [] }] },
    ]);
  });

  it('promotes child docs to top-level when their parent is filtered out', () => {
    const teams = new Map([['t1', team('t1', 'Alpha')]]);
    const workflows = [wf('w1', 't1', 'Weekly', { documentId: 'd1', extraDocuments: { 'notes.md': 'd2' } })];
    const grouped = groupDocsByProject([doc('d2', 't1', 'Weekly: notes', 200)], workflows, teams);
    expect(grouped[0]!.nodes.map((n) => n.doc.id)).toEqual(['d2']);
  });
});
