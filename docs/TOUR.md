# The tour

A short tour walks a new person through the real app. A card opens each page, dims it and highlights the part it is about.

![The tour on the Connect GitHub step](media/tour-github.png)

## When it opens

- By itself once, after someone creates their first workspace or joins one from an invitation. People who already have a workspace never get it unasked.
- Any time from **Take the tour**: in the workspace menu, in the sidebar of the Workspaces and Profile pages, or in the command palette (Ctrl+K). Without a workspace it asks you to create one first.

Skipping or finishing it goes back to the page it started from. Enter or the right arrow goes on, the left arrow goes back and Escape skips.

## What it shows

1. **Workspace**: the menu to switch or create one.
2. **Git and AI**: Connect with GitHub, connect Claude Code, Codex or Antigravity, choose which goes first, and link the project's repository.
3. **The first task**: write it, move it to In Progress to start an agent, watch it in Automations, then review and merge.
4. **The rest**: Inbox, Issues, Roadmap, Documents, Workflows, AI usage and Settings.

![Connecting AI agents](media/tour-ai.png)

![Linking a repository in the project settings](media/tour-repository.png)

![Reviewing finished work](media/tour-review.png)

Steps that don't apply are left out: agent steps for people who can't run agents, project steps when there is no project, and AI usage when there is none to show. On a phone the sidebar is hidden, so those cards are centred.

## Changing it

The steps are in `apps/web/src/components/tour/steps.ts`. Each one has a page to open and the names to highlight, which are `data-tour` attributes in the app. If you rename or move something the tour points at, update its step. A step whose target is missing still works, with its card in the middle.
