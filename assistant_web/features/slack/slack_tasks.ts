import { MAX_SLACK_CANDIDATES, SLACK_PAGE_SIZE } from "@/config/constants";
import { ask_claude_json } from "@/shared/claude_runner";
import { as_day, as_list, as_priority, as_safe_url, as_status, as_summary, as_text, as_title, sort_tasks, today_iso } from "@/features/tasks/task_parse";
import type { slack_connection, task_item } from "@/shared/types";
import { slack_call } from "./slack_api";

type slack_message = {
  id: string;
  text: string;
  channel: string;
  author: string;
  sent_at: string;
  url: string | null;
};

const INSTRUCTIONS = `You triage Slack messages for one person, written as "@me" below.
For each message decide if it is a task, request or follow-up that @me personally must act on.
NOT a task: FYI, thanks, chit-chat, a question already answered in the message, something clearly addressed to someone else, or a mention with no action.
"status" is todo, in_progress, blocked or done, judged from the message itself (done if the message says it was handled).
"due" is the deadline in YYYY-MM-DD if the message gives one ("by Friday", "tomorrow", "end of month"), resolved from today's date; otherwise null.
Reply with ONLY JSON, no prose, one entry per message id:
{"messages":[{"id":"m1","is_mine":true,"title":"imperative, under 12 words","summary":"what is being asked and by whom","priority":"high|medium|low","status":"todo","due":"YYYY-MM-DD or null","reason":"why this is or is not a task for me"}]}`;

export async function verify_slack(token: string, channels: string[]): Promise<slack_connection> {
  const who = await slack_call(token, "auth.test");
  return { user_id: who.user_id, user_name: who.user, team: who.team, channels };
}

// Two searches: messages that mention me, and DMs sent to me. One search per channel when a filter is set.
function search_queries(connection: slack_connection): string[] {
  const base = [`<@${connection.user_id}>`, "to:me"];
  if (!connection.channels.length) return base;
  return connection.channels.flatMap((channel) => base.map((query) => `${query} in:#${channel.replace(/^#/, "")}`));
}

async function search_messages(token: string, query: string): Promise<slack_message[]> {
  const data = await slack_call(token, "search.messages", {
    query,
    count: String(SLACK_PAGE_SIZE),
    sort: "timestamp",
    sort_dir: "desc",
  });
  return (data.messages?.matches ?? []).map((match: Record<string, any>) => ({
    id: `${match.channel?.id}:${match.ts}`,
    text: String(match.text ?? ""),
    channel: String(match.channel?.name ?? "dm"),
    author: String(match.username ?? match.user ?? "someone"),
    sent_at: new Date(Number(match.ts) * 1000).toISOString(),
    url: as_safe_url(match.permalink),
  }));
}

async function collect_candidates(token: string, connection: slack_connection): Promise<slack_message[]> {
  const found = (await Promise.all(search_queries(connection).map((query) => search_messages(token, query)))).flat();
  const unique = new Map(found.map((message) => [message.id, message]));
  return [...unique.values()]
    .filter((message) => message.author !== connection.user_name) // my own messages are never my tasks
    .sort((a, b) => b.sent_at.localeCompare(a.sent_at))
    .slice(0, MAX_SLACK_CANDIDATES);
}

function format_messages(messages: slack_message[], connection: slack_connection): string {
  return messages
    .map((message, index) => {
      const text = message.text.replaceAll(`<@${connection.user_id}>`, "@me");
      return `[m${index + 1}] #${message.channel} | from ${message.author} | ${message.sent_at.slice(0, 10)}\n${text}`;
    })
    .join("\n\n");
}

export async function load_slack_tasks(token: string, connection: slack_connection): Promise<task_item[]> {
  const messages = await collect_candidates(token, connection);
  if (!messages.length) return [];

  const answer = await ask_claude_json(`${INSTRUCTIONS}\n\nTODAY: ${today_iso()}\n\nMESSAGES:\n\n${format_messages(messages, connection)}`);
  const tasks: task_item[] = [];
  for (const verdict of as_list(answer, "messages")) {
    const message = messages[Number(String(verdict.id).replace(/\D/g, "")) - 1];
    if (!message || verdict.is_mine !== true) continue;
    tasks.push({
      id: `slack:${message.id}`,
      source: "slack",
      title: as_title(verdict.title) || "Slack request",
      summary: as_summary(verdict.summary),
      priority: as_priority(verdict.priority),
      owner: "me",
      status: as_status(verdict.status),
      stage: null,
      due_at: as_day(verdict.due),
      completed_at: as_status(verdict.status) === "done" ? message.sent_at.slice(0, 10) : null,
      origin: `#${message.channel} · ${message.author}`,
      reason: as_text(verdict.reason, 300),
      url: message.url,
      updated_at: message.sent_at,
    });
  }
  return sort_tasks(tasks);
}
