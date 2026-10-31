"use client";

import { useCallback, useEffect, useState } from "react";
import { CHAT_POLL_MS } from "@/config/constants";
import { call_api } from "@/shared/api_client";
import type { chat_action, chat_message, chat_thread } from "@/shared/types";

// Polls the conversation while the panel is open. Your own messages show at once and are replaced by the saved ones.
export function use_chat(project_id: string, task_id: string) {
  const [messages, set_messages] = useState<chat_message[]>([]);
  const [pending, set_pending] = useState<chat_message[]>([]);
  const [error, set_error] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const thread = await call_api<chat_thread>(`/api/chat?project_id=${encodeURIComponent(project_id)}&task_id=${encodeURIComponent(task_id)}`);
      set_messages(thread.messages);
      set_pending([]);
    } catch (failure) {
      set_error((failure as Error).message);
    }
  }, [project_id, task_id]);

  useEffect(() => {
    void load();
    const timer = setInterval(load, CHAT_POLL_MS);
    return () => clearInterval(timer);
  }, [load]);

  const send = async (text: string) => {
    const local: chat_message = { id: `local-${Date.now()}`, role: "user", kind: "text", text, at: new Date().toISOString(), delivered: false };
    set_pending((current) => [...current, local]);
    try {
      await call_api("/api/chat", "POST", { project_id, task_id, text });
      set_error(null);
    } catch (failure) {
      set_pending((current) => current.filter((message) => message.id !== local.id));
      set_error((failure as Error).message);
    }
  };

  const act = async (action: chat_action) => {
    try {
      await call_api("/api/chat", "POST", { project_id, task_id, action });
    } catch (failure) {
      set_error((failure as Error).message);
    }
  };

  return { messages: [...messages, ...pending], send, act, error };
}
