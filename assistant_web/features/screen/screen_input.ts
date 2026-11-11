// The pure parts of PC screen: what a phone may ask for, turned into fixed lines for the screen agent, and the picture
// packet format. No imports, so they are quick to test and nothing here can touch the computer.

export class input_error extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export const TEXT_MAX = 200;
const KEYS = new Set(["enter", "esc", "tab", "backspace", "delete", "up", "down", "left", "right", "home", "end", "pageup", "pagedown"]);

// A picture packet: 4 bytes picture length, 2 bytes cursor x, 2 bytes cursor y (both 0..65535 of the screen), then the JPEG.
// An empty packet (length 0) is a keepalive, or the end of the session.
export function packet_of(jpeg: Uint8Array, cursor_x: number, cursor_y: number): Uint8Array {
  const out = new Uint8Array(8 + jpeg.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, jpeg.length);
  view.setUint16(4, Math.min(Math.max(cursor_x, 0), 65535));
  view.setUint16(6, Math.min(Math.max(cursor_y, 0), 65535));
  out.set(jpeg, 8);
  return out;
}

// "F 123 456 <base64>" from the agent.
export function parse_frame(line: string): { cx: number; cy: number; jpeg: Buffer } | null {
  const match = /^F (\d{1,5}) (\d{1,5}) ([A-Za-z0-9+/=]+)$/.exec(line.trim());
  return match ? { cx: Number(match[1]), cy: Number(match[2]), jpeg: Buffer.from(match[3], "base64") } : null;
}

const unit = (value: unknown): string => {
  const n = Number(value);
  if (!Number.isFinite(n)) throw new input_error("a position must be a number from 0 to 1", 400);
  return Math.min(Math.max(n, 0), 1).toFixed(4);
};

// Turns one request from the phone into one line for the agent, or refuses it. Free text is only ever the typed text itself.
export function input_line(input: Record<string, unknown>): { line: string; needs_control: boolean } {
  const type = String(input.type ?? "");
  if (type === "quality") {
    const width = Math.min(Math.max(Math.round(Number(input.width) || 1000), 320), 1920);
    const quality = Math.min(Math.max(Math.round(Number(input.quality) || 55), 10), 90);
    const fps = Math.min(Math.max(Math.round(Number(input.fps) || 6), 1), 12);
    return { line: `q ${width} ${quality} ${fps}`, needs_control: false };
  }
  if (type === "move") return { line: `m ${unit(input.x)} ${unit(input.y)}`, needs_control: true };
  if (type === "click") return { line: `c ${unit(input.x)} ${unit(input.y)} ${input.button === "r" ? "r" : "l"}`, needs_control: true };
  if (type === "dblclick") return { line: `d ${unit(input.x)} ${unit(input.y)}`, needs_control: true };
  if (type === "scroll") {
    const steps = Math.round(Number(input.steps));
    if (!Number.isFinite(steps) || steps === 0 || Math.abs(steps) > 20) throw new input_error("scroll must be a number from -20 to 20", 400);
    return { line: `s ${steps}`, needs_control: true };
  }
  if (type === "text") {
    const text = String(input.text ?? "");
    if (!text || text.length > TEXT_MAX || /[\r\n]/.test(text)) throw new input_error(`text must be one line of up to ${TEXT_MAX} characters`, 400);
    return { line: `t ${text}`, needs_control: true };
  }
  if (type === "key") {
    const key = String(input.key ?? "");
    if (!KEYS.has(key)) throw new input_error("that key is not allowed", 400);
    return { line: `k ${key}`, needs_control: true };
  }
  throw new input_error("unknown input", 400);
}
