// Reads Claude's own error text: is this a usage limit or a signed-out account, and when does the limit reset?
// No imports, so the tests can load it directly.

export type unavailable_kind = "limit" | "signed_out";

const LIMIT_PATTERNS = [
  /hit your .{0,30}limit/i,
  /usage limit/i,
  /limit (?:reached|will reset)/i,
  /out of (?:extra )?usage/i,
  /rate_limit_error/i,
  /\b429\b.{0,40}(?:rate|limit)/i,
  /overloaded_error/i,
];

const SIGNED_OUT_PATTERNS = [
  /not logged in/i,
  /please run \/login/i,
  /invalid api key/i,
  /oauth token (?:has )?(?:expired|revoked)/i,
  /authentication_error/i,
  /claude is signed out/i,
];

export function unavailable_kind_of(text: string): unavailable_kind | null {
  if (SIGNED_OUT_PATTERNS.some((pattern) => pattern.test(text))) return "signed_out";
  if (LIMIT_PATTERNS.some((pattern) => pattern.test(text))) return "limit";
  return null;
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const DAY_MS = 86_400_000;
const RESET_PATTERN = /resets?\s+(?:at\s+)?(?:([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(?:at\s+)?)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\s*(?:\(([^)]+)\))?/i;
const UNIX_PATTERN = /limit reached\|(\d{10})/i;

// How far a time zone's wall clock is ahead of UTC at this moment.
function zone_offset_ms(zone: string | undefined, at: Date): number {
  const format = new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
  const parts = Object.fromEntries(format.formatToParts(at).map((part) => [part.type, part.value]));
  const wall = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour) % 24, Number(parts.minute), Number(parts.second));
  return wall - Math.floor(at.getTime() / 1000) * 1000;
}

function valid_zone(zone: string | undefined): string | undefined {
  if (!zone) return undefined;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return zone;
  } catch {
    return undefined; // an unknown name: use this computer's own zone
  }
}

// "resets 9:20pm (Asia/Kolkata)" or "resets Nov 14, 9am" -> the next moment that time comes round, as ISO.
export function parse_reset(text: string, now = new Date()): string | null {
  const unix = UNIX_PATTERN.exec(text);
  if (unix) return new Date(Number(unix[1]) * 1000).toISOString();

  const match = RESET_PATTERN.exec(text);
  if (!match) return null;
  const [, month_name, day_text, hour_text, minute_text, meridiem, zone_text] = match;
  let hour = Number(hour_text);
  const minute = Number(minute_text ?? 0);
  if (!meridiem && !minute_text) return null; // a bare number is not a time
  if (meridiem) {
    if (hour < 1 || hour > 12) return null;
    hour = (hour % 12) + (meridiem.toLowerCase() === "pm" ? 12 : 0);
  }
  if (hour > 23 || minute > 59) return null;

  const zone = valid_zone(zone_text?.trim());
  const offset = zone_offset_ms(zone, now);
  const wall_now = new Date(now.getTime() + offset);
  let year = wall_now.getUTCFullYear();
  let month = wall_now.getUTCMonth();
  let day = wall_now.getUTCDate();
  if (month_name && day_text) {
    const index = MONTHS.indexOf(month_name.slice(0, 3).toLowerCase());
    if (index < 0) return null;
    month = index;
    day = Number(day_text);
  }
  let at = Date.UTC(year, month, day, hour, minute) - offset;
  if (month_name && at < now.getTime() - DAY_MS) {
    year += 1; // "Jan 2" read on Dec 30
    at = Date.UTC(year, month, day, hour, minute) - offset;
  } else if (!month_name && at <= now.getTime()) {
    at += DAY_MS; // a time already past today means tomorrow
  }
  return new Date(at).toISOString();
}
