import { createHash, timingSafeEqual } from "node:crypto";
import { http_error } from "@/shared/route_helpers";

const MIN_TOKEN_CHARS = 24;
const MAX_FAILURES = 8;
const BLOCK_MS = 60_000;

const failures = new Map<string, { count: number; until: number }>();

const digest = (text: string) => createHash("sha256").update(text).digest();

// Who is asking, as far as a proxy or tunnel tells us. Only used to slow down guessing.
const caller_of = (request: Request) => request.headers.get("cf-connecting-ip") ?? request.headers.get("x-forwarded-for") ?? "direct";

// The phone app is the only caller allowed past the local-only rule, and only with the shared secret from .env.local.
// With no secret set (or a short one) phone access is simply off.
export function check_phone_token(request: Request, now = Date.now()): void {
  const secret = process.env.ASSISTANT_PHONE_TOKEN ?? "";
  if (secret.length < MIN_TOKEN_CHARS) throw new http_error("phone access is not set up on the computer", 503);
  const caller = caller_of(request);
  const state = failures.get(caller);
  if (state && state.until > now) throw new http_error("too many wrong attempts, wait a minute", 429);

  const given = (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (timingSafeEqual(digest(given), digest(secret))) {
    failures.delete(caller);
    return;
  }
  const count = (state?.count ?? 0) + 1;
  failures.set(caller, count >= MAX_FAILURES ? { count: 0, until: now + BLOCK_MS } : { count, until: 0 });
  throw new http_error("wrong token", 401);
}
