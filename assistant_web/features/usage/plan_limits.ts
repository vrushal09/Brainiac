import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { MS_PER_SECOND } from "@/config/constants";

export type limit_window = { used_percent: number; resets_at: string };
export type plan_limits = { five_hour: limit_window | null; seven_day: limit_window | null };

type oauth_file = { claudeAiOauth?: { accessToken?: string; expiresAt?: number } };
type limit_json = { utilization?: number; resets_at?: string } | null;

const USAGE_URL = "https://api.anthropic.com/api/oauth/usage";
const CACHE_MS = 60 * MS_PER_SECOND;

let cached: { at: number; value: plan_limits } | null = null;

const window_of = (raw: limit_json | undefined): limit_window | null =>
  raw && typeof raw.utilization === "number" && raw.resets_at ? { used_percent: raw.utilization, resets_at: raw.resets_at } : null;

// The numbers behind Claude's own usage screen. This reads the sign-in Claude Code already saved on this computer
// and sends it only to Anthropic. The endpoint is not a documented public API, so it may change.
export async function read_plan_limits(): Promise<plan_limits> {
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.value;

  const file = path.join(process.env.CLAUDE_CONFIG_DIR ?? path.join(homedir(), ".claude"), ".credentials.json");
  const token = await readFile(file, "utf8")
    .then((raw) => (JSON.parse(raw) as oauth_file).claudeAiOauth)
    .catch(() => undefined);
  if (!token?.accessToken) throw new Error("Claude sign-in was not found. Sign in to Claude Code first.");
  if (token.expiresAt && token.expiresAt < Date.now()) throw new Error("Claude sign-in has expired. Open Claude Code once to renew it.");

  const response = await fetch(USAGE_URL, { headers: { authorization: `Bearer ${token.accessToken}`, "anthropic-beta": "oauth-2025-04-20", accept: "application/json" } });
  if (!response.ok) throw new Error(`Claude usage could not be read (HTTP ${response.status})`);
  const data = (await response.json()) as { five_hour?: limit_json; seven_day?: limit_json };

  const value = { five_hour: window_of(data.five_hour), seven_day: window_of(data.seven_day) };
  cached = { at: Date.now(), value };
  return value;
}
