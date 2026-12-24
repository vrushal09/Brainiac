import type { Document, Team, Workflow } from '@brainiac/domain';

export interface ProjectWorkflowGroup {
  team: Team;
  workflows: Workflow[];
}

/** Groups workflows by project (team), sorted alphabetically by project name, then workflow name. */
export function groupWorkflowsByProject(
  workflows: readonly Workflow[],
  teamById: ReadonlyMap<string, Team>,
): ProjectWorkflowGroup[] {
  const buckets = new Map<string, { team: Team; workflows: Workflow[] }>();
  for (const w of workflows) {
    const team = teamById.get(w.teamId);
    if (!team) continue;
    let bucket = buckets.get(team.id);
    if (!bucket) {
      bucket = { team, workflows: [] };
      buckets.set(team.id, bucket);
    }
    bucket.workflows.push(w);
  }
  return [...buckets.values()]
    .map((g) => ({ ...g, workflows: g.workflows.sort((a, b) => a.name.localeCompare(b.name)) }))
    .sort((a, b) => a.team.name.localeCompare(b.team.name));
}

export interface DocTreeNode {
  doc: Document;
  children: Document[];
}

export interface ProjectDocGroup {
  id: string;
  team: Team | null;
  label: string;
  nodes: DocTreeNode[];
  count: number;
}

/**
 * Groups documents by project, and nests sub-documents under their parent `<Document>`
 * (either via `parentId` or via a workflow's `documentId` -> `extraDocuments`).
 */
export function groupDocsByProject(
  docs: readonly Document[],
  workflows: readonly Pick<Workflow, 'documentId' | 'extraDocuments'>[],
  teamById: ReadonlyMap<string, Team>,
): ProjectDocGroup[] {
  // Map extra workflow docs to their parent workflow's main report document.
  const workflowParent = new Map<string, string>();
  for (const w of workflows) {
    if (!w.documentId) continue;
    for (const extraId of Object.values(w.extraDocuments ?? {})) {
      if (extraId && extraId !== w.documentId) workflowParent.set(extraId, w.documentId);
    }
  }

  const buckets = new Map<string, { id: string; team: Team | null; label: string; docs: Document[] }>();
  for (const d of docs) {
    const team = d.teamId ? (teamById.get(d.teamId) ?? null) : null;
    const id = team ? team.id : '__workspace__';
    const label = team ? team.name : 'Workspace';
    let bucket = buckets.get(id);
    if (!bucket) {
      bucket = { id, team, label, docs: [] };
      buckets.set(id, bucket);
    }
    bucket.docs.push(d);
  }

  const groups: ProjectDocGroup[] = [];
  for (const bucket of buckets.values()) {
    const byId = new Map(bucket.docs.map((d) => [d.id, d]));
    const childrenByParent = new Map<string, Document[]>();
    const roots: Document[] = [];

    for (const d of bucket.docs) {
      const parentId = (d.parentId && byId.has(d.parentId) && d.parentId !== d.id)
        ? d.parentId
        : (workflowParent.has(d.id) && byId.has(workflowParent.get(d.id)!) ? workflowParent.get(d.id)! : null);
      if (parentId) {
        const list = childrenByParent.get(parentId) ?? [];
        list.push(d);
        childrenByParent.set(parentId, list);
      } else {
        roots.push(d);
      }
    }

    const nodes: DocTreeNode[] = roots
      .map((doc) => ({
        doc,
        children: (childrenByParent.get(doc.id) ?? []).sort((a, b) => b.updatedAt - a.updatedAt),
      }))
      .sort((a, b) => {
        const aMax = Math.max(a.doc.updatedAt, ...a.children.map((c) => c.updatedAt));
        const bMax = Math.max(b.doc.updatedAt, ...b.children.map((c) => c.updatedAt));
        return bMax - aMax;
      });

    groups.push({ id: bucket.id, team: bucket.team, label: bucket.label, nodes, count: bucket.docs.length });
  }

  return groups.sort((a, b) => {
    if (!a.team && b.team) return 1;
    if (a.team && !b.team) return -1;
    return a.label.localeCompare(b.label);
  });
}
