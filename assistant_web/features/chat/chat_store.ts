import { createHash, randomBytes } from "node:crypto";
import { CHAT_TEXT_MAX } from "@/config/constants";
import { read_json, update_json } from "@/shared/data_store";
import type { chat_action, chat_kind, chat_message, chat_role, chat_thread } from "@/shared/types";

const MAX_MESSAGES = 600;

// Task ids can hold characters that are not safe in a file name, so the file is named by a hash of the id.
const chat_file = (project_id: string, task_id: string) => `chats/${project_id}/${createHash("sha1").update(task_id).digest("hex").slice(0, 16)}.json`;
const empty = (): chat_thread => ({ messages: [], actions: [] });

export const read_chat = (project_id: string, task_id: string) => read_json<chat_thread>(chat_file(project_id, task_id), empty());

export function new_message(role: chat_role, kind: chat_kind, text: string, delivered?: boolean): chat_message {
  return { id: randomBytes(6).toString("hex"), role, kind, text: text.slice(0, CHAT_TEXT_MAX), at: new Date().toISOString(), ...(delivered === undefined ? {} : { delivered }) };
}

export async function add_message(project_id: string, task_id: string, role: chat_role, kind: chat_kind, text: string, delivered?: boolean): Promise<chat_message> {
  const message = new_message(role, kind, text, delivered);
  await update_json<chat_thread>(chat_file(project_id, task_id), empty(), (thread) => ({ ...thread, messages: [...thread.messages, message].slice(-MAX_MESSAGES) }));
  return message;
}

export async function add_action(project_id: string, task_id: string, action: chat_action): Promise<void> {
  await update_json<chat_thread>(chat_file(project_id, task_id), empty(), (thread) => ({ ...thread, actions: [...thread.actions, action] }));
}

// Hands the server everything you wrote or clicked since it last looked, and marks it as taken.
export async function take_inbox(project_id: string, task_id: string): Promise<{ texts: string[]; actions: chat_action[] }> {
  let texts: string[] = [];
  let actions: chat_action[] = [];
  await update_json<chat_thread>(chat_file(project_id, task_id), empty(), (thread) => {
    texts = thread.messages.filter((message) => message.role === "user" && message.delivered === false).map((message) => message.text);
    actions = thread.actions;
    if (!texts.length && !actions.length) return thread;
    return { messages: thread.messages.map((message) => (message.delivered === false ? { ...message, delivered: true } : message)), actions: [] };
  });
  return { texts, actions };
}

// Puts messages back as unread, so the next run picks them up again (used when Claude stopped on its limit).
export async function return_to_inbox(project_id: string, task_id: string, texts: string[]): Promise<void> {
  if (!texts.length) return;
  const left = [...texts];
  await update_json<chat_thread>(chat_file(project_id, task_id), empty(), (thread) => {
    const messages = [...thread.messages];
    for (let index = messages.length - 1; index >= 0 && left.length; index--) {
      const message = messages[index];
      const at = message.role === "user" ? left.indexOf(message.text) : -1;
      if (at < 0) continue;
      left.splice(at, 1);
      messages[index] = { ...message, delivered: false };
    }
    return { ...thread, messages };
  });
}

export const start_chat = (project_id: string, task_id: string, first_line: string) =>
  update_json<chat_thread>(chat_file(project_id, task_id), empty(), () => ({ messages: [new_message("assistant", "status", first_line)], actions: [] }));
