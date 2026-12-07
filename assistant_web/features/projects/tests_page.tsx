"use client";

import { useState } from "react";
import { Page_header } from "@/features/shell/page_header";
import { Project_header } from "@/features/projects/project_header";
import { use_project } from "@/features/projects/use_project";
import { call_api } from "@/shared/api_client";
import { Icon } from "@/shared/icons";
import type { project, test_settings } from "@/shared/types";
import { Voice_button } from "@/shared/voice_button";

const to_lines = (text: string) => text.split("\n").map((line) => line.trim()).filter(Boolean);
type with_hint = project & { slack_webhook_info?: { set: boolean; hint: string } };

// What must pass before anything is committed, pushed or raised, what Claude must test, and where reports can be posted.
export function Tests_page() {
  const { item, upsert } = use_project();
  if (!item) return <Page_header title="Project not found" />;
  return <Tests_form key={item.id} item={item as with_hint} on_saved={upsert} />;
}

function Tests_form({ item, on_saved }: { item: with_hint; on_saved: (item: project) => void }) {
  const [rules, set_rules] = useState(item.tests?.rules ?? "");
  const [commands, set_commands] = useState(item.tests?.commands.join("\n") ?? "");
  const [gate, set_gate] = useState<test_settings["gate"]>(item.tests?.gate ?? "block");
  const [require_new, set_require_new] = useState(item.tests?.require_new_tests ?? true);
  const [busy, set_busy] = useState("");
  const [error, set_error] = useState("");
  const [notice, set_notice] = useState("");

  const run = async (kind: string, work: () => Promise<void>) => {
    set_busy(kind);
    set_error("");
    set_notice("");
    try {
      await work();
    } catch (failure) {
      set_error((failure as Error).message);
    } finally {
      set_busy("");
    }
  };

  const save = () =>
    run("tests", async () => {
      const tests: test_settings = { rules, commands: to_lines(commands), gate, require_new_tests: require_new };
      on_saved(await call_api<project>(`/api/projects?id=${item.id}`, "PATCH", { tests }));
      set_notice("Saved. The next pull request, and the next rework on one, follow these.");
    });

  return (
    <>
      <Project_header item={item} section="Tests and reports" />
      <div className="content">
        <form className="stack" style={{ gap: 20, maxWidth: 760 }} onSubmit={(event) => { event.preventDefault(); void save(); }}>
          <p className="text_sm c_secondary">Claude follows these on every pull request and every rework. Tests it finds in the project are always run.</p>

          <div className="field">
            <label htmlFor="test_rules">Test rules, in your own words</label>
            <div className="input_wrap">
              <textarea id="test_rules" className="el" rows={5} value={rules} placeholder="For example: always test the login flow. Every new function gets a unit test. Never skip the payment tests." onChange={(event) => set_rules(event.target.value)} />
            </div>
            <Voice_button on_text={(spoken) => set_rules((current) => `${current.trim()}${current.trim() ? " " : ""}${spoken}`)} label="Speak the test rules" />
          </div>

          <div className="field">
            <label htmlFor="test_commands">Checks that must pass <span className="c_quaternary">(optional)</span></label>
            <div className="input_wrap">
              <textarea id="test_commands" className="el" rows={3} value={commands} placeholder={"npm run lint\nnpm run test:e2e"} onChange={(event) => set_commands(event.target.value)} />
            </div>
            <p className="text_xs c_tertiary">One command per line, run from the repository root together with the tests found in the project. Each must finish with no error.</p>
          </div>

          <div className="field">
            <label>When a check fails</label>
            <div className="pills" role="radiogroup" aria-label="When a check fails">
              <button type="button" className="pill" role="radio" aria-checked={gate === "block"} aria-selected={gate === "block"} onClick={() => set_gate("block")}>Block: nothing is pushed</button>
              <button type="button" className="pill" role="radio" aria-checked={gate === "warn"} aria-selected={gate === "warn"} onClick={() => set_gate("warn")}>Warn: I can open it anyway</button>
            </div>
            <p className="text_xs c_tertiary">Block means no commit, push or pull request until every check passes. Claude first gets two rounds to fix failures, then asks you.</p>
          </div>

          <label className="switch_label">
            <input type="checkbox" checked={require_new} onChange={(event) => set_require_new(event.target.checked)} />
            Claude writes tests for what it builds
          </label>

          {error && <div className="notice notice_error" role="alert"><Icon name="alert" /><div className="m">{error}</div></div>}
          {notice && <p className="text_xs c_tertiary" role="status">{notice}</p>}
          <div className="row"><button type="submit" className={`btn btn_primary btn_sm ${busy === "tests" ? "loading" : ""}`} disabled={Boolean(busy)}>Save</button></div>
        </form>
      </div>
    </>
  );
}
