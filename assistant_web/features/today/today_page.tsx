"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Page_header } from "@/features/shell/page_header";
import { Top_nav } from "@/features/shell/top_nav";
import type { today_item, today_view } from "@/features/tasks/today_view";
import { call_api } from "@/shared/api_client";
import { Icon } from "@/shared/icons";
import { Brand_link } from "@/shared/logo_mark";
import { Project_avatar } from "@/shared/project_avatar";
import { STATE_LABEL, type task_state } from "@/shared/task_state";

const POLL_MS = 8000;

const day_text = () => new Date().toLocaleDateString("en", { weekday: "long", day: "numeric", month: "long" });

function State_line({ state, text }: { state: task_state; text?: string }) {
  return (
    <span className={`state_line state_${state}`}>
      <i />
      <b>{text ?? STATE_LABEL[state]}</b>
    </span>
  );
}

function Item_row({ item, children }: { item: today_item; children?: React.ReactNode }) {
  return (
    <div className="today_row">
      <div className="today_main">
        <Link className="today_title row_link" href={`/projects/${item.project_id}`}>{item.title}</Link>
        <div className="today_sub">
          <State_line state={item.state} text={item.state === "stuck" ? item.phase : undefined} />
          <span className="c_quaternary">{item.project_name}</span>
          {item.source === "slack" && <span className="c_quaternary">Slack</span>}
          {item.due_at && item.state !== "needs" && <span className="c_quaternary">{item.due_at}</span>}
        </div>
        {item.state === "working" && item.progress > 0 && <div className="thin_bar"><i style={{ width: `${Math.round(item.progress * 100)}%` }} /></div>}
      </div>
      <div className="row_actions">{children}</div>
    </div>
  );
}

// Approve asks once, then does it. Same words as on the phone.
function Approve_button({ item, on_done }: { item: today_item; on_done: () => void }) {
  const [step, set_step] = useState<"idle" | "confirm" | "busy">("idle");
  const [error, set_error] = useState("");
  const run = async () => {
    set_step("busy");
    try {
      await call_api("/api/pr/merge", "POST", { project_id: item.project_id, task_id: item.id });
      on_done();
    } catch (failure) {
      set_error((failure as Error).message);
      set_step("idle");
    }
  };
  if (step === "confirm") {
    return (
      <>
        <button className="btn btn_green btn_sm" onClick={() => void run()}>Yes, approve</button>
        <button className="btn btn_tertiary btn_sm" onClick={() => set_step("idle")}>Not yet</button>
      </>
    );
  }
  return (
    <>
      {error && <span className="text_xs c_error" role="alert">{error}</span>}
      <button className={`btn btn_green btn_sm ${step === "busy" ? "loading" : ""}`} disabled={step === "busy"} onClick={() => set_step("confirm")}>Approve</button>
    </>
  );
}

function Needs_actions({ item, on_done }: { item: today_item; on_done: () => void }) {
  if (item.state === "ready") return <Approve_button item={item} on_done={on_done} />;
  if (item.state === "needs") return <Link className="btn btn_red btn_sm" href={`/projects/${item.project_id}?chat=${encodeURIComponent(item.id)}`}>Answer</Link>;
  return <Link className="btn btn_secondary btn_sm" href={`/projects/${item.project_id}`}>Look</Link>;
}

// A section that folds open and shut. Needs you and Today start open, earlier work starts folded.
function Section({ title, count, start_open = true, children }: { title: string; count: number; start_open?: boolean; children: React.ReactNode }) {
  const [open, set_open] = useState(start_open);
  return (
    <section className={`today_section ${open ? "open" : ""}`}>
      <button type="button" className="today_h" onClick={() => set_open((value) => !value)} aria-expanded={open}>
        <span>{title}<em>{count}</em></span>
        <Icon name="chev_down" />
      </button>
      {open && <div className="panel divide">{children}</div>}
    </section>
  );
}

export function Today_page() {
  const [view, set_view] = useState<today_view | null>(null);
  const [error, set_error] = useState("");

  const load = useCallback(() => {
    call_api<today_view>("/api/today").then((data) => { set_view(data); set_error(""); }).catch((failure) => set_error((failure as Error).message));
  }, []);

  useEffect(() => {
    load();
    const timer = setInterval(load, POLL_MS);
    return () => clearInterval(timer);
  }, [load]);

  const need = view?.needs.length ?? 0;
  const working = view ? view.today.filter((item) => item.state === "working").length + view.earlier.filter((item) => item.state === "working").length : 0;
  const todo = view ? view.today.filter((item) => item.state === "todo").length : 0;
  const parts = [
    { key: "done", n: view?.done_today ?? 0, label: "done" },
    { key: "working", n: working, label: "working" },
    { key: "needs", n: need, label: "waiting for you" },
    { key: "todo", n: todo, label: "to do" },
  ];
  const total = parts.reduce((sum, part) => sum + part.n, 0);
  const digits = String(need).padStart(2, "0");

  return (
    <>
      <Page_header title="Today" leading={<Brand_link />} actions={<Top_nav active="today" />} />
      <div className="content today">
        {error && <div className="notice notice_error" role="alert"><Icon name="alert" /><div className="m">{error}</div></div>}
        <div className="today_hero">
          <p className="today_date">{day_text()}</p>
          <p className="today_big" aria-label={`${need} things need you`}>
            <span className={digits[0] === "0" ? "zero" : ""}>{digits[0]}</span>
            <span>{digits[1]}</span>
          </p>
          <p className="today_lbl">{need === 1 ? "thing needs" : "things need"} you</p>
          {total > 0 && (
            <div className="today_bar_wrap">
              <div className="today_bar">{parts.filter((part) => part.n > 0).map((part) => <i key={part.key} className={`seg_${part.key}`} style={{ flex: part.n }} />)}</div>
              <div className="today_legend">{parts.map((part) => <span key={part.key}><i className={`seg_${part.key}`} />{part.n} {part.label}</span>)}</div>
            </div>
          )}
        </div>

        {!view && !error && <div className="panel_body" aria-busy="true"><div className="skel" /><div className="skel" style={{ width: "70%" }} /></div>}

        {view && need > 0 && (
          <Section title="Needs you" count={need}>
            {view.needs.map((item) => <Item_row key={item.id} item={item}><Needs_actions item={item} on_done={load} /></Item_row>)}
          </Section>
        )}

        {view && (
          <Section title="Today" count={view.today.length}>
            {view.today.length === 0 ? <div className="empty"><p>Nothing else planned today</p></div> : view.today.map((item) => <Item_row key={item.id} item={item} />)}
          </Section>
        )}

        {view && view.earlier.length > 0 && (
          <Section title="Still open from earlier" count={view.earlier.length} start_open={false}>
            {view.earlier.map((item) => <Item_row key={item.id} item={item} />)}
          </Section>
        )}

        {view && view.projects.length > 0 && (
          <section className="today_section">
            <h2 className="today_h">Projects<span>{view.projects.length}</span></h2>
            <div className="today_projects">
              {view.projects.map((project) => (
                <Link key={project.id} className="today_project" href={`/projects/${project.id}`}>
                  <Project_avatar name={project.name} logo={project.logo} size={36} />
                  <b>{project.name}</b>
                  <span className="today_project_sub">
                    {project.needs > 0 ? <State_line state="needs" text={project.needs === 1 ? "1 needs you" : `${project.needs} need you`} /> : <State_line state="ready" text="All good" />}
                    <span className="c_quaternary">{project.working} working</span>
                  </span>
                </Link>
              ))}
            </div>
          </section>
        )}
      </div>
    </>
  );
}
