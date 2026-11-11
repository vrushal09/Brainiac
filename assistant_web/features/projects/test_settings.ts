import { http_error } from "@/shared/route_helpers";
import type { test_settings } from "@/shared/types";

const RULES_MAX = 4_000;
const COMMAND_MAX = 500;
const COMMANDS_MAX = 20;

// Used by the dashboard and the phone, so both save the same shape with the same limits. A project with no saved settings
// keeps today's behaviour; once saved, the gate defaults to "block", as asked: tests must pass before anything is pushed.
export function as_test_settings(value: unknown): test_settings {
  const body = (value ?? {}) as Partial<Record<keyof test_settings, unknown>>;
  if (body.commands !== undefined && !Array.isArray(body.commands)) throw new http_error("commands must be a list", 400);
  const commands = ((body.commands ?? []) as unknown[]).map((line) => String(line).trim()).filter(Boolean);
  if (commands.length > COMMANDS_MAX || commands.some((line) => line.length > COMMAND_MAX)) throw new http_error("the list of checks is too long", 400);
  if (body.gate !== undefined && body.gate !== "block" && body.gate !== "warn") throw new http_error("gate must be block or warn", 400);
  return {
    rules: typeof body.rules === "string" ? body.rules.trim().slice(0, RULES_MAX) : "",
    commands,
    gate: body.gate === "warn" ? "warn" : "block",
    require_new_tests: body.require_new_tests !== false,
  };
}

const HOOK = /^https:\/\/hooks\.slack\.com\/(services|triggers|workflows)\/[A-Za-z0-9/_-]+$/;

// A Slack incoming webhook, or empty to remove it. Anything else is refused, so a report can only ever be posted to Slack.
export function as_slack_webhook(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "string" || value.length > 300 || !HOOK.test(value.trim())) throw new http_error("that is not a Slack incoming webhook address (it starts with https://hooks.slack.com/services/)", 400);
  return value.trim();
}

// What clients are told about the webhook: whether one is set and its last few characters, never the secret itself.
export const webhook_hint = (value: string | null | undefined): { set: boolean; hint: string } => ({ set: Boolean(value), hint: value ? `…${value.slice(-4)}` : "" });
