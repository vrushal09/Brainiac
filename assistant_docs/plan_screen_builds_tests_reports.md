# Plan: PC screen, build settings, test rules, and a better report

Four pieces. They share one idea: **everything you can do on the dashboard for a project, you can do from the phone, with voice instead of typing.**

## What exists today (so the plan builds on it, not around it)
| Thing | Today |
|---|---|
| Build settings | Per project on the dashboard: guide text, setup commands, services, port, and "suggest with Claude". Not in the phone app. |
| Tests | The server detects every test suite in the repo (npm, pytest, go, cargo, dotnet, maven, gradle) and runs them all before a commit. On failure Claude gets fix rounds, then asks you (fix, open anyway, or stop). You cannot add your own rules. |
| Report | Built this week: issue, assigned to, timeline, how it was solved, what is remaining, test lines, files, See build. Dashboard and phone. |
| See build | Runs the PR on the PC, opens it in the phone browser through a tunnel. |
| Slack | Connected with the `search:read` scope only, so it can read but not post. |
| Email | No mail setup anywhere. |
| PC screen | `assistant_extra/screen_agent.ps1` is written (screen capture and mouse/keyboard in one process). It is **not wired up and not tested yet**. |

## 1. Test rules (do this first: it changes what Claude does)

**Per-project "Tests" settings**, on the dashboard and the phone, with a box you can type in or talk into:
- **Rules, in plain words** (voice or text). Example: "Always test the login flow. Every new function gets a unit test. Never skip the payment tests." Claude gets these in its instructions.
- **Commands that must pass** (optional list). Example: `npm run lint`, `npm run test:e2e`. They run with the auto-detected suites.
- **Gate:** *Block* (nothing is committed, pushed or raised until every check passes; after Claude's fix rounds it asks you) or *Warn* (today's behaviour).
- **Write tests for new work:** on or off. On means Claude must add test files for what it builds and run them.

**How it works**
1. `project.tests = { rules, commands[], gate, require_new_tests }`, validated like build settings.
2. The PR prompt gets the rules and the "add tests" instruction. The follow-up (rework) prompt gets them too.
3. Before every commit, push and PR (first PR and every rework push): run the detected suites plus your commands. Any failure goes back to Claude for fix rounds, then to you. With *Block* nothing is pushed on red.
4. **Counting tests.** After the change, compare against the base branch:
   - *Created:* new test cases found in the diff of test files (`test(`, `it(`, `def test_`, `func Test`, `#[test]`, `[Fact]`), plus the files they are in.
   - *Passed / failed / skipped:* parsed from each suite's own summary line (the runner already captures it), per suite.
5. Saved on the job as `report.tests = { created, files[], passed, failed, skipped, suites[] }` so the report can show it.

**Phone:** Project menu, Tests. One screen: a big text box with a mic button, the commands list, the gate switch, the "write tests" switch.

## 2. Build settings in the phone app
- Same fields as the dashboard (guide, setup, services, port) on one screen under Project menu, Build settings, with a mic for the guide.
- **"Suggest with Claude"** button (the dashboard already has the prompt). It fills the fields; you review and save.
- New phone API actions: `build_get`, `build_save`, `build_suggest`, reusing the dashboard's validation.
- Shown in the report next to See build: "Built with: npm ci, npm run build".

## 3. Report: minimal, downloadable, mailable, Slack-able
**Minimal layout** (phone and dashboard):
- Header: task, status, one line of result ("PR ready, 14 of 14 tests pass, 6 new").
- Four tiles: **Tests created, Passed, Failed, Files changed.**
- **See build** (big button).
- Everything else folded under small headings you tap open: The issue, Assigned to, Timeline, How it was solved, Remaining, Tests by suite, Files.

**Export**
- **Download:** one generated file per report. Markdown (readable anywhere) and HTML (opens in any browser, prints to PDF). On the phone it opens the share sheet.
- **Email:** the phone opens your own mail app with the report as the body (no mail account to set up, sent from your address). A later option is SMTP on the PC for one-tap send.
- **Slack:** post to a channel through a **Slack incoming webhook** you paste once per project (simplest, no re-login). The alternative is adding the `chat:write` scope and reconnecting Slack, which also lets it reply in the original thread. I recommend the webhook first.
- Nothing is sent without a tap, and the message shows exactly what will be posted.

## 4. PC screen in the app (for builds and everything else)
**Parts**
- `screen_agent.ps1` on the PC: captures the primary screen as JPEG (changed frames only) and, if started with control, moves the mouse, clicks, scrolls and types.
- Web app route streams frames to the phone through the existing tunnel; separate calls start, stop and send input.
- Phone screen "PC screen": the live picture, tap = click, long-press = right click, double-tap = double click, drag = scroll, keyboard and special-key row, a mic that types what you say.
- Entry points: a button in the app's top bar, and on the Report next to See build.

**Safety (this gives control of the PC, so it is strict)**
1. Off by default. You start it from the app each time.
2. Starts **view only**. Control is a second, separate switch.
3. Ends by itself after 15 minutes; one tap on the phone extends it.
4. A toast appears on the PC the moment a session starts.
5. Every request needs the phone token; wrong tries are already rate-limited.
6. Input is rate-limited, and the agent exits as soon as the session ends.
7. It cannot type into Windows secure screens (UAC, lock screen), by design.

**Honest limits:** frame-based streaming gives roughly 5 to 8 frames per second, fine for checking a build, not for video. Primary monitor only at first. There is no sound.

## Build order
1. **Test rules and counting** (server, dashboard, phone). Biggest effect, needed by the report.
2. **Report v2** (minimal layout, test tiles, download).
3. **Email and Slack send.**
4. **Build settings in the app.**
5. **PC screen** (last, because it needs the most care and the most testing).

## Risks
- Counting new tests by reading the diff is a heuristic. It is right for the common frameworks and will be labelled "detected", not exact.
- "Block" can leave a rework waiting if a test was already failing before Claude touched anything; the gate message names which tests failed, and you can still choose Open anyway.
- The Android build is fragile on this PC (C: nearly full). It builds today only because Gradle now uses a cache on D:.
- The phone has dropped off USB several times; installing needs it replugged and unlocked.

## Where things are right now
The phone build with typing dots, auto status and the Report button is built but **not installed** because the phone is showing offline over USB. The PC side of those (auto status, report data) is built into the web app but not live until the server restarts.
