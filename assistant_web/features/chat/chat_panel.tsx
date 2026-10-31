"use client";

import { useEffect } from "react";
import { AssistantRuntimeProvider, ComposerPrimitive, MessagePrimitive, ThreadPrimitive, useAuiState, useExternalStoreRuntime, type ThreadMessageLike } from "@assistant-ui/react";
import { MarkdownTextPrimitive } from "@assistant-ui/react-markdown";
import remarkGfm from "remark-gfm";
import { Icon } from "@/shared/icons";
import type { chat_message, pr_job, task_item } from "@/shared/types";
import { use_chat } from "./use_chat";

type chat_panel_props = { project_id: string; task: task_item; job: pr_job | undefined; on_close: () => void };

const convert = (message: chat_message): ThreadMessageLike => ({
  id: message.id,
  role: message.role,
  content: [{ type: "text", text: message.text }],
  createdAt: new Date(message.at),
  metadata: { custom: { kind: message.kind } },
});

function Markdown() {
  return <MarkdownTextPrimitive remarkPlugins={[remarkGfm]} className="chat_md" />;
}

function Assistant_message() {
  const kind = useAuiState((state) => String(state.message.metadata.custom?.kind ?? "text"));
  if (kind === "tool" || kind === "status") {
    return (
      <MessagePrimitive.Root className={`chat_line chat_${kind}`}>
        <MessagePrimitive.Parts />
      </MessagePrimitive.Root>
    );
  }
  return (
    <MessagePrimitive.Root className={`chat_msg chat_assistant ${kind === "tests" ? "chat_tests" : ""}`}>
      <span className="chat_avatar" aria-hidden="true"><Icon name="chat" /></span>
      <div className="chat_bubble"><MessagePrimitive.Parts components={{ Text: Markdown }} /></div>
    </MessagePrimitive.Root>
  );
}

function User_message() {
  return (
    <MessagePrimitive.Root className="chat_msg chat_user">
      <div className="chat_bubble"><MessagePrimitive.Parts /></div>
    </MessagePrimitive.Root>
  );
}

const WAIT_LABEL = { input: "Claude needs your input", blocked: "Claude is blocked", tests: "Tests are failing" } as const;

function state_label(job: pr_job | undefined): string {
  if (job?.status === "needs_input" && job.waiting_for) return WAIT_LABEL[job.waiting_for];
  if (job?.status === "running") return "Working…";
  if (job?.status === "queued") return "Waiting for the server";
  if (job?.status === "done") return job.merged_at ? "Merged" : "Pull request ready";
  if (job?.status === "failed") return "Stopped";
  return "";
}

// A Claude-style conversation for one task, built with assistant-ui. Claude runs on this PC with your Chrome,
// so when it needs you, it asks here, and your answer goes straight back into the same session.
export function Chat_panel({ project_id, task, job, on_close }: chat_panel_props) {
  const { messages, send, act, error } = use_chat(project_id, task.id);
  const live = job?.status === "running" || job?.status === "queued" || job?.status === "needs_input";
  const waiting = job?.status === "needs_input";

  const runtime = useExternalStoreRuntime<chat_message>({
    messages,
    convertMessage: convert,
    isRunning: false, // you can always type; a message sent while Claude works is read as soon as the step ends
    onNew: async (message) => {
      const text = message.content.map((part) => (part.type === "text" ? part.text : "")).join("\n").trim();
      if (text) await send(text);
    },
  });

  useEffect(() => {
    const on_key = (event: KeyboardEvent) => event.key === "Escape" && on_close();
    window.addEventListener("keydown", on_key);
    return () => window.removeEventListener("keydown", on_key);
  }, [on_close]);

  return (
    <>
    <div className="chat_backdrop" onClick={on_close} aria-hidden="true" />
    <aside className="chat_panel" aria-label={`Chat for ${task.title}`}>
      <header className="chat_head">
        <div className="chat_title">
          <b>{task.title}</b>
          <span className={`chat_state ${waiting ? "wait" : ""}`}>{state_label(job)}</span>
        </div>
        <button type="button" className="icon_btn" onClick={on_close} aria-label="Close chat"><Icon name="x" /></button>
      </header>

      <AssistantRuntimeProvider runtime={runtime}>
        <ThreadPrimitive.Root className="chat_thread">
          <ThreadPrimitive.Viewport className="chat_viewport">
            <ThreadPrimitive.Empty><p className="chat_empty">Nothing here yet. Press Create PR on the task and Claude will report back in this chat.</p></ThreadPrimitive.Empty>
            <ThreadPrimitive.Messages components={{ UserMessage: User_message, AssistantMessage: Assistant_message }} />
            {job?.status === "running" && <p className="chat_line chat_status"><span className="mini_spin" /> Claude is working. Anything you write is read when this step ends.</p>}
          </ThreadPrimitive.Viewport>

          <div className="chat_foot">
            {error && <p className="chat_error" role="alert">{error}</p>}
            {(live || job?.waiting_for === "tests") && (
              <div className="chat_actions">
                {job?.waiting_for === "tests" && <button type="button" className="btn btn_secondary btn_sm" onClick={() => void act("open_anyway")}>Open PR anyway</button>}
                {live && <button type="button" className="btn btn_secondary btn_sm" onClick={() => void act("stop")}><Icon name="stop" />Stop</button>}
              </div>
            )}
            <ComposerPrimitive.Root className="chat_composer">
              <ComposerPrimitive.Input className="chat_input" rows={1} placeholder={waiting ? "Answer Claude, or tell it what you did…" : "Message Claude…"} aria-label="Message Claude" />
              <ComposerPrimitive.Send className="chat_send" aria-label="Send"><Icon name="send" /></ComposerPrimitive.Send>
            </ComposerPrimitive.Root>
          </div>
        </ThreadPrimitive.Root>
      </AssistantRuntimeProvider>
    </aside>
    </>
  );
}
