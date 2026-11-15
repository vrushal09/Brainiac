import { createReadStream } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { get_data_dir } from "@/shared/data_store";
import { http_error } from "@/shared/route_helpers";

// The phone app updates itself from the computer. Every phone build (assistant_extra/build_phone_app.ps1) copies its APK to
// assistant_db/app_updates/assistant.apk and puts one entry at the top of releases.json: the build number, the version, and
// what changed (the commit messages since the previous build). The app asks for the list, and downloads the APK when it is newer.

export type app_release = { build: number; version: string; commit: string; built_at: string; notes: string[]; size: number; sha256: string };

const APK_NAME = "assistant.apk";
const HISTORY_SHOWN = 15;

// PowerShell writes a single release as an object, not a list; accept both.
const as_releases = (raw: unknown): app_release[] => {
  const list = Array.isArray(raw) ? raw : raw && typeof raw === "object" ? [raw] : [];
  return list.filter((entry): entry is app_release => Number.isInteger((entry as app_release)?.build)).sort((a, b) => b.build - a.build);
};

export async function read_releases(): Promise<app_release[]> {
  try {
    const text = (await readFile(path.join(get_data_dir(), "app_updates", "releases.json"), "utf8")).replace(/^﻿/, ""); // PowerShell may add a byte-order mark
    return as_releases(JSON.parse(text)).slice(0, HISTORY_SHOWN);
  } catch {
    return []; // none published yet, or the file is half written: the app asks again in a couple of minutes
  }
}

// "bytes=START-" asks for the rest of the file from START. A phone on a slow tunnel uses it to carry on after a drop.
const range_start = (header: string | null): number | null => {
  const match = /^bytes=(\d+)-$/.exec(header ?? "");
  return match ? Number(match[1]) : null;
};

export async function apk_response(range: string | null = null): Promise<Response> {
  const file = path.join(get_data_dir(), "app_updates", APK_NAME);
  const info = await stat(file).catch(() => null);
  if (!info) throw new http_error("no app build is published yet", 404);
  const start = range_start(range);
  const headers: Record<string, string> = { "content-type": "application/vnd.android.package-archive", "cache-control": "no-store", "accept-ranges": "bytes" };
  if (start !== null && start > 0 && start < info.size) {
    const body = Readable.toWeb(createReadStream(file, { start })) as ReadableStream;
    return new Response(body, { status: 206, headers: { ...headers, "content-length": String(info.size - start), "content-range": `bytes ${start}-${info.size - 1}/${info.size}` } });
  }
  const body = Readable.toWeb(createReadStream(file)) as ReadableStream;
  return new Response(body, { headers: { ...headers, "content-length": String(info.size) } });
}
