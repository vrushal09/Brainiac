import assert from "node:assert/strict";
import { test } from "node:test";
import { reply_tracker } from "../shared/claude_reply.ts";

const say = (id: string, text: string) => ({ type: "assistant", message: { id, content: [{ type: "text", text }] } });

test("the answer is Claude's last message, not a summary in the result field", () => {
  const reply = new reply_tracker();
  reply.add(say("m1", "Let me look at the code."));
  reply.add({ type: "assistant", message: { id: "m2", content: [{ type: "tool_use" }] } });
  reply.add(say("m3", 'Done.\n{"items":[{"id":"t1","verdict":"done"}]}'));
  assert.equal(reply.answer('[{"id":"items","answer":"no items"}]'), 'Done.\n{"items":[{"id":"t1","verdict":"done"}]}');
});

test("text blocks of one message sent in parts are joined", () => {
  const reply = new reply_tracker();
  reply.add(say("m1", "first part"));
  reply.add(say("m1", "second part"));
  assert.equal(reply.answer(""), "first part\nsecond part");
});

test("with no assistant text the result field is used, and reset starts a new turn", () => {
  const reply = new reply_tracker();
  assert.equal(reply.answer("from result"), "from result");
  reply.add(say("m1", "old turn"));
  reply.reset();
  assert.equal(reply.answer("new result"), "new result");
});
