import { http_error } from "@/shared/route_helpers";
import type { build_settings } from "@/shared/types";

const GUIDE_MAX = 4_000;
const COMMAND_MAX = 500;
const COMMANDS_MAX = 20;
const PORT_MAX = 65_535;

function as_commands(value: unknown, field: string): string[] {
  if (value !== undefined && !Array.isArray(value)) throw new http_error(`${field} must be a list of commands`, 400);
  const commands = ((value ?? []) as unknown[]).map((line) => String(line).trim()).filter(Boolean);
  if (commands.length > COMMANDS_MAX || commands.some((line) => line.length > COMMAND_MAX)) throw new http_error(`${field} is too long`, 400);
  return commands;
}

function as_port(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > PORT_MAX) throw new http_error("the app port must be a number from 1 to 65535", 400);
  return port;
}

// Used for what you save and for what Claude suggests, so both have the same shape and limits.
export function as_build_settings(value: unknown): build_settings {
  const body = (value ?? {}) as Partial<Record<keyof build_settings, unknown>>;
  return {
    guide: typeof body.guide === "string" ? body.guide.trim().slice(0, GUIDE_MAX) : "",
    setup: as_commands(body.setup, "setup"),
    services: as_commands(body.services, "services"),
    port: as_port(body.port),
  };
}

export const build_prompt = (guide: string) => `You are setting up how to build and run this repository for a local preview on Windows. Read its files to work it out.

What the owner says about building and running it (may be empty):
${guide || "(nothing)"}

Answer with JSON only, in this shape:
{"setup": ["commands that install and build, in order"], "services": ["long-running commands that must all be up, the web app the owner opens first"], "port": null}

Rules:
- Every command starts in the repository root and runs in cmd.exe, so use "cd web && npm run build" to work in a folder.
- Include every process the app needs, such as adapters, workers and backends, each as its own line in services.
- Write {port} in the web app's command where the port goes. The same port is also in the PORT variable of that first service.
- Set "port" to a number only if the web app cannot be told its port, and then do not use {port} for it.
- Do not change any file. Do not explain.`;
