import type { Priority } from '@brainiac/domain';

/** A new issue closed before it was created, kept per project until it is. */
export interface IssueDraft {
  title: string;
  description: string;
  statusId?: string;
  priority: Priority;
  assigneeIds: string[];
  labelIds: string[];
  dueDate: string | null;
}

/** Files cannot go in localStorage: they are kept while the app stays open. */
const files = new Map<string, File[]>();

export function loadDraft(key: string): (IssueDraft & { files: File[] }) | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? { ...(JSON.parse(raw) as IssueDraft), files: files.get(key) ?? [] } : null;
  } catch {
    return null;
  }
}

export function clearDraft(key: string) {
  localStorage.removeItem(key);
  files.delete(key);
}

/** Only written work is worth keeping: without text or files there is no draft. */
export function saveDraft(key: string, draft: IssueDraft, attached: File[]) {
  if (!draft.title.trim() && !draft.description.trim() && !attached.length) return clearDraft(key);
  localStorage.setItem(key, JSON.stringify(draft));
  files.set(key, attached);
}
