import { read_plan_limits, type limit_window } from "@/features/usage/plan_limits";
import { assistant_tokens_since, other_tokens_since } from "@/features/usage/token_ledger";
import { handle_route } from "@/shared/route_helpers";

export const dynamic = "force-dynamic";

const HOUR_MS = 3_600_000;
const WINDOW_MS = { five_hour: 5 * HOUR_MS, seven_day: 168 * HOUR_MS };

export type usage_bar = { used_percent: number; assistant_percent: number; resets_at: string };

// Out of the share of the limit that is used, how much was Assistant? Split by tokens: Assistant's own runs against
// all other Claude Code sessions in the same window. It is an estimate, because claude.ai chats are not visible here.
async function bar_for(window: limit_window | null, length_ms: number): Promise<usage_bar | null> {
  if (!window) return null;
  const since = Date.parse(window.resets_at) - length_ms;
  const [mine, others] = await Promise.all([assistant_tokens_since(since), other_tokens_since(since)]);
  const share = mine + others > 0 ? mine / (mine + others) : 0;
  return { used_percent: window.used_percent, assistant_percent: window.used_percent * share, resets_at: window.resets_at };
}

export const GET = (request: Request) =>
  handle_route(request, async () => {
    const limits = await read_plan_limits();
    const [five_hour, seven_day] = await Promise.all([bar_for(limits.five_hour, WINDOW_MS.five_hour), bar_for(limits.seven_day, WINDOW_MS.seven_day)]);
    return { five_hour, seven_day };
  });
