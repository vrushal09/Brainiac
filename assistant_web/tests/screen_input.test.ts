import assert from "node:assert/strict";
import { test } from "node:test";
import { input_line, packet_of, parse_frame } from "../features/screen/screen_input.ts";

test("every input is turned into one fixed line, with positions held inside the screen", () => {
  assert.deepEqual(input_line({ type: "move", x: 0.5, y: 0.25 }), { line: "m 0.5000 0.2500", needs_control: true });
  assert.deepEqual(input_line({ type: "click", x: 2, y: -1, button: "r" }), { line: "c 1.0000 0.0000 r", needs_control: true });
  assert.deepEqual(input_line({ type: "click", x: 0.1, y: 0.2 }), { line: "c 0.1000 0.2000 l", needs_control: true });
  assert.deepEqual(input_line({ type: "dblclick", x: 0.1, y: 0.2 }), { line: "d 0.1000 0.2000", needs_control: true });
  assert.deepEqual(input_line({ type: "scroll", steps: -3 }), { line: "s -3", needs_control: true });
  assert.deepEqual(input_line({ type: "key", key: "enter" }), { line: "k enter", needs_control: true });
  assert.deepEqual(input_line({ type: "text", text: "hello world" }), { line: "t hello world", needs_control: true });
});

test("picture settings need no control, and are held to safe limits", () => {
  assert.deepEqual(input_line({ type: "quality", width: 99999, quality: 1, fps: 100 }), { line: "q 1920 10 12", needs_control: false });
  assert.deepEqual(input_line({ type: "quality" }), { line: "q 1000 55 6", needs_control: false });
});

test("anything unusual is refused, never passed on", () => {
  assert.throws(() => input_line({ type: "key", key: "win" }), /not allowed/);
  assert.throws(() => input_line({ type: "text", text: "a\nb" }), /one line/);
  assert.throws(() => input_line({ type: "text", text: "x".repeat(201) }), /one line/);
  assert.throws(() => input_line({ type: "scroll", steps: 99 }), /scroll/);
  assert.throws(() => input_line({ type: "scroll", steps: 0 }), /scroll/);
  assert.throws(() => input_line({ type: "move", x: "abc", y: 0 }), /number/);
  assert.throws(() => input_line({ type: "format c:" }), /unknown input/);
});

test("a picture packet is length, cursor, picture; and an agent line is read strictly", () => {
  const packet = packet_of(new Uint8Array([1, 2, 3]), 70000, 12);
  assert.equal(new DataView(packet.buffer).getUint32(0), 3);
  assert.equal(new DataView(packet.buffer).getUint16(4), 65535);
  assert.equal(new DataView(packet.buffer).getUint16(6), 12);
  assert.deepEqual([...packet.slice(8)], [1, 2, 3]);
  const frame = parse_frame("F 100 200 AQID");
  assert.deepEqual({ cx: frame?.cx, cy: frame?.cy, bytes: [...(frame?.jpeg ?? [])] }, { cx: 100, cy: 200, bytes: [1, 2, 3] });
  assert.equal(parse_frame("hello"), null);
  assert.equal(parse_frame("F 1 2 not base64!"), null);
});
