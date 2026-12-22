import { describe, expect, it } from 'vitest';
import { parseChatCommands } from './chat-updates.js';

const people = [{ id: 'p', name: 'Priya Shah' }, { id: 'r', name: 'Done Raj' }];
const read = (body: string) => parseChatCommands(body, people, 'me');
const one = (body: string) => read(body).updates[0];

describe('chat updates', () => {
  it('reads clear status statements, including from issue links', () => {
    expect(one('ENG-1 is done')).toEqual({ identifier: 'ENG-1', status: 'completed' });
    expect(one('Working on [ENG-2](/w/issue/ENG-2) now')).toEqual({ identifier: 'ENG-2', status: 'started' });
    expect(one('ENG-3 ready for review')?.status).toBe('review');
    expect(one("we won't do ENG-4")?.status).toBe('canceled');
  });
  it('leaves questions, negations and plans alone', () => {
    for (const body of ['is ENG-1 done?', 'ENG-1 is not done', "ENG-1 isn't fixed", 'ENG-1 will be done tomorrow', 'ENG-1 needs to be fixed', 'looking at ENG-1']) {
      expect(one(body)).toEqual({ identifier: 'ENG-1' });
    }
  });
  it('assigns the mentioned person, or the author', () => {
    expect(one('@Priya Shah please take ENG-1')).toEqual({ identifier: 'ENG-1', assigneeIds: ['p'] });
    expect(one('assign ENG-1 to @Done Raj')).toEqual({ identifier: 'ENG-1', assigneeIds: ['r'] });
    expect(one("I'll take ENG-1")?.assigneeIds).toEqual(['me']);
    expect(one('@Priya Shah did you see ENG-1')?.assigneeIds).toBeUndefined();
    expect(one("don't assign ENG-1 to @Priya Shah")?.assigneeIds).toBeUndefined();
  });
  it('reads priority and due date', () => {
    expect(one('ENG-1 is urgent, due 2026-12-20')).toEqual({ identifier: 'ENG-1', priority: 1, dueDate: '2026-12-20' });
  });
  it('keeps each issue to its own clause', () => {
    expect(read('ENG-1 is done and ENG-2 is in progress').updates).toEqual([
      { identifier: 'ENG-1', status: 'completed' }, { identifier: 'ENG-2', status: 'started' },
    ]);
  });
  it('creates a task only when asked to', () => {
    expect(read('task: Fix the login page @Priya Shah').task).toEqual({ title: 'Fix the login page', assigneeIds: ['p'] });
  });
  it('turns a plain request to mentioned people into a task for all of them', () => {
    expect(read('@Priya Shah fix the login page').task).toEqual({ title: 'Fix the login page', assigneeIds: ['p'] });
    expect(read('@Priya Shah @Done Raj please update the docs.').task).toEqual({ title: 'Update the docs', assigneeIds: ['p', 'r'] });
    expect(read('@Priya Shah and @Done Raj can you review the PR?').task?.assigneeIds).toEqual(['p', 'r']);
    expect(read('ask @Priya Shah to prepare the release notes').task?.title).toBe('Prepare the release notes');
  });
  it('does not create tasks from chatter', () => {
    for (const body of ['@Priya Shah did you fix the login page?', '@Priya Shah thanks for the review', "@Priya Shah don't fix the login page", '@Priya Shah fix', 'fix the login page', '@Priya Shah please take ENG-1']) {
      expect(read(body).task).toBeNull();
    }
  });
});
