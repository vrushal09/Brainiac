import { randomBytes } from "node:crypto";
import { get_project } from "@/features/projects/project_store";
import { http_error } from "@/shared/route_helpers";
import { build_pr_report } from "./pr_report";
import { subject, to_html, to_markdown, to_slack_text } from "./report_export";

// Getting a report out of the app: as a file, to Slack, or as text for an email. Nothing here sends by itself:
// each call is one tap, and Slack only ever receives it at the webhook address you saved for this project.

export type report_format = "md" | "html";

export async function report_file(project_id: string, task_id: string, format: report_format): Promise<{ body: string; name: string; type: string }> {
  const report = await build_pr_report(project_id, task_id);
  const base = subject(report).replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "report";
  return format === "html"
    ? { body: to_html(report), name: `${base}.html`, type: "text/html; charset=utf-8" }
    : { body: to_markdown(report), name: `${base}.md`, type: "text/markdown; charset=utf-8" };
}

export async function report_text(project_id: string, task_id: string): Promise<{ subject: string; body: string }> {
  const report = await build_pr_report(project_id, task_id);
  return { subject: subject(report), body: to_markdown(report) };
}

const SLACK_TIMEOUT_MS = 15_000;

export async function post_report_to_slack(project_id: string, task_id: string): Promise<{ ok: true }> {
  const item = await get_project(project_id);
  if (!item.slack_webhook) throw new http_error("Add a Slack webhook in this project's settings first", 400);
  const report = await build_pr_report(project_id, task_id);
  let response: Response;
  try {
    response = await fetch(item.slack_webhook, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: to_slack_text(report) }), signal: AbortSignal.timeout(SLACK_TIMEOUT_MS) });
  } catch {
    throw new http_error("Could not reach Slack", 502);
  }
  if (!response.ok) throw new http_error(`Slack refused the message (${response.status}). Check the webhook address in the project settings.`, 502);
  return { ok: true };
}

// A phone cannot send its token from a browser address bar, so a download link is a one-time ticket that lasts five minutes
// and opens exactly one report in one format.
const TICKET_MS = 5 * 60_000;
const tickets = new Map<string, { project_id: string; task_id: string; format: report_format; until: number }>();

export function make_report_ticket(project_id: string, task_id: string, format: report_format): string {
  const now = Date.now();
  for (const [key, ticket] of tickets) if (ticket.until < now) tickets.delete(key);
  const id = randomBytes(24).toString("hex");
  tickets.set(id, { project_id, task_id, format, until: now + TICKET_MS });
  return id;
}

export async function redeem_report_ticket(id: string): Promise<{ body: string; name: string; type: string }> {
  const ticket = tickets.get(id);
  tickets.delete(id);
  if (!ticket || ticket.until < Date.now()) throw new http_error("this download link has expired", 410);
  return report_file(ticket.project_id, ticket.task_id, ticket.format);
}
