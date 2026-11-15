// The "custom screen" Claude builds when you ask the phone something. Claude returns a short list of blocks; this turns
// whatever it returned into blocks the phone is able to draw, and drops everything else. Pure functions, no Node or
// browser APIs, so the route and the tests share them.

export type tone = "neutral" | "good" | "warn" | "bad";

export type view_block =
  | { type: "text"; text: string }
  | { type: "callout"; tone: tone; text: string }
  | { type: "stats"; items: { label: string; value: string; tone: tone }[] }
  | { type: "progress"; items: { label: string; value: number; note: string }[] }
  | { type: "list"; title: string; items: { title: string; subtitle: string; tone: tone }[] }
  | { type: "tasks"; title: string; ids: string[] }
  | { type: "screenshot"; caption: string; image: string | null }
  | { type: "actions"; items: { label: string; action: "open_task" | "open_chat" | "approve" | "start"; task_id: string }[] };

export type view_task = { id: string; project_id: string; project_name: string; title: string; state: string; progress: number; due_at: string | null };

export type assistant_view = { title: string; blocks: view_block[]; tasks: Record<string, view_task> };

const MAX_BLOCKS = 14;
const MAX_ITEMS = 40;
const TONES = new Set(["neutral", "good", "warn", "bad"]);
const ACTIONS = new Set(["open_task", "open_chat", "approve", "start"]);

const text_of = (value: unknown, max: number): string => (typeof value === "string" ? value.trim().slice(0, max) : "");
const tone_of = (value: unknown): tone => (typeof value === "string" && TONES.has(value) ? (value as tone) : "neutral");
const list_of = (value: unknown): Record<string, unknown>[] => (Array.isArray(value) ? value.filter((entry): entry is Record<string, unknown> => Boolean(entry) && typeof entry === "object").slice(0, MAX_ITEMS) : []);

// Keeps only what the phone can draw. [known] is every task the question could be about: an id Claude made up is dropped.
export function sanitize_view(raw: unknown, known: Record<string, view_task>): assistant_view {
  const source = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const blocks: view_block[] = [];
  const used = new Set<string>();
  const known_id = (value: unknown): string | null => (typeof value === "string" && known[value] ? value : null);

  for (const entry of list_of(source.blocks).slice(0, MAX_BLOCKS)) {
    const type = entry.type;
    if (type === "text") {
      const text = text_of(entry.text, 4000);
      if (text) blocks.push({ type, text });
    } else if (type === "callout") {
      const text = text_of(entry.text, 600);
      if (text) blocks.push({ type, tone: tone_of(entry.tone), text });
    } else if (type === "stats") {
      const items = list_of(entry.items).map((item) => ({ label: text_of(item.label, 40), value: text_of(typeof item.value === "number" ? String(item.value) : item.value, 24), tone: tone_of(item.tone) })).filter((item) => item.label && item.value).slice(0, 6);
      if (items.length) blocks.push({ type, items });
    } else if (type === "progress") {
      const items = list_of(entry.items)
        .map((item) => ({ label: text_of(item.label, 120), value: Math.min(Math.max(Number(item.value) || 0, 0), 1), note: text_of(item.note, 160) }))
        .filter((item) => item.label);
      if (items.length) blocks.push({ type, items });
    } else if (type === "list") {
      const items = list_of(entry.items).map((item) => ({ title: text_of(item.title, 200), subtitle: text_of(item.subtitle, 240), tone: tone_of(item.tone) })).filter((item) => item.title);
      if (items.length) blocks.push({ type, title: text_of(entry.title, 80), items });
    } else if (type === "tasks") {
      const ids = (Array.isArray(entry.ids) ? entry.ids : []).map(known_id).filter((id): id is string => id !== null);
      const unique = [...new Set(ids)].slice(0, MAX_ITEMS);
      if (unique.length) {
        unique.forEach((id) => used.add(id));
        blocks.push({ type, title: text_of(entry.title, 80), ids: unique });
      }
    } else if (type === "screenshot") {
      blocks.push({ type, caption: text_of(entry.caption, 160), image: null });
    } else if (type === "actions") {
      const items = list_of(entry.items)
        .map((item) => ({ label: text_of(item.label, 40), action: item.action as "open_task" | "open_chat" | "approve" | "start", task_id: known_id(item.task_id) }))
        .filter((item): item is { label: string; action: "open_task" | "open_chat" | "approve" | "start"; task_id: string } => Boolean(item.label) && ACTIONS.has(item.action) && item.task_id !== null)
        .slice(0, 6);
      items.forEach((item) => used.add(item.task_id));
      if (items.length) blocks.push({ type, items });
    }
  }

  const tasks: Record<string, view_task> = {};
  for (const id of used) tasks[id] = known[id];
  return { title: text_of(source.title, 80) || "Answer", blocks, tasks };
}

export const wants_screenshot = (view: assistant_view): boolean => view.blocks.some((block) => block.type === "screenshot");
