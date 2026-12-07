import { readdir } from "node:fs/promises";
import os from "node:os";
import { gh, git } from "@/features/pr/command_runner";
import { get_project, update_project } from "@/features/projects/project_store";
import { handle_route, http_error, read_body, require_text } from "@/shared/route_helpers";

export const dynamic = "force-dynamic";

const ID_MAX = 200;
const REPO_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

export type github_repo_option = {
  repo: string;
  url: string;
  default_branch: string;
  is_private: boolean;
};

function parse_repo_from_origin(remote: string): string | null {
  const clean = remote.trim();
  const match = /(?:github\.com[:/])([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?$/i.exec(clean);
  return match ? match[1] : null;
}

async function list_gh_repos(cwd: string): Promise<{ authenticated: boolean; account: string | null; repos: github_repo_option[] }> {
  let account: string | null = null;
  try {
    const status = await gh(cwd, "auth", "status");
    const match = /account\s+([^\s(]+)/i.exec(status);
    account = match ? match[1] : "signed in";
  } catch {
    return { authenticated: false, account: null, repos: [] };
  }

  // Prefer GitHub API so both personal and organization repositories are listed.
  try {
    const raw = await gh(cwd, "api", "user/repos?per_page=100&sort=updated&affiliation=owner,collaborator,organization_member");
    const items = JSON.parse(raw || "[]") as { full_name?: string; html_url?: string; default_branch?: string; private?: boolean }[];
    const repos: github_repo_option[] = items
      .filter((r) => typeof r.full_name === "string" && REPO_PATTERN.test(r.full_name))
      .map((r) => ({
        repo: r.full_name as string,
        url: r.html_url || `https://github.com/${r.full_name}`,
        default_branch: r.default_branch || "main",
        is_private: Boolean(r.private),
      }));
    return { authenticated: true, account, repos };
  } catch {
    // Fall back to `gh repo list`
  }

  const out = await gh(cwd, "repo", "list", "--limit", "100", "--json", "nameWithOwner,url,defaultBranchRef,isPrivate");
  const items = JSON.parse(out || "[]") as { nameWithOwner?: string; url?: string; defaultBranchRef?: { name?: string }; isPrivate?: boolean }[];
  return {
    authenticated: true,
    account,
    repos: items
      .filter((r) => typeof r.nameWithOwner === "string")
      .map((r) => ({
        repo: r.nameWithOwner as string,
        url: r.url || `https://github.com/${r.nameWithOwner}`,
        default_branch: r.defaultBranchRef?.name || "main",
        is_private: Boolean(r.isPrivate),
      })),
  };
}

export const GET = (request: Request) =>
  handle_route(request, async () => {
    const project_id = new URL(request.url).searchParams.get("project_id");
    const item = project_id ? await get_project(project_id) : null;
    const cwd = item?.folder_path || os.homedir();

    const [gh_info, origin_raw] = await Promise.all([
      list_gh_repos(cwd),
      item ? git(item.folder_path, "remote", "get-url", "origin").catch(() => "") : Promise.resolve(""),
    ]);

    return {
      authenticated: gh_info.authenticated,
      account: gh_info.account,
      connected: item?.github ?? null,
      current_origin: origin_raw ? parse_repo_from_origin(origin_raw) : null,
      repos: gh_info.repos,
    };
  });

export const POST = (request: Request) =>
  handle_route(request, async () => {
    const body = await read_body<{ project_id?: string; repo?: string; url?: string; default_branch?: string }>(request);
    const project_id = require_text(body.project_id, "project_id", ID_MAX);
    const repo = require_text(body.repo, "repo", 200);
    if (!REPO_PATTERN.test(repo)) throw new http_error("Repository must be in owner/name format.", 400);

    const item = await get_project(project_id);
    const url = typeof body.url === "string" && /^https:\/\/github\.com\//.test(body.url) ? body.url.replace(/\.git$/, "") : `https://github.com/${repo}`;
    const default_branch = typeof body.default_branch === "string" && body.default_branch.trim() ? body.default_branch.trim().slice(0, 80) : "main";
    const remote_url = `${url}.git`;

    // Sync the project's local folder with the selected GitHub repository so PR creation & watching work seamlessly.
    const is_git = await git(item.folder_path, "rev-parse", "--is-inside-work-tree").then(() => true).catch(() => false);
    if (is_git) {
      const existing_origin = await git(item.folder_path, "remote", "get-url", "origin").catch(() => "");
      if (!existing_origin) {
        await git(item.folder_path, "remote", "add", "origin", remote_url);
      } else if (parse_repo_from_origin(existing_origin)?.toLowerCase() !== repo.toLowerCase()) {
        await git(item.folder_path, "remote", "set-url", "origin", remote_url);
      }
    } else {
      const entries = await readdir(item.folder_path).catch(() => [] as string[]);
      if (entries.length === 0) {
        await gh(item.folder_path, "repo", "clone", repo, ".");
      }
    }

    return update_project(project_id, {
      github: { repo, url, default_branch },
    });
  });

export const DELETE = (request: Request) =>
  handle_route(request, async () => {
    const project_id = require_text(new URL(request.url).searchParams.get("project_id"), "project_id", ID_MAX);
    return update_project(project_id, { github: null });
  });
