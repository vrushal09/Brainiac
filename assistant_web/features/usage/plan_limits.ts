import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { MS_PER_SECOND } from "@/config/constants";
import { get_data_dir } from "@/shared/data_store";

export type limit_window = { used_percent: number; resets_at: string };
export type plan_limits = { five_hour: limit_window | null; seven_day: limit_window | null };

type oauth_file = { claudeAiOauth?: { accessToken?: string; expiresAt?: number } };
type limit_json = { utilization?: number; resets_at?: string } | null;

const USAGE_URL = "https://api.anthropic.com/api/oauth/usage";
const CACHE_MS = 60 * MS_PER_SECOND;

const BACKOFF_MS = 5 * 60 * MS_PER_SECOND;

let cached: { at: number; value: plan_limits } | null = null;
let blocked_until = 0; // Anthropic answered 429: do not ask again until then

// The last good numbers are kept on disk, so a restart does not start by asking again (which is how the limit gets hit).
const saved_file = () => path.join(get_data_dir(), "claude_usage.json");
const read_saved = () => readFile(saved_file(), "utf8").then((raw) => JSON.parse(raw) as { at: number; value: plan_limits }).catch(() => null);
const save = async (entry: { at: number; value: plan_limits }) => {
  await mkdir(get_data_dir(), { recursive: true }).catch(() => undefined);
  await writeFile(saved_file(), JSON.stringify(entry)).catch(() => undefined);
};

const window_of = (raw: limit_json | undefined): limit_window | null =>
  raw && typeof raw.utilization === "number" && raw.resets_at ? { used_percent: raw.utilization, resets_at: raw.resets_at } : null;

// The numbers behind Claude's own usage screen. This reads the sign-in Claude Code already saved on this computer
// and sends it only to Anthropic. The endpoint is not a documented public API, so it may change.
export async function read_plan_limits(): Promise<plan_limits> {
  cached ??= await read_saved();
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.value;
  // While Anthropic is asking us to slow down, show the last numbers we have instead of an error.
  if (Date.now() < blocked_until) {
    if (cached) return cached.value;
    throw new Error("Claude usage is busy right now. It will show again in a few minutes.");
  }

  const file = path.join(process.env.CLAUDE_CONFIG_DIR ?? path.join(homedir(), ".claude"), ".credentials.json");
  const token = await readFile(file, "utf8")
    .then((raw) => (JSON.parse(raw) as oauth_file).claudeAiOauth)
    .catch(() => undefined);
  if (!token?.accessToken) throw new Error("Claude sign-in was not found. Sign in to Claude Code first.");
  if (token.expiresAt && token.expiresAt < Date.now()) throw new Error("Claude sign-in has expired. Open Claude Code once to renew it.");

  const response = await fetch(USAGE_URL, { headers: { authorization: `Bearer ${token.accessToken}`, "anthropic-beta": "oauth-2025-04-20", accept: "application/json" } });
  if (!response.ok) {
    if (response.status === 429) blocked_until = Date.now() + Math.max(Number(response.headers.get("retry-after")) * MS_PER_SECOND || 0, BACKOFF_MS);
    if (cached) return cached.value;
    throw new Error(response.status === 429 ? "Claude usage is busy right now. It will show again in a few minutes." : `Claude usage could not be read (HTTP ${response.status})`);
  }
  const data = (await response.json()) as { five_hour?: limit_json; seven_day?: limit_json };

  const value = { five_hour: window_of(data.five_hour), seven_day: window_of(data.seven_day) };
  cached = { at: Date.now(), value };
  void save(cached);
  return value;
}
