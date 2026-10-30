import { execFile } from "node:child_process";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { PROCESS_TIMEOUT_MS, SECRET_KEY_BYTES } from "@/config/constants";
import { get_data_dir, read_json, write_json } from "@/shared/data_store";

const SECRETS_FILE = "secrets.json";
const KEY_FILE = "secret.key";
const DPAPI_PREFIX = "dpapi:";
const AES_PREFIX = "aes:";
const IV_BYTES = 12;

const PROTECT_SCRIPT =
  "ConvertTo-SecureString -String $env:ASSISTANT_SECRET -AsPlainText -Force | ConvertFrom-SecureString";
const UNPROTECT_SCRIPT =
  "$s = ConvertTo-SecureString -String $env:ASSISTANT_SECRET; " +
  "[Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($s))";

type secret_map = Record<string, string>;

const memory_cache = new Map<string, string>();

// The value travels in an env var, never in argv, so it cannot show up in a process list.
function run_powershell(script: string, value: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", script],
      { env: { ...process.env, ASSISTANT_SECRET: value }, windowsHide: true, timeout: PROCESS_TIMEOUT_MS },
      (error, stdout) => (error ? reject(new Error("could not reach Windows secure storage")) : resolve(stdout.trim())),
    );
  });
}

async function load_aes_key(): Promise<Buffer> {
  const key_path = path.join(get_data_dir(), KEY_FILE);
  try {
    return Buffer.from(await readFile(key_path, "utf8"), "base64");
  } catch {
    await mkdir(get_data_dir(), { recursive: true });
    const fresh = randomBytes(SECRET_KEY_BYTES);
    await writeFile(key_path, fresh.toString("base64"), { mode: 0o600 });
    return fresh;
  }
}

async function aes_protect(value: string): Promise<string> {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", await load_aes_key(), iv);
  const data = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return AES_PREFIX + [iv, cipher.getAuthTag(), data].map((part) => part.toString("base64")).join(".");
}

async function aes_unprotect(stored: string): Promise<string> {
  const [iv, tag, data] = stored.slice(AES_PREFIX.length).split(".").map((part) => Buffer.from(part, "base64"));
  const decipher = createDecipheriv("aes-256-gcm", await load_aes_key(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
}

async function protect(value: string): Promise<string> {
  if (process.platform === "win32") return DPAPI_PREFIX + (await run_powershell(PROTECT_SCRIPT, value));
  return aes_protect(value);
}

async function unprotect(stored: string): Promise<string> {
  if (stored.startsWith(DPAPI_PREFIX)) return run_powershell(UNPROTECT_SCRIPT, stored.slice(DPAPI_PREFIX.length));
  return aes_unprotect(stored);
}

export async function save_secret(name: string, value: string): Promise<void> {
  const secrets = await read_json<secret_map>(SECRETS_FILE, {});
  secrets[name] = await protect(value);
  await write_json(SECRETS_FILE, secrets);
  memory_cache.set(name, value);
}

export async function load_secret(name: string): Promise<string | null> {
  const cached = memory_cache.get(name);
  if (cached) return cached;
  const secrets = await read_json<secret_map>(SECRETS_FILE, {});
  if (!secrets[name]) return null;
  const value = await unprotect(secrets[name]);
  memory_cache.set(name, value);
  return value;
}

export async function delete_secret(name: string): Promise<void> {
  const secrets = await read_json<secret_map>(SECRETS_FILE, {});
  delete secrets[name];
  await write_json(SECRETS_FILE, secrets);
  memory_cache.delete(name);
}
