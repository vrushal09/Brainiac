import { readFileSync } from "node:fs";
import path from "node:path";
import { get_data_dir, update_json } from "@/shared/data_store";

export type model_option = { id: string; label: string; note: string };

export const MODELS: model_option[] = [
  { id: "claude-sonnet-5-5", label: "Sonnet 5.5", note: "Default. Fast and capable" },
  { id: "claude-opus-5-5", label: "Opus 5.5", note: "Deeper work, uses more of your plan" },
  { id: "claude-fable-5-1", label: "Fable 5.1", note: "Most capable. Needs usage credits" },
  { id: "claude-haiku-5-5", label: "Haiku 5.5", note: "Quickest and lightest" },
];

export const DEFAULT_MODEL = "claude-sonnet-5-5";
const SETTINGS_FILE = "settings.json";

type settings = { model?: string };

const is_known = (id: unknown): id is string => typeof id === "string" && MODELS.some((model) => model.id === id);

// Read for every Claude run, so changing the model in the header applies to the next message or pull request.
// Synchronous on purpose: starting a Claude session is not async. The file is a few bytes.
export function read_model(): string {
  try {
    const saved = (JSON.parse(readFileSync(path.join(get_data_dir(), SETTINGS_FILE), "utf8")) as settings).model;
    return is_known(saved) ? saved : DEFAULT_MODEL;
  } catch {
    return DEFAULT_MODEL;
  }
}

export async function write_model(id: string): Promise<string> {
  if (!is_known(id)) throw new Error("unknown model");
  await update_json<settings>(SETTINGS_FILE, {}, (current) => ({ ...current, model: id }));
  return id;
}
