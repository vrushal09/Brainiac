import { createHash } from "node:crypto";

// How the phone finds this computer without any address typed in. A free Cloudflare quick tunnel gives the web app a public
// address, but a new one every time it starts. So the server posts the current address to a hard-to-guess topic on ntfy.sh
// (a free public pub/sub service) and the phone reads the newest message there. The topic name is derived from the phone
// token, which the phone has built in. An address alone opens nothing: every request still needs the token.

export const NTFY_URL = "https://ntfy.sh";
const TUNNEL_URL = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/;

// Same formula in the app (Dart): first 32 hex characters of sha256("assistant-topic:" + token).
export const phone_topic = (token: string): string => `assistant-${createHash("sha256").update(`assistant-topic:${token}`).digest("hex").slice(0, 32)}`;

export const parse_tunnel_url = (line: string): string | null => TUNNEL_URL.exec(line)?.[0] ?? null;

export async function publish_address(token: string, address: string): Promise<void> {
  const response = await fetch(`${NTFY_URL}/${phone_topic(token)}`, { method: "POST", body: address, headers: { title: "Assistant address", tags: "link" }, signal: AbortSignal.timeout(15_000) });
  if (!response.ok) throw new Error(`ntfy answered ${response.status}`);
}
