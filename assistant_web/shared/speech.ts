// Talk instead of type, and hear Claude: the browser's own speech recognition and speech synthesis. Nothing leaves the
// browser except what the browser's speech service does itself (Chrome and Edge send the audio to their speech service).

type recognition_result = { 0: { transcript: string }; isFinal: boolean; length: number };
type recognition_event = { resultIndex: number; results: ArrayLike<recognition_result> };
type recognition = { lang: string; continuous: boolean; interimResults: boolean; onresult: ((event: recognition_event) => void) | null; onend: (() => void) | null; onerror: ((event: { error: string }) => void) | null; start: () => void; stop: () => void };
type recognition_ctor = new () => recognition;

const ctor = (): recognition_ctor | undefined => {
  const w = window as unknown as { SpeechRecognition?: recognition_ctor; webkitSpeechRecognition?: recognition_ctor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition;
};

export const can_dictate = (): boolean => typeof window !== "undefined" && Boolean(ctor());
export const can_speak = (): boolean => typeof window !== "undefined" && "speechSynthesis" in window;

export type dictation = { stop: () => void };

// Listens until you pause. on_text gets the words so far; on_final gets the finished sentence once; on_end says listening stopped.
export function start_dictation(on_text: (text: string) => void, on_final: (text: string) => void, on_end: (error?: string) => void): dictation | null {
  const Recognition = ctor();
  if (!Recognition) return null;
  const engine = new Recognition();
  engine.lang = navigator.language || "en-US";
  engine.continuous = false;
  engine.interimResults = true;
  let heard = "";
  let failed: string | undefined;
  engine.onresult = (event) => {
    heard = Array.from(event.results).map((result) => result[0].transcript).join(" ").trim();
    on_text(heard);
  };
  engine.onerror = (event) => {
    failed = event.error === "no-speech" || event.error === "aborted" ? undefined : event.error;
  };
  engine.onend = () => {
    if (heard && !failed) on_final(heard);
    on_end(failed);
  };
  engine.start();
  return { stop: () => engine.stop() };
}

// Markdown to what a person would say: no code blocks, no symbols, links by their words.
export function plain_text(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?```/g, " code block. ")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/^\s{0,3}#{1,6}\s*/gm, "")
    .replace(/^\s*>\s?/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "")
    .replace(/[*_~|]{1,3}/g, "")
    .replace(/https?:\/\/\S+/g, "a link")
    .replace(/\n{2,}/g, ". ")
    .replace(/\n/g, " ")
    .replace(/\.\s*\./g, ".")
    .replace(/\s{2,}/g, " ")
    .trim();
}

export function speak(markdown: string, on_end?: () => void): void {
  if (!can_speak()) return;
  window.speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(plain_text(markdown));
  utterance.onend = () => on_end?.();
  utterance.onerror = () => on_end?.();
  window.speechSynthesis.speak(utterance);
}

export const stop_speaking = (): void => {
  if (can_speak()) window.speechSynthesis.cancel();
};

const READ_ALOUD_KEY = "assistant_read_aloud";
export const get_read_aloud = (): boolean => {
  try {
    return window.localStorage.getItem(READ_ALOUD_KEY) === "1";
  } catch {
    return false;
  }
};
export const set_read_aloud = (on: boolean): void => {
  try {
    window.localStorage.setItem(READ_ALOUD_KEY, on ? "1" : "0");
  } catch {
    // private mode: the choice just lasts until the page closes
  }
};
