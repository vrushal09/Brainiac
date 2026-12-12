/**
 * Chat ids encode who may take part, so access never depends on a separate membership list
 * (the server applies the same rules):
 *  - `workspace`           every member
 *  - `team_<teamId>`       everyone who can see the project (stored as a team), as for its issues
 *  - `project_<projectId>` the old grouping projects' people and lead, plus workspace admins
 *  - `dm_<uid>~<uid>`      exactly those two people, uids sorted
 */
import { memberCanSeeTeam, type Role } from './roles.js';

export const WORKSPACE_CHAT = 'workspace';
export const MAX_CHAT_BODY = 8000;
export const MAX_CHAT_MENTIONS = 50;
export const MAX_CHAT_FILE_BYTES = 10 * 1024 * 1024;
export const CHAT_PAGE = 100;

export const projectChatId = (projectId: string) => `project_${projectId}`;
export const teamChatId = (teamId: string) => `team_${teamId}`;
export const dmChatId = (a: string, b: string) => `dm_${[a, b].sort().join('~')}`;

export type ChatRef =
  | { kind: 'workspace' }
  | { kind: 'project'; projectId: string }
  | { kind: 'team'; teamId: string }
  | { kind: 'dm'; userIds: [string, string] };

export function parseChatId(id: string): ChatRef | null {
  if (id === WORKSPACE_CHAT) return { kind: 'workspace' };
  const project = /^project_([A-Za-z0-9_-]{1,128})$/.exec(id);
  if (project) return { kind: 'project', projectId: project[1]! };
  const team = /^team_([A-Za-z0-9_-]{1,128})$/.exec(id);
  if (team) return { kind: 'team', teamId: team[1]! };
  const dm = /^dm_([A-Za-z0-9_-]{1,128})~([A-Za-z0-9_-]{1,128})$/.exec(id);
  return dm && dm[1]! < dm[2]! ? { kind: 'dm', userIds: [dm[1]!, dm[2]!] } : null;
}

export function canAccessChat(
  chatId: string,
  member: { userId: string; role: string; deactivated?: boolean; projectAccess?: string; teamIds?: readonly string[] | null },
  project?: { memberIds?: string[]; leadId?: string | null; private?: boolean } | null,
): boolean {
  const chat = parseChatId(chatId);
  if (!chat || member.deactivated) return false;
  if (chat.kind === 'workspace') return true;
  if (chat.kind === 'dm') return chat.userIds.includes(member.userId);
  if (!project) return false;
  if (chat.kind === 'team') return memberCanSeeTeam({ role: member.role as Role, teamIds: member.teamIds }, chat.teamId, project.private === true);
  // Shared projects are part of the workspace: everyone is on them unless their project access was narrowed.
  return member.role === 'owner' || member.role === 'admin' || project.leadId === member.userId || (project.memberIds ?? []).includes(member.userId) || (project!.private !== true && (member.projectAccess ?? 'all') === 'all');
}

export interface ChatMessage {
  id: string;
  authorId: string;
  body: string;
  /** User ids mentioned with @. */
  mentions: string[];
  file: { id: string; name: string; size: number } | null;
  createdAt: number;
  deletedAt: number | null;
  /** What the server changed because of this message. Server-written only. */
  applied?: string[];
}
