"use client";

import { useEffect, useRef, useState } from "react";
import { AssistantRuntimeProvider, ComposerPrimitive, MessagePrimitive, ThreadPrimitive, useAuiState, useExternalStoreRuntime, type ThreadMessageLike } from "@assistant-ui/react";
import { MarkdownTextPrimitive } from "@assistant-ui/react-markdown";
import remarkGfm from "remark-gfm";
import { Icon } from "@/shared/icons";
import { Markdown_text } from "@/shared/markdown_text";
import { can_dictate, can_speak, get_read_aloud, set_read_aloud, speak, start_dictation, stop_speaking, type dictation } from "@/shared/speech";
import type { chat_message, pr_job, task_item } from "@/shared/types";
import { use_chat } from "./use_chat";

type chat_panel_props = { project_id: string; task: task_item; job: pr_job | undefined; on_close: () => void };

const convert = (message: chat_message): ThreadMessageLike => ({
  id: message.id,
  role: message.role,
  content: [{ type: "text", text: message.text }],
  createdAt: new Date(message.at),
  metadata: { custom: { kind: message.kind, delivered: message.delivered !== false } },
});

function Markdown() {
  return <MarkdownTextPrimitive remarkPlugins={[remarkGfm]} className="chat_md" />;
}

function Speak_button({ text }: { text: string }) {
  const [on, set_on] = useState(false);
  if (!can_speak()) return null;
  return (
    <button type="button" className="icon_btn chat_speak" aria-label={on ? "Stop reading" : "Read aloud"} title={on ? "Stop reading" : "Read aloud"} onClick={() => { if (on) { stop_speaking(); set_on(false); } else { set_on(true); speak(text, () => set_on(false)); } }}>
      <Icon name={on ? "stop" : "volume"} />
    </button>
  );
}

function Assistant_message() {
  const kind = useAuiState((state) => String(state.message.metadata.custom?.kind ?? "text"));
  const text = useAuiState((state) => state.message.content.map((part) => (part.type === "text" ? part.text : "")).join(" "));
  if (kind === "tool" || kind === "status") {
    return (
      <MessagePrimitive.Root className={`chat_line chat_${kind}`}>
        <MessagePrimitive.Parts components={{ Text: Markdown }} />
      </MessagePrimitive.Root>
    );
  }
  return (
    <MessagePrimitive.Root className={`chat_msg chat_assistant ${kind === "tests" ? "chat_tests" : ""}`}>
      <span className="chat_avatar" aria-hidden="true"><Icon name="chat" /></span>
      <div className="chat_bubble"><MessagePrimitive.Parts components={{ Text: Markdown }} /><Speak_button text={text} /></div>
    </MessagePrimitive.Root>
  );
}

// Like a messaging app: one tick when it is sent, two once Claude has read it.
function User_message() {
  const delivered = useAuiState((state) => state.message.metadata.custom?.delivered !== false);
  return (
    <MessagePrimitive.Root className="chat_msg chat_user">
      <div className="chat_bubble">
        <MessagePrimitive.Parts />
        <span className={`chat_ticks ${delivered ? "read" : ""}`} title={delivered ? "Read by Claude" : "Sent"} aria-label={delivered ? "Read by Claude" : "Sent"}>{delivered ? "✓✓" : "✓"}</span>
      </div>
    </MessagePrimitive.Root>
  );
}

const REPLY_WAIT_MS = 15 * 60_000; // a message older than this with no answer is not shown as "typing" any more

// The dots show while Claude works, and also from the moment you send a message until something answers it, as in a
// messaging app. Not while it waits for you, and not while the whole Assistant waits for the Claude limit to reset.
export function is_typing(messages: chat_message[], job: pr_job | undefined, now = Date.now()): boolean {
  if (!job || job.status === "needs_input" || job.status === "failed") return false;
  if (job.message?.startsWith("Waiting for Claude")) return false;
  if (job.status === "running" || job.status === "queued") return true;
  const last = [...messages].reverse().find((message) => message.kind !== "tool");
  return last?.role === "user" && now - Date.parse(last.at) < REPLY_WAIT_MS && Boolean(job.pr_url) && !job.merged_at;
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
  const typing = is_typing(messages, job);
  const last_kind = [...messages].reverse().find((message) => message.role === "assistant")?.kind;
  const [read_aloud, set_read_aloud_state] = useState(false);
  const [listening, set_listening] = useState<string | null>(null); // the words heard so far while the mic is on
  const mic = useRef<dictation | null>(null);
  const seen = useRef<Set<string> | null>(null);

  useEffect(() => set_read_aloud_state(get_read_aloud()), []);
  useEffect(() => () => { mic.current?.stop(); stop_speaking(); }, []);

  // New replies from Claude are read out loud when Read aloud is on (never the history that was there when the panel opened).
  useEffect(() => {
    if (seen.current === null) { seen.current = new Set(messages.map((message) => message.id)); return; }
    const fresh = messages.filter((message) => !seen.current!.has(message.id));
    fresh.forEach((message) => seen.current!.add(message.id));
    const reply = fresh.filter((message) => message.role === "assistant" && (message.kind === "text" || message.kind === "tests")).pop();
    if (reply && read_aloud) speak(reply.text);
  }, [messages, read_aloud]);

  const toggle_read_aloud = () => {
    const next = !read_aloud;
    set_read_aloud_state(next);
    set_read_aloud(next);
    if (!next) stop_speaking();
  };

  // Press the mic, speak, pause: what you said is sent as your message.
  const toggle_mic = () => {
    if (mic.current) { mic.current.stop(); return; }
    mic.current = start_dictation(
      (heard) => set_listening(heard),
      (final_text) => void send(final_text),
      () => { mic.current = null; set_listening(null); },
    );
    if (mic.current) set_listening("");
  };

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
          <span className={`chat_state ${waiting ? "wait" : ""} ${typing ? "typing" : ""}`}>{typing ? (last_kind === "tool" ? "Claude is working…" : "Claude is typing…") : state_label(job)}</span>
        </div>
        <div className="row" style={{ gap: 4, flexWrap: "nowrap" }}>
          {can_speak() && <button type="button" className={`icon_btn ${read_aloud ? "chat_on" : ""}`} onClick={toggle_read_aloud} aria-pressed={read_aloud} aria-label="Read Claude's replies aloud" title={read_aloud ? "Reading replies aloud (click to stop)" : "Read Claude's replies aloud"}><Icon name="volume" /></button>}
          <button type="button" className="icon_btn" onClick={on_close} aria-label="Close chat"><Icon name="x" /></button>
        </div>
      </header>

      <AssistantRuntimeProvider runtime={runtime}>
        <ThreadPrimitive.Root className="chat_thread">
          <ThreadPrimitive.Viewport className="chat_viewport">
            <ThreadPrimitive.Empty><p className="chat_empty">Nothing here yet. Press Create PR on the task and Claude will report back in this chat.</p></ThreadPrimitive.Empty>
            <ThreadPrimitive.Messages components={{ UserMessage: User_message, AssistantMessage: Assistant_message }} />
            {typing && (
              <div className="chat_msg chat_assistant" role="status" aria-label="Claude is typing">
                <span className="chat_avatar" aria-hidden="true"><Icon name="chat" /></span>
                <div className="chat_bubble chat_typing"><span /><span /><span /></div>
              </div>
            )}
          </ThreadPrimitive.Viewport>

          <div className="chat_foot">
            {error && <p className="chat_error" role="alert">{error}</p>}
            {(live || job?.waiting_for === "tests") && (
              <div className="chat_actions">
                {job?.waiting_for === "tests" && job.gate !== "block" && <button type="button" className="btn btn_secondary btn_sm" onClick={() => void act("open_anyway")}>Open PR anyway</button>}
                {live && <button type="button" className="btn btn_secondary btn_sm" onClick={() => void act("stop")}><Icon name="stop" />Stop</button>}
              </div>
            )}
            {listening !== null && <p className="chat_listening" role="status"><span className="mini_spin" /> {listening || "Listening… speak now"}</p>}
            <ComposerPrimitive.Root className="chat_composer">
              <ComposerPrimitive.Input className="chat_input" rows={1} placeholder={waiting ? "Answer Claude, or tell it what you did…" : "Message Claude…"} aria-label="Message Claude" />
              {can_dictate() && <button type="button" className={`chat_mic ${listening !== null ? "on" : ""}`} onClick={toggle_mic} aria-pressed={listening !== null} aria-label={listening !== null ? "Stop listening" : "Talk to Claude"} title={listening !== null ? "Stop listening" : "Talk to Claude"}><Icon name="mic" /></button>}
              <ComposerPrimitive.Send className="chat_send" aria-label="Send"><Icon name="send" /></ComposerPrimitive.Send>
            </ComposerPrimitive.Root>
          </div>
        </ThreadPrimitive.Root>
      </AssistantRuntimeProvider>
    </aside>
    </>
  );
}
