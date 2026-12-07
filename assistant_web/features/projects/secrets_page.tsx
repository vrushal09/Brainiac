"use client";

import { useCallback, useEffect, useState } from "react";
import { Page_header } from "@/features/shell/page_header";
import { call_api } from "@/shared/api_client";
import { Icon } from "@/shared/icons";
import { Project_header } from "./project_header";
import { use_project } from "./use_project";

type secret_meta = {
  id: string;
  kind: "env" | "file";
  name: string;
  hint: string;
  updated_at: string;
};

type add_mode = "env" | "bulk" | "file";

export function Secrets_page() {
  const { item } = use_project();
  const [secrets, set_secrets] = useState<secret_meta[]>([]);
  const [loaded, set_loaded] = useState(false);
  const [mode, set_mode] = useState<add_mode>("env");

  const [env_name, set_env_name] = useState("");
  const [env_value, set_env_value] = useState("");
  const [bulk_env, set_bulk_env] = useState("");
  const [file_path, set_file_path] = useState("");
  const [file_content, set_file_content] = useState("");

  const [busy, set_busy] = useState(false);
  const [error, set_error] = useState("");
  const [notice, set_notice] = useState("");

  const load = useCallback(async () => {
    if (!item) return;
    try {
      const data = await call_api<{ secrets: secret_meta[] }>(`/api/projects/secrets?project_id=${encodeURIComponent(item.id)}`);
      set_secrets(data.secrets ?? []);
      set_error("");
    } catch (failure) {
      set_error((failure as Error).message);
    } finally {
      set_loaded(true);
    }
  }, [item]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!item) {
    return (
      <>
        <Page_header title="Project not found" />
        <div className="content"><div className="notice notice_error" role="alert"><Icon name="alert" /><div className="m">This project does not exist any more.</div></div></div>
      </>
    );
  }

  const save_env = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!env_name.trim() || !env_value) return;
    set_busy(true);
    set_error("");
    set_notice("");
    try {
      const data = await call_api<{ secrets: secret_meta[] }>("/api/projects/secrets", "POST", {
        project_id: item.id,
        kind: "env",
        name: env_name.trim(),
        value: env_value,
      });
      set_secrets(data.secrets);
      set_env_name("");
      set_env_value("");
      set_notice("Environment secret saved encrypted.");
    } catch (failure) {
      set_error((failure as Error).message);
    } finally {
      set_busy(false);
    }
  };

  const save_bulk = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!bulk_env.trim()) return;
    set_busy(true);
    set_error("");
    set_notice("");
    try {
      const data = await call_api<{ secrets: secret_meta[] }>("/api/projects/secrets", "POST", {
        project_id: item.id,
        bulk_env,
      });
      set_secrets(data.secrets);
      set_bulk_env("");
      set_notice("Imported .env variables encrypted.");
    } catch (failure) {
      set_error((failure as Error).message);
    } finally {
      set_busy(false);
    }
  };

  const save_file = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!file_path.trim() || !file_content) return;
    set_busy(true);
    set_error("");
    set_notice("");
    try {
      const data = await call_api<{ secrets: secret_meta[] }>("/api/projects/secrets", "POST", {
        project_id: item.id,
        kind: "file",
        name: file_path.trim(),
        value: file_content,
      });
      set_secrets(data.secrets);
      set_file_path("");
      set_file_content("");
      set_notice("Secret file saved encrypted. It will be injected during tests & builds and removed before git commit.");
    } catch (failure) {
      set_error((failure as Error).message);
    } finally {
      set_busy(false);
    }
  };

  const on_file_pick = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    if (!file_path.trim()) set_file_path(file.name);
    set_file_content(text);
  };

  const remove_secret = async (id: string) => {
    set_error("");
    set_notice("");
    try {
      const data = await call_api<{ secrets: secret_meta[] }>(`/api/projects/secrets?project_id=${encodeURIComponent(item.id)}&id=${encodeURIComponent(id)}`, "DELETE");
      set_secrets(data.secrets);
    } catch (failure) {
      set_error((failure as Error).message);
    }
  };

  return (
    <>
      <Project_header item={item} section="Secrets" />
      <div className="content stack" style={{ gap: 20, maxWidth: 760 }}>
        {notice && (
          <div className="notice" role="status">
            <Icon name="ok" />
            <div className="m">{notice}</div>
          </div>
        )}
        {error && (
          <div className="notice notice_error" role="alert">
            <Icon name="alert" />
            <div className="m">{error}</div>
          </div>
        )}

        <section className="panel">
          <div className="panel_head">
            <div>
              <h2 className="panel_title">Add secret for builds &amp; tests</h2>
              <p className="panel_desc">
                Encrypted on this project&apos;s Build device. Injected automatically into test suites and preview builds, and never committed to GitHub.
              </p>
            </div>
          </div>
          <div className="panel_body stack" style={{ gap: 16 }}>
            <div className="pills" role="tablist">
              <button type="button" className="pill" role="tab" aria-selected={mode === "env"} onClick={() => set_mode("env")}>
                Env variable
              </button>
              <button type="button" className="pill" role="tab" aria-selected={mode === "bulk"} onClick={() => set_mode("bulk")}>
                Paste .env
              </button>
              <button type="button" className="pill" role="tab" aria-selected={mode === "file"} onClick={() => set_mode("file")}>
                Service key / File
              </button>
            </div>

            {mode === "env" && (
              <form className="stack" style={{ gap: 12 }} onSubmit={(e) => void save_env(e)}>
                <div className="grid cols_2">
                  <div className="field">
                    <label htmlFor="sec_key">Name</label>
                    <div className="input_wrap">
                      <input id="sec_key" className="el" placeholder="SUPABASE_SERVICE_ROLE_KEY" value={env_name} onChange={(e) => set_env_name(e.target.value)} required />
                    </div>
                  </div>
                  <div className="field">
                    <label htmlFor="sec_val">Value</label>
                    <div className="input_wrap">
                      <input id="sec_val" className="el" type="password" autoComplete="off" placeholder="Secret value" value={env_value} onChange={(e) => set_env_value(e.target.value)} required />
                    </div>
                  </div>
                </div>
                <div className="row">
                  <button type="submit" className={`btn btn_primary btn_sm ${busy ? "loading" : ""}`} disabled={busy || !env_name.trim() || !env_value}>
                    <Icon name="lock" />
                    Save env secret
                  </button>
                </div>
              </form>
            )}

            {mode === "bulk" && (
              <form className="stack" style={{ gap: 12 }} onSubmit={(e) => void save_bulk(e)}>
                <div className="field">
                  <label htmlFor="sec_bulk">Paste .env contents</label>
                  <div className="input_wrap">
                    <textarea
                      id="sec_bulk"
                      className="el"
                      rows={5}
                      placeholder={"DATABASE_URL=postgres://...\nAPI_SECRET=sk_live_..."}
                      value={bulk_env}
                      onChange={(e) => set_bulk_env(e.target.value)}
                      required
                    />
                  </div>
                </div>
                <div className="row">
                  <button type="submit" className={`btn btn_primary btn_sm ${busy ? "loading" : ""}`} disabled={busy || !bulk_env.trim()}>
                    <Icon name="lock" />
                    Import variables
                  </button>
                </div>
              </form>
            )}

            {mode === "file" && (
              <form className="stack" style={{ gap: 12 }} onSubmit={(e) => void save_file(e)}>
                <div className="field">
                  <label htmlFor="sec_path">File path (relative to repo root)</label>
                  <div className="input_wrap">
                    <input
                      id="sec_path"
                      className="el"
                      placeholder="serviceAccountKey.json or android/app/google-services.json"
                      value={file_path}
                      onChange={(e) => set_file_path(e.target.value)}
                      required
                    />
                  </div>
                </div>
                <div className="field">
                  <label htmlFor="sec_file_upload">Upload file or paste contents</label>
                  <input id="sec_file_upload" type="file" onChange={(e) => void on_file_pick(e)} />
                  <div className="input_wrap">
                    <textarea
                      className="el"
                      rows={5}
                      placeholder='{"type": "service_account", ...}'
                      value={file_content}
                      onChange={(e) => set_file_content(e.target.value)}
                      required
                    />
                  </div>
                </div>
                <div className="row">
                  <button type="submit" className={`btn btn_primary btn_sm ${busy ? "loading" : ""}`} disabled={busy || !file_path.trim() || !file_content}>
                    <Icon name="lock" />
                    Save secret file
                  </button>
                </div>
              </form>
            )}
          </div>
        </section>

        <section className="panel">
          <div className="group_bar">
            <span>
              Saved Secrets
              <b>{secrets.length}</b>
            </span>
            <span className="text_xs c_tertiary">Values are write-only and never returned in plaintext</span>
          </div>
          {!loaded ? (
            <div className="panel_body"><div className="skel" /></div>
          ) : secrets.length === 0 ? (
            <div className="empty">
              <p>No secrets saved yet</p>
              <p>Add environment variables or service key files above so tests and preview builds have the credentials they need.</p>
            </div>
          ) : (
            <div className="divide">
              {secrets.map((sec) => (
                <div key={sec.id} className="device_row">
                  <span className="icon_tile"><Icon name="lock" /></span>
                  <div className="device_meta">
                    <div className="device_title_row">
                      <code>{sec.name}</code>
                      <span className="badge badge_gray">{sec.kind === "file" ? "File" : "Env"}</span>
                    </div>
                    <div className="device_sub">
                      <span>{sec.hint}</span>
                      <span>Updated {new Date(sec.updated_at).toLocaleDateString()}</span>
                    </div>
                  </div>
                  <button
                    type="button"
                    className="icon_btn"
                    title={`Delete ${sec.name}`}
                    aria-label={`Delete ${sec.name}`}
                    onClick={() => void remove_secret(sec.id)}
                  >
                    <Icon name="trash" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </>
  );
}
