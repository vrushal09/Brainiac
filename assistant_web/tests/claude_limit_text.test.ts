import assert from "node:assert/strict";
import { test } from "node:test";
import { parse_reset, unavailable_kind_of } from "../shared/claude_limit_text.ts";

test("limit and sign-out messages are told apart from other failures", () => {
  assert.equal(unavailable_kind_of("You've hit your 5-hour limit · resets 9:20pm (Asia/Kolkata)"), "limit");
  assert.equal(unavailable_kind_of("Claude failed: Claude AI usage limit reached|1794410400"), "limit");
  assert.equal(unavailable_kind_of("You've hit your weekly limit · resets Nov 14, 9am"), "limit");
  assert.equal(unavailable_kind_of("Invalid API key · Please run /login"), "signed_out");
  assert.equal(unavailable_kind_of("OAuth token has expired. Please obtain a new token"), "signed_out");
  assert.equal(unavailable_kind_of("git push failed: rejected"), null);
  assert.equal(unavailable_kind_of("Claude took too long to answer"), null);
});

test("a reset time later today stays today, in the zone it names", () => {
  const now = new Date("2026-11-11T11:03:00Z"); // 16:33 in Kolkata
  assert.equal(parse_reset("resets 9:20pm (Asia/Kolkata)", now), "2026-11-11T15:50:00.000Z");
});

test("a reset time already past today means tomorrow", () => {
  const now = new Date("2026-11-11T17:00:00Z"); // 22:30 in Kolkata
  assert.equal(parse_reset("resets 9:20pm (Asia/Kolkata)", now), "2026-11-12T15:50:00.000Z");
});

test("a reset with a day, and the old timestamp form, are read", () => {
  const now = new Date("2026-11-11T11:03:00Z");
  assert.equal(parse_reset("resets Nov 14, 9am (Asia/Kolkata)", now), "2026-11-14T03:30:00.000Z");
  assert.equal(parse_reset("Claude AI usage limit reached|1794410400", now), new Date(1794410400 * 1000).toISOString());
});

test("text without a time gives no reset", () => {
  assert.equal(parse_reset("You've hit your limit", new Date()), null);
  assert.equal(parse_reset("resets soon", new Date()), null);
});
