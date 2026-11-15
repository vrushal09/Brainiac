import assert from "node:assert/strict";
import { test } from "node:test";
import { sanitize_view, wants_screenshot, type view_task } from "../shared/assistant_view.ts";

const known: Record<string, view_task> = {
  a: { id: "a", project_id: "p", project_name: "Lumen", title: "Fix login", state: "working", progress: 0.45, due_at: null },
  b: { id: "b", project_id: "p", project_name: "Lumen", title: "Dark mode", state: "ready", progress: 0, due_at: null },
};

test("only blocks the phone can draw survive, with their text cut to size", () => {
  const view = sanitize_view({ title: "Today", blocks: [{ type: "text", text: "Hello" }, { type: "video", url: "x" }, { type: "callout", tone: "loud", text: "Careful" }, "nonsense", { type: "text", text: "   " }] }, known);
  assert.equal(view.title, "Today");
  assert.deepEqual(view.blocks.map((block) => block.type), ["text", "callout"]);
  assert.equal(view.blocks[1].type === "callout" && view.blocks[1].tone, "neutral");
});

test("a task id Claude made up is dropped, and only the tasks used are sent along", () => {
  const view = sanitize_view({ blocks: [{ type: "tasks", title: "Mine", ids: ["a", "zzz", "a"] }, { type: "actions", items: [{ label: "Approve", action: "approve", task_id: "b" }, { label: "Delete", action: "delete", task_id: "a" }, { label: "Open", action: "open_task", task_id: "nope" }] }] }, known);
  assert.deepEqual(view.blocks[0], { type: "tasks", title: "Mine", ids: ["a"] });
  assert.equal(view.blocks[1].type === "actions" && view.blocks[1].items.length, 1);
  assert.deepEqual(Object.keys(view.tasks).sort(), ["a", "b"]);
});

test("progress is kept between 0 and 1, and a screenshot block is recognised", () => {
  const view = sanitize_view({ blocks: [{ type: "progress", items: [{ label: "Fix login", value: 4, note: "Writing the code" }, { label: "Other", value: -1 }] }, { type: "screenshot", caption: "Your screen" }] }, known);
  assert.deepEqual(view.blocks[0].type === "progress" && view.blocks[0].items.map((item) => item.value), [1, 0]);
  assert.equal(wants_screenshot(view), true);
});

test("garbage in gives an empty, titled screen instead of an error", () => {
  const view = sanitize_view(null, known);
  assert.equal(view.title, "Answer");
  assert.deepEqual(view.blocks, []);
});
