import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import os from "node:os";
import { read_json, write_json } from "./data_store";

export const DEFAULT_BUILD_PORT = 3211;
const CONFIG_FILE = "build_config.json";
const PAIR_PREFIX = "asst_";

export type build_config = {
  device_id: string;
  device_name: string;
  token: string;
  port: number;
  created_at: string;
};

export type pairing_payload = {
  url: string;
  fallback_url?: string;
  token: string;
  name: string;
  device_id: string;
  os?: string;
};

const digest = (text: string) => createHash("sha256").update(text).digest();

export function build_port_from_env(): number {
  const parsed = Number(process.env.ASSISTANT_BUILD_PORT);
  return Number.isInteger(parsed) && parsed > 0 && parsed < 65536 ? parsed : DEFAULT_BUILD_PORT;
}

export async function ensure_build_config(): Promise<build_config> {
  const existing = await read_json<build_config | null>(CONFIG_FILE, null);
  const port = build_port_from_env();
  if (existing && existing.token && existing.token.length >= 24) {
    const updated = existing.port === port ? existing : { ...existing, port };
    if (updated !== existing) await write_json(CONFIG_FILE, updated);
    process.env.ASSISTANT_BUILD_TOKEN = updated.token;
    return updated;
  }
  const fresh: build_config = {
    device_id: `build_${randomBytes(8).toString("hex")}`,
    device_name: os.hostname() || "Assistant Build",
    token: randomBytes(32).toString("hex"),
    port,
    created_at: new Date().toISOString(),
  };
  await write_json(CONFIG_FILE, fresh);
  process.env.ASSISTANT_BUILD_TOKEN = fresh.token;
  return fresh;
}

export async function rotate_build_token(): Promise<build_config> {
  const current = await ensure_build_config();
  const next: build_config = { ...current, token: randomBytes(32).toString("hex") };
  await write_json(CONFIG_FILE, next);
  process.env.ASSISTANT_BUILD_TOKEN = next.token;
  return next;
}

export async function rename_build_device(name: string): Promise<build_config> {
  const current = await ensure_build_config();
  const clean = name.trim().slice(0, 60) || current.device_name;
  const next: build_config = { ...current, device_name: clean };
  await write_json(CONFIG_FILE, next);
  return next;
}

export function extract_request_token(request: Request): string {
  const auth = request.headers.get("authorization") ?? "";
  if (/^Bearer\s+/i.test(auth)) return auth.replace(/^Bearer\s+/i, "").trim();
  const header_token = request.headers.get("x-assistant-token");
  if (header_token) return header_token.trim();
  try {
    const query_token = new URL(request.url).searchParams.get("build_token");
    if (query_token) return query_token.trim();
  } catch {
    // ignore malformed url
  }
  return "";
}

export function verify_build_token(request: Request, expected = process.env.ASSISTANT_BUILD_TOKEN ?? ""): boolean {
  if (!expected || expected.length < 24) return false;
  const given = extract_request_token(request);
  if (!given) return false;
  return timingSafeEqual(digest(given), digest(expected));
}

export function encode_pairing_key(payload: pairing_payload): string {
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  return `${PAIR_PREFIX}${encoded}`;
}

export function decode_pairing_key(raw: string): pairing_payload {
  const trimmed = raw.trim();
  if (!trimmed.startsWith(PAIR_PREFIX)) throw new Error("Pairing key must start with asst_");
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(trimmed.slice(PAIR_PREFIX.length), "base64url").toString("utf8"));
  } catch {
    throw new Error("Invalid pairing key format");
  }
  if (!parsed || typeof parsed !== "object") throw new Error("Invalid pairing key payload");
  const p = parsed as Record<string, unknown>;
  if (typeof p.url !== "string" || !/^https?:\/\//.test(p.url)) throw new Error("Pairing key is missing a valid URL");
  if (typeof p.token !== "string" || p.token.length < 24) throw new Error("Pairing key is missing a valid token");
  return {
    url: p.url.replace(/\/+$/, ""),
    fallback_url: typeof p.fallback_url === "string" && /^https?:\/\//.test(p.fallback_url) ? p.fallback_url.replace(/\/+$/, "") : undefined,
    token: p.token,
    name: typeof p.name === "string" && p.name.trim() ? p.name.trim() : "Assistant Build",
    device_id: typeof p.device_id === "string" && p.device_id.trim() ? p.device_id.trim() : p.url,
    os: typeof p.os === "string" ? p.os : undefined,
  };
}
