# Phone app: UX and scaling plan

## What the dashboard does well (and the app copies)
1. **Three levels, one idea each.** Projects list, then one project, then one task. Nothing from a lower level leaks upward.
2. **The projects list is calm.** One row per project: logo, name, description, source tags, edit, delete, "New project". No filters.
3. **A project opens on its tasks.** A small metric strip, then one row per task. Filters are secondary.
4. **Colour carries meaning.** Status colours are fixed (In progress sky, Blocked orange, Completed mint). Black chrome, flat, rounded.
5. **Claude's state is visible.** The Working filter and the "needs your input" state are the best part of the web app, so the phone puts them first.

## What is wrong with the app today
- It opens on a task list with about 12 controls: project pills, source pills, sub-project pills, four metric blocks, status pills, date pills, two switches. None is explained.
- It has no projects list at all, so no create, edit or delete.
- It loads every task of every project in one request, every 4 seconds.
- The task sheet shows every action at once.

## New structure
| Screen | Content |
|---|---|
| **Projects** (home) | Project rows like the dashboard, each with a live chip ("2 working", "1 needs you"). New project, edit, delete. |
| **Project** | Header with back, logo and name. A "Needs you" strip when Claude is waiting. Search. Four tabs: **Mine, Working, Due soon, Done**. One **Filters** button (source, sub-project, date, unassigned) that shows a count when active. |
| **Task** | Title, status, one primary button that depends on state (Create PR, Chat, Open PR, Merge), everything else under "More". |
| **Working** (tab) | Every task Claude is on, across all projects, needs-you first. |
| **Activity** (tab) | Events. |
| **Chat** | Per task, with a mic and read-aloud. |

Rule: nothing needs explaining. Default view answers "what should I do now"; filters only narrow it.

## Voice
- **Speak instead of type:** a mic button in the chat box and in search, on the phone (Android speech recognition) and the dashboard (browser speech recognition).
- **Hear Claude:** a speaker button on Claude's messages, and a "Read aloud" switch for new replies, on the phone and the dashboard.

## Scaling (50 projects, very large task lists)
The phone never holds a whole project. It holds one page.
1. **Projects endpoint returns counts only** (per project: total, mine, working, needs you). A few hundred bytes per project.
2. **Tasks endpoint is paged and filtered on the computer:** `limit` (default 30), `cursor`, `tab`, `source`, `sub`, `date`, `q`, `unassigned`. The phone gets compact rows (no summaries).
3. **Detail on demand:** summary, history and PR detail load when a task is opened.
4. **Cached on the computer:** each project's merged task view is built once and reused for a few seconds, so many phone requests do not re-read and re-sort files.
5. **Unchanged means nothing sent:** every response carries a version; asking again with it returns `{unchanged:true}`. Polling an idle screen costs a few bytes.
6. **Lazy on the phone:** lists load the next page as you scroll; only the open project polls; polling pauses when the app is in the background (the notification service covers that with the events long poll).
7. **Search is on the computer**, not by downloading everything.

Honest limit: the computer stores each source's tasks in one JSON file per project. The phone side now scales; the storage side is comfortable to roughly a few hundred thousand tasks per project, and past that the next step would be moving that file to SQLite.
