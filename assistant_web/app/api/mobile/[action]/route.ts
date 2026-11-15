import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { PROJECT_DESCRIPTION_MAX, PROJECT_NAME_MAX, CHAT_TEXT_MAX } from "@/config/constants";
import { add_action, add_message, read_chat } from "@/features/chat/chat_store";
import { continue_after_pr, list_pr_jobs, merge_pr, start_pr_job, start_preview, stop_preview } from "@/features/pr/pr_service";
import { show_preview_on_pc } from "@/features/screen/open_preview";
import { screen_status, send_input, start_screen, stop_screen, stream_response } from "@/features/screen/screen_session";
import { build_pr_report } from "@/features/pr/pr_report";
import { make_report_ticket, post_report_to_slack, redeem_report_ticket, report_text } from "@/features/pr/report_delivery";
import { apk_response, read_releases } from "@/features/mobile/app_updates";
import { ask_assistant } from "@/features/mobile/assistant_ask";
import { list_repo_prs, merge_repo_pr } from "@/features/pr/repo_prs";
import { as_build_settings, build_prompt } from "@/features/projects/build_settings";
import { as_slack_webhook, as_test_settings, webhook_hint } from "@/features/projects/test_settings";
import { ANALYZE_TIMEOUT_MS, PR_READ_TOOLS } from "@/config/constants";
import { ask_claude_json } from "@/shared/claude_runner";
import { pick_folder } from "@/features/projects/folder_picker";
import { create_project, delete_project, get_project, list_projects, read_task_cache, set_auto_pr, update_project } from "@/features/projects/project_store";
import { server_online } from "@/features/queue/job_queue";
import { apply_edits_to_cache, read_task_edits } from "@/features/tasks/task_edits";
import { read_history } from "@/features/tasks/task_history";
import { request_refresh, undo_task, update_task } from "@/features/tasks/task_service";
import { complete_from_check, dismiss_finding, read_code_check, request_code_check } from "@/features/tasks/code_check";
import { check_claude, read_claude_state } from "@/shared/claude_health";
import { read_pause } from "@/shared/claude_pause";
import { find_claude_binary } from "@/shared/claude_runner";
import { list_events } from "@/shared/events";
import { check_phone_token } from "@/shared/mobile_auth";
import { is_active, needs_you, parse_query, pr_of, select_page, to_row, version_of, type row } from "@/shared/mobile_view";
import { json_response, http_error, read_body, require_text } from "@/shared/route_helpers";
import type { chat_action, plane_state_option, pr_job, project, task_item, task_source } from "@/shared/types";

export const dynamic = "force-dynamic";

// Everything the phone app does goes through here. Unlike the other routes it may be reached through a tunnel,
// so it ignores the local-host rule and asks for the phone token instead. The phone only ever receives one page of one
// project at a time, in compact rows (see shared/mobile_view.ts); details come when a task is opened.
const ID_MAX = 300;
const MAX_WAIT_S = 25;
const POLL_MS = 1000;
const FRESH_MS = 3_000; // a task list shown on a phone may be this old
const SUMMARY_MS = 15_000; // project counts may be older
const CHAT_PAGE = 120;
const ACTIONS: chat_action[] = ["stop", "open_anyway"];
const SOURCES: task_source[] = ["slack", "plane", "sessions"];
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type view = { at: number; rows: row[]; tasks: Map<string, task_item>; jobs: Record<string, pr_job>; states: Record<string, plane_state_option[]>; undoable: Set<string> };
const views = new Map<string, view>();
const building = new Map<string, Promise<view>>();

// One project's merged, edited task list, built once and reused for a few seconds, however many requests come.
async function view_of(project_id: string, max_age = FRESH_MS): Promise<view> {
  const found = views.get(project_id);
  if (found && Date.now() - found.at < max_age) return found;
  const running = building.get(project_id);
  if (running) return running;
  const job = (async () => {
    const cache = apply_edits_to_cache(await read_task_cache(project_id), await read_task_edits(project_id));
    const history = await read_history(project_id);
    const jobs = await list_pr_jobs(project_id).catch(() => ({}) as Record<string, pr_job>);
    const states: Record<string, plane_state_option[]> = Object.assign({}, ...Object.values(cache).map((result) => result?.states ?? {}));
    const tasks = new Map<string, task_item>();
    for (const result of Object.values(cache)) for (const task of result?.items ?? []) tasks.set(task.id, task);
    const rows = [...tasks.values()].map((task) => {
      const state = task.state_id && task.plane_ref ? states[task.plane_ref.project_id]?.find((candidate) => candidate.id === task.state_id) : undefined;
      return to_row(task, jobs[task.id], state);
    });
    const undoable = new Set(Object.entries(history).filter(([, list]) => (list?.length ?? 0) > 0).map(([id]) => id));
    const made: view = { at: Date.now(), rows, tasks, jobs, states, undoable };
    views.set(project_id, made);
    return made;
  })().finally(() => building.delete(project_id));
  building.set(project_id, job);
  return job;
}

const forget = (project_id: string) => views.delete(project_id);

async function in_chunks<T, R>(items: T[], size: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (let at = 0; at < items.length; at += size) out.push(...(await Promise.all(items.slice(at, at + size).map(work))));
  return out;
}

const project_brief = (item: project) => ({ id: item.id, name: item.name, description: item.description ?? "", has_logo: Boolean(item.logo), setup_done: item.setup_done !== false, auto_pr: item.auto_pr?.enabled === true, plane: Boolean(item.plane), slack: Boolean(item.slack) });

async function projects_summary() {
  const items = await list_projects();
  const rows = await in_chunks(items, 6, async (item) => {
    const view = await view_of(item.id, SUMMARY_MS);
    const mine = view.rows.filter((row) => row.owner === "me");
    return {
      ...project_brief(item),
      total: view.rows.length,
      mine: mine.filter((row) => row.status !== "done").length,
      working: mine.filter((row) => is_active(row.pr)).length + view.rows.filter((row) => row.owner !== "me" && is_active(row.pr)).length,
      needs_you: view.rows.filter(needs_you).length,
    };
  });
  return { projects: rows };
}

async function task_page(url: URL) {
  const project_id = require_text(url.searchParams.get("project_id"), "project_id", ID_MAX);
  const item = await get_project(project_id);
  const view = await view_of(project_id);
  const query = parse_query(url.searchParams);
  const page = select_page(view.rows, query);
  const body = { project: project_brief(item), ...page, needs_you: view.rows.filter(needs_you).length, unassigned: view.rows.filter((row) => row.owner === "unassigned").length };
  const v = version_of(body);
  return url.searchParams.get("v") === v ? { unchanged: true, v } : { ...body, v };
}

async function task_detail(url: URL) {
  const project_id = require_text(url.searchParams.get("project_id"), "project_id", ID_MAX);
  const task_id = require_text(url.searchParams.get("task_id"), "task_id", ID_MAX);
  const view = await view_of(project_id);
  const task = view.tasks.get(task_id);
  if (!task) throw new http_error("this task is gone", 404);
  const job = view.jobs[task_id];
  return {
    id: task.id, source: task.source, title: task.title, summary: task.summary, priority: task.priority, status: task.status, owner: task.owner,
    state_id: task.state_id ?? null, state_project: task.plane_ref?.project_id ?? null, due_at: task.due_at, completed_at: task.completed_at,
    assigned_at: task.assigned_at ?? null, origin: task.origin, url: task.url, can_undo: view.undoable.has(task.id),
    states: task.plane_ref ? (view.states[task.plane_ref.project_id] ?? []).map((state) => ({ id: state.id, name: state.name, group: state.group })) : [],
    pr: job ? { ...pr_of(job), started_at: job.started_at, preview: job.preview ? { status: job.preview.status, message: job.preview.message, url: job.preview.public_url ?? null } : null } : null,
  };
}

// Every task Claude is on right now, across all projects, shaped like a chat list: who, last message, when.
async function working_list() {
  const out = [];
  for (const item of await list_projects()) {
    const jobs = await list_pr_jobs(item.id).catch(() => ({}) as Record<string, pr_job>);
    const active = Object.entries(jobs).filter(([, job]) => is_active(job));
    if (!active.length) continue;
    const view = await view_of(item.id);
    for (const [task_id, job] of active) {
      const task = view.tasks.get(task_id);
      const chat = await read_chat(item.id, task_id).catch(() => ({ messages: [], actions: [] }));
      const talk = chat.messages.filter((message) => message.kind !== "tool");
      const last = talk[talk.length - 1];
      out.push({
        project_id: item.id, project_name: item.name, has_logo: Boolean(item.logo), task_id, title: task?.title ?? "Task", origin: task?.origin ?? "",
        pr: pr_of(job), activity: chat.messages.filter((message) => message.kind === "tool").slice(-1)[0]?.text ?? null,
        last: last ? { role: last.role, text: last.text.slice(0, 400), at: last.at } : null, updated_at: last?.at ?? job.started_at ?? null,
      });
    }
  }
  out.sort((a, b) => Number(b.pr?.status === "needs_input") - Number(a.pr?.status === "needs_input") || String(b.updated_at).localeCompare(String(a.updated_at)));
  return { working: out };
}

// Only what is new since the message the phone already has, so a long chat is not sent again every two seconds.
async function chat_since(url: URL) {
  const project_id = require_text(url.searchParams.get("project_id"), "project_id", ID_MAX);
  const task_id = require_text(url.searchParams.get("task_id"), "task_id", ID_MAX);
  const thread = await read_chat(project_id, task_id);
  const after = url.searchParams.get("after");
  const at = after ? thread.messages.findIndex((message) => message.id === after) : -1;
  // Your messages Claude has not read yet (one tick); the rest are read (two ticks). Sent each time, as it changes on old messages.
  const pending = thread.messages.filter((message) => message.role === "user" && message.delivered === false).map((message) => message.id);
  if (at >= 0) return { reset: false, messages: thread.messages.slice(at + 1), pending };
  return { reset: true, messages: thread.messages.slice(-CHAT_PAGE), pending };
}

async function long_poll_events(url: URL) {
  const since = Number(url.searchParams.get("since")) || 0;
  const wait_s = Math.min(Number(url.searchParams.get("wait")) || 0, MAX_WAIT_S);
  const deadline = Date.now() + wait_s * 1000;
  for (;;) {
    const found = await list_events(since);
    if (found.events.length || Date.now() >= deadline) return found;
    await sleep(POLL_MS);
  }
}

function start_login(): void {
  try {
    const child = spawn(find_claude_binary(), ["auth", "login"], { detached: true, stdio: "ignore", windowsHide: true });
    child.on("error", () => undefined);
    child.unref();
  } catch {
    // reported by the status check
  }
}

async function logo_response(url: URL): Promise<Response> {
  const item = await get_project(require_text(url.searchParams.get("project_id"), "project_id", ID_MAX));
  const match = /^data:(image\/(?:png|jpeg|webp));base64,(.+)$/.exec(item.logo ?? "");
  if (!match) throw new http_error("no logo", 404);
  return new Response(Buffer.from(match[2], "base64"), { headers: { "content-type": match[1], "cache-control": "private, max-age=3600" } });
}

// The version number of the web app that is running, written into public/version.json by every build.
function web_version(): { version: string; commit: string } | null {
  try {
    const found = JSON.parse(readFileSync(path.join(process.cwd(), "public", "version.json"), "utf8")) as { version?: string; commit?: string };
    return found.version ? { version: found.version, commit: found.commit ?? "" } : null;
  } catch {
    return null;
  }
}

async function handle(request: Request, action: string): Promise<unknown> {
  const url = new URL(request.url);
  if (request.method === "GET") {
    if (action === "projects") return projects_summary();
    if (action === "tasks") return task_page(url);
    if (action === "task") return task_detail(url);
    if (action === "working") return working_list();
    if (action === "screen_status") return screen_status();
    if (action === "prs") return { prs: await list_repo_prs(require_text(url.searchParams.get("project_id"), "project_id", ID_MAX), url.searchParams.get("state") === "finished" ? "finished" : "open", url.searchParams.get("fresh") === "1") };
    if (action === "report_text") return report_text(require_text(url.searchParams.get("project_id"), "project_id", ID_MAX), require_text(url.searchParams.get("task_id"), "task_id", ID_MAX));
    if (action === "settings") {
      const item = await get_project(require_text(url.searchParams.get("project_id"), "project_id", ID_MAX));
      return { build: item.build ?? { guide: "", setup: [], services: [], port: null }, tests: item.tests ?? null, slack: webhook_hint(item.slack_webhook) };
    }
    if (action === "report") return build_pr_report(require_text(url.searchParams.get("project_id"), "project_id", ID_MAX), require_text(url.searchParams.get("task_id"), "task_id", ID_MAX));
    if (action === "code_check") return read_code_check(require_text(url.searchParams.get("project_id"), "project_id", ID_MAX));
    if (action === "app_update") return { releases: await read_releases() };
    if (action === "events") return long_poll_events(url);
    if (action === "chat") return chat_since(url);
    if (action === "status") return { claude: await read_claude_state(), pause: await read_pause(), server_online: await server_online(), last_event_id: (await list_events(0, 1)).last_id, web_version: web_version() };
    throw new http_error("unknown action", 404);
  }
  const body = await read_body<Record<string, unknown>>(request);
  const project_id = () => require_text(body.project_id, "project_id", ID_MAX);
  const task_id = () => require_text(body.task_id, "task_id", ID_MAX);
  const done = async <T>(work: Promise<T>): Promise<T> => {
    const result = await work;
    if (typeof body.project_id === "string") forget(body.project_id);
    return result;
  };
  if (action === "task") {
    const change: Record<string, unknown> = {};
    for (const field of ["status", "state_id", "due_at", "completed_at"]) if (body[field] !== undefined) change[field] = body[field];
    return done(update_task(project_id(), task_id(), change));
  }
  if (action === "code_check_start") return (await request_code_check(project_id())).check;
  if (action === "code_check_complete") return done(complete_from_check(project_id(), task_id()));
  if (action === "code_check_dismiss") return dismiss_finding(project_id(), task_id());
  if (action === "assign") return done(update_task(project_id(), task_id(), { owner: "me" }));
  if (action === "undo") return done(undo_task(project_id(), task_id()));
  if (action === "pr") return done(start_pr_job(project_id(), task_id()));
  if (action === "merge") return done(merge_pr(project_id(), task_id()));
  if (action === "preview_start") return done(start_preview(project_id(), task_id()));
  if (action === "preview_stop") return done(stop_preview(project_id(), task_id()));
  if (action === "refresh") {
    const source = body.source as task_source;
    if (!SOURCES.includes(source)) throw new http_error("unknown source", 400);
    return request_refresh(project_id(), source);
  }
  if (action === "message") {
    const message = await add_message(project_id(), task_id(), "user", "text", require_text(body.text, "text", CHAT_TEXT_MAX), false);
    await continue_after_pr(project_id(), task_id());
    forget(project_id());
    return message;
  }
  if (action === "chat_action") {
    const chosen = ACTIONS.find((candidate) => candidate === body.action);
    if (!chosen) throw new http_error("unknown action", 400);
    await add_action(project_id(), task_id(), chosen);
    return { ok: true };
  }
  if (action === "preview_show") return show_preview_on_pc(project_id(), task_id());
  if (action === "screen_start") return start_screen(body.control === true);
  if (action === "screen_stop") return stop_screen();
  if (action === "screen_input") return send_input(body);
  if (action === "ask") {
    const previous = body.previous && typeof body.previous === "object" ? (body.previous as { ask?: unknown; title?: unknown }) : null;
    return ask_assistant({
      text: require_text(body.text, "text", 600),
      project_id: typeof body.project_id === "string" && body.project_id ? body.project_id : null,
      previous: previous && typeof previous.ask === "string" ? { ask: previous.ask.slice(0, 300), title: typeof previous.title === "string" ? previous.title.slice(0, 80) : "" } : null,
    });
  }
  if (action === "auto_pr") return set_auto_pr(project_id(), body.enabled === true);
  if (action === "pr_merge") return merge_repo_pr({ project_id: project_id(), number: Number(body.number), method: body.method, force: body.force === true });
  if (action === "report_slack") return post_report_to_slack(project_id(), task_id());
  if (action === "report_link") {
    const format = body.format === "html" ? "html" : "md";
    return { path: `/api/mobile/report_file?ticket=${make_report_ticket(project_id(), task_id(), format)}` };
  }
  if (action === "settings_save") {
    const change: Partial<project> = {};
    if (body.build !== undefined) change.build = as_build_settings(body.build);
    if (body.tests !== undefined) change.tests = as_test_settings(body.tests);
    if (body.slack_webhook !== undefined) change.slack_webhook = as_slack_webhook(body.slack_webhook);
    const saved = Object.keys(change).length ? await update_project(project_id(), change) : await get_project(project_id());
    return { build: saved.build ?? null, tests: saved.tests ?? null, slack: webhook_hint(saved.slack_webhook) };
  }
  if (action === "build_suggest") {
    const item = await get_project(project_id());
    const guide = as_build_settings({ guide: body.guide }).guide;
    const answer = await ask_claude_json(build_prompt(guide), { cwd: item.folder_path, tools: PR_READ_TOOLS, timeout_ms: ANALYZE_TIMEOUT_MS });
    return as_build_settings({ ...(answer as object), guide });
  }
  if (action === "pick_folder") return { folder_path: await pick_folder() }; // opens the folder dialog on the computer
  if (action === "project_create") {
    const description = typeof body.description === "string" ? body.description.trim().slice(0, PROJECT_DESCRIPTION_MAX) : "";
    return project_brief(await create_project(require_text(body.name, "name", PROJECT_NAME_MAX), require_text(body.folder_path, "folder_path", 500), description, null));
  }
  if (action === "project_update") {
    const change: Partial<project> = {};
    if (body.name !== undefined) change.name = require_text(body.name, "name", PROJECT_NAME_MAX);
    if (typeof body.description === "string") change.description = body.description.trim().slice(0, PROJECT_DESCRIPTION_MAX);
    return project_brief(Object.keys(change).length ? await update_project(project_id(), change) : await get_project(project_id()));
  }
  if (action === "project_delete") {
    await delete_project(project_id());
    forget(project_id());
    return { ok: true };
  }
  if (action === "claude") {
    const state = await check_claude();
    if (state.status === "down" && state.fix === "login" && body.login === true) start_login();
    return state;
  }
  throw new http_error("unknown action", 404);
}

async function route(request: Request, context: { params: Promise<{ action: string }> }): Promise<Response> {
  try {
    const action = (await context.params).action;
    if (request.method === "GET" && action === "report_file") {
      const file = await redeem_report_ticket(new URL(request.url).searchParams.get("ticket") ?? "");
      return new Response(file.body, { headers: { "content-type": file.type, "content-disposition": `${file.type.startsWith("text/html") ? "inline" : "attachment"}; filename="${file.name}"`, "cache-control": "no-store" } });
    }
    check_phone_token(request);
    if (request.method === "GET" && action === "screen_stream") return stream_response(request);
    if (request.method === "GET" && action === "app_apk") return await apk_response(request.headers.get("range"));
    if (request.method === "GET" && action === "logo") return await logo_response(new URL(request.url));
    return json_response(await handle(request, action));
  } catch (error) {
    if (error instanceof http_error) return json_response({ error: error.message }, error.status);
    return json_response({ error: (error as Error).message || "unexpected error" }, 500);
  }
}

export const GET = route;
export const POST = route;
