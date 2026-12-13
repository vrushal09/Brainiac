/**
 * Reads issue updates out of a group chat message. Deliberately rule based and conservative: it acts only
 * on clear statements about a named issue, and leaves questions, negations and plans alone.
 */
export type ChatStatus = 'unstarted' | 'started' | 'review' | 'completed' | 'canceled' | 'backlog';

export interface ChatIssueUpdate {
  identifier: string;
  status?: ChatStatus;
  priority?: 1 | 2 | 3 | 4;
  assigneeIds?: string[];
  dueDate?: string;
}

export interface ChatCommands {
  /** Every issue named in the message, each with the changes it asks for (possibly none). */
  updates: ChatIssueUpdate[];
  /** "task: <title> @person", or a plain request to mentioned people ("@Priya fix the login page"), creates a new issue. */
  task: { title: string; assigneeIds: string[] } | null;
}

export const MAX_CHAT_ISSUES = 3;
const IDENTIFIER = /\b[A-Z][A-Z0-9]{1,5}-\d{1,6}\b/g;

const UNSURE = /\?|n't\b|\b(not|never|no|should|will|would|could|can|may|might|when|if|until|before|after|once|almost|nearly|half|partially|need|needs|must|let'?s|try|trying|please|want)\b/;
const STATUS: [ChatStatus, RegExp][] = [
  ['review', /\b(in review|ready for review|pr (is )?(up|open|raised))\b/],
  ['completed', /\b(done|completed|complete|finished|fixed|closed|shipped|resolved)\b/],
  ['started', /\b(in progress|started|starting|working on|picked up|picking up|wip)\b/],
  ['backlog', /\bmoved? (it )?(back )?to (the )?backlog\b/],
  ['unstarted', /\bmoved? (it )?(back )?to (the )?to[ -]?do\b/],
];
const PRIORITY: [1 | 2 | 3 | 4, RegExp][] = [[1, /\burgent\b/], [2, /\bhigh priority\b/], [3, /\bmedium priority\b/], [4, /\blow priority\b/]];

function changes(segment: string, authorId: string): Omit<ChatIssueUpdate, 'identifier'> {
  const text = segment.toLowerCase().replace(/’/g, "'");
  const out: Omit<ChatIssueUpdate, 'identifier'> = {};
  const mentioned = [...segment.matchAll(/@\{([A-Za-z0-9_-]+)\}/g)].map((m) => m[1]!);
  const negated = /\b(don'?t|do not|not|never)\b/.test(text);

  if (/\b(cancell?ed|won'?t (do|fix))\b/.test(text) && !text.includes('?')) out.status = 'canceled';
  else if (!UNSURE.test(text)) out.status = STATUS.find(([, re]) => re.test(text))?.[0];
  if (!out.status) delete out.status;

  if (!negated) {
    // "@Priya please take ENG-1", "assign ENG-1 to @Priya", "ENG-1 is yours @Priya"
    if (mentioned.length && /\b(assign|assigned|assigning|take|handle|own|pick up|can you|could you|please|yours)\b/.test(text)) out.assigneeIds = mentioned.slice(0, 10);
    else if (!mentioned.length && !text.includes('?') && /\b(i'll take|i will take|i am on|i'm on|i've got|i am taking|i'm taking|assign (it |this )?to me|assign me)\b/.test(text)) out.assigneeIds = [authorId];
    if (!text.includes('?')) {
      const priority = PRIORITY.find(([, re]) => re.test(text))?.[0];
      if (priority) out.priority = priority;
      const due = /\bdue (?:on |by )?(\d{4}-\d{2}-\d{2})\b/.exec(text)?.[1];
      if (due && !Number.isNaN(Date.parse(due))) out.dueDate = due;
    }
  }
  return out;
}

const VERBS = 'fix|implement|build|create|update|add|write|prepare|review|check|test|design|make|send|deploy|investigate|finish|complete|do|handle|take|look|work|set|setup|remove|delete|refactor|research|draft|schedule|follow|migrate|upgrade|debug|improve|clean|document|plan|ship|publish|run|move|change|connect|configure|submit|call|email|share|record|arrange|organi[sz]e|collect|gather|verify|finali[sz]e';
const PEOPLE = String.raw`((?:@\{[A-Za-z0-9_-]+\}[\s,&]*(?:and\s+)?)+)`;
const POLITE = String.raw`(?:(?:please|pls|plz|kindly)\s+)?`;
const REQUEST = new RegExp(
  String.raw`^\s*${PEOPLE}${POLITE}((?:(?:can|could|would|will)\s+you\s+|you\s+(?:need|have|should|must|ought)\s+to\s+|to\s+)?)${POLITE}((?:${VERBS})\b[^\n]*)`, 'i',
);
const ASK = new RegExp(String.raw`\b(?:ask|tell)\s+${PEOPLE}to\s+((?:${VERBS})\b[^\n]*)`, 'i');

/** "@Divyam fix the login page", "@A @B please update the docs", "ask @A to ...": a request to the mentioned people. */
function requestedTask(text: string): { title: string; assigneeIds: string[] } | null {
  const first = REQUEST.exec(text);
  const ask = first ? null : ASK.exec(text);
  const people = first?.[1] ?? ask?.[1];
  const rest = first?.[3] ?? ask?.[2];
  if (!people || !rest) return null;
  const lower = rest.toLowerCase().replace(/’/g, "'");
  if (/\b(don'?t|do not|not|never|isn'?t|wasn'?t)\b/.test(lower)) return null;
  // A question only counts as a request when it asks "can you ...".
  if (text.includes('?') && !(first?.[2] && /(can|could|would|will)\s+you/i.test(first[2]))) return null;
  const assigneeIds = [...new Set([...people.matchAll(/@\{([A-Za-z0-9_-]+)\}/g)].map((m) => m[1]!))].slice(0, 10);
  const title = rest.replace(/@\{[A-Za-z0-9_-]+\}/g, '').replace(/[?!.\s]+$/, '').replace(/\s+/g, ' ').trim().slice(0, 255);
  if (!assigneeIds.length || title.split(' ').length < 2) return null;
  return { title: title[0]!.toUpperCase() + title.slice(1), assigneeIds };
}

export function parseChatCommands(body: string, mentions: { id: string; name: string }[], authorId: string): ChatCommands {
  // Links read as their label, and names become opaque tokens so a name can't look like a verb.
  let text = body.replace(/\[([^\]\n]+)\]\([^)\s]+\)/g, '$1');
  for (const m of [...mentions].sort((a, b) => b.name.length - a.name.length)) text = text.split(`@${m.name}`).join(` @{${m.id}} `);

  const taskLine = /^\s*(?:\/task|task:)\s+(.+)$/im.exec(text)?.[1];
  if (taskLine) {
    const assigneeIds = [...taskLine.matchAll(/@\{([A-Za-z0-9_-]+)\}/g)].map((m) => m[1]!).slice(0, 10);
    const title = taskLine.replace(/@\{[A-Za-z0-9_-]+\}/g, '').replace(/\s+/g, ' ').trim().slice(0, 255);
    return { updates: [], task: title ? { title, assigneeIds } : null };
  }

  const identifiers = [...new Set(text.match(IDENTIFIER) ?? [])].slice(0, MAX_CHAT_ISSUES);
  if (!identifiers.length) return { updates: [], task: requestedTask(text) };
  // One issue: the whole message is about it. Several: each one gets only its own sentence or clause.
  const segments = identifiers.length > 1 ? text.split(/\n|(?<=[.!?;])\s+|,\s+|\s+(?:and|but)\s+/) : [text];
  const updates = identifiers.map((identifier) => {
    const own = segments.filter((s) => s.match(IDENTIFIER)?.includes(identifier)).join(' ');
    return { identifier, ...changes(own, authorId) };
  });
  return { updates, task: null };
}
