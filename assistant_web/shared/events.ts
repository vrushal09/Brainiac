import { read_json, update_json } from "@/shared/data_store";
import { notify } from "@/shared/notify";
import type { app_event, event_kind } from "@/shared/types";

const EVENTS_FILE = "events.json";
const KEEP = 500;

type event_store = { last_id: number; events: app_event[] };
export type event_input = { kind: event_kind; title: string; body?: string; project_id?: string; task_id?: string; url?: string | null; toast?: boolean };

// Records an event for the phone and shows the desktop toast. Best effort: a lost event must never fail the work that caused it.
export function emit_event(input: event_input): void {
  const link = input.project_id ? `/projects/${input.project_id}` : "";
  if (input.toast !== false) notify(input.title, input.body ?? "", link);
  void update_json<event_store>(EVENTS_FILE, { last_id: 0, events: [] }, (store) => {
    const event: app_event = {
      id: store.last_id + 1,
      at: new Date().toISOString(),
      kind: input.kind,
      title: input.title.slice(0, 120),
      body: (input.body ?? "").slice(0, 400),
      project_id: input.project_id ?? null,
      task_id: input.task_id ?? null,
      url: input.url ?? null,
    };
    return { last_id: event.id, events: [...store.events, event].slice(-KEEP) };
  }).catch(() => undefined);
}

export async function list_events(since: number, limit = 100): Promise<{ last_id: number; events: app_event[] }> {
  const store = await read_json<event_store>(EVENTS_FILE, { last_id: 0, events: [] });
  return { last_id: store.last_id, events: store.events.filter((event) => event.id > since).slice(-limit) };
}
