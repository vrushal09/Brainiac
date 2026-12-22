import { describe, expect, it } from 'vitest';
import { canAccessChat, dmChatId, parseChatId, projectChatId } from './chat.js';

const m = (userId: string, role = 'member') => ({ userId, role });

describe('chat ids', () => {
  it('builds one direct chat per pair', () => {
    expect(dmChatId('b', 'a')).toBe('dm_a~b');
    expect(parseChatId('dm_a~b')).toEqual({ kind: 'dm', userIds: ['a', 'b'] });
    expect(parseChatId('dm_b~a')).toBeNull();
    expect(parseChatId('other')).toBeNull();
  });
  it('limits direct chats to the two people, admins included', () => {
    expect(canAccessChat('dm_a~b', m('a'))).toBe(true);
    expect(canAccessChat('dm_a~b', m('c', 'owner'))).toBe(false);
  });
  it('limits project chats to project people and admins', () => {
    const project = { memberIds: ['a'], leadId: 'b' };
    const id = projectChatId('p1');
    expect(canAccessChat(id, m('a'), project)).toBe(true);
    expect(canAccessChat(id, m('b'), project)).toBe(true);
    expect(canAccessChat(id, { ...m('c'), projectAccess: 'custom' }, project)).toBe(false);
    expect(canAccessChat(id, m('c'), project)).toBe(true);
    expect(canAccessChat(id, m('c'), { ...project, private: true })).toBe(false);
    expect(canAccessChat(id, m('c', 'admin'), project)).toBe(true);
    expect(canAccessChat(id, m('a'), null)).toBe(false);
  });
  it('refuses deactivated members', () => {
    expect(canAccessChat('workspace', { userId: 'a', role: 'member', deactivated: true })).toBe(false);
  });
});

describe('team chat', () => {
  const who = (role: string, teamIds: string[] = []) => ({ userId: 'u', role, teamIds });

  it('is open to whoever can see the team', () => {
    expect(parseChatId('team_eng')).toEqual({ kind: 'team', teamId: 'eng' });
    expect(canAccessChat('team_eng', who('member'), { private: false })).toBe(true);
    expect(canAccessChat('team_eng', who('guest'), { private: false })).toBe(false);
    expect(canAccessChat('team_eng', who('guest', ['eng']), { private: false })).toBe(true);
    expect(canAccessChat('team_eng', who('member'), { private: true })).toBe(false);
    expect(canAccessChat('team_eng', who('admin'), { private: true })).toBe(true);
    expect(canAccessChat('team_eng', who('member'), null)).toBe(false);
  });
});
