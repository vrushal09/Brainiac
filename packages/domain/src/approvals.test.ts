import { describe, expect, it } from 'vitest';
import { approvalRequired, canonicalChange } from './approvals.js';

describe('approvalRequired (YG-14)', () => {
  it('holds destructive and visibility-changing agent actions', () => {
    expect(approvalRequired('deleteMilestone', { milestoneId: 'm1', confirm: true })?.action).toBe('milestone.delete');
    expect(approvalRequired('updateProject', { projectId: 'p', private: false })?.summary).toMatch(/visible to the whole workspace/);
    expect(approvalRequired('linkDocument', { documentId: 'd', targetType: 'project', targetId: 'p' })?.resourceId).toBe('d');
  });
  it('lets ordinary edits through', () => {
    expect(approvalRequired('updateProject', { projectId: 'p', name: 'New' })).toBeNull();
    expect(approvalRequired('linkDocument', { documentId: 'd', targetType: 'issue', targetId: 'i' })).toBeNull();
    expect(approvalRequired('createIssue', { title: 'x' })).toBeNull();
  });
  it('binds to the exact change regardless of key order', () => {
    expect(canonicalChange('updateProject', { a: 1, b: { d: 2, c: 3 } })).toBe(canonicalChange('updateProject', { b: { c: 3, d: 2 }, a: 1 }));
    expect(canonicalChange('updateProject', { private: true })).not.toBe(canonicalChange('updateProject', { private: false }));
  });
});
