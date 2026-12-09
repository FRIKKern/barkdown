<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/brand/wordmark-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="docs/images/brand/wordmark-light.svg">
    <img src="docs/images/brand/wordmark-light.svg" width="500" alt="Barkdown, a Barkpark project">
  </picture>
</h1>

**Barkdown is a desktop app for notes, agent chat and browsing.** Use it as a local notebook or work with Claude Code or Codex beside your notes and browser tabs.

**[Download Barkdown for Mac](https://frikkern.github.io/barkdown/)**. Signed and notarized builds for Apple silicon and Intel.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/brand/milestones-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/images/brand/milestones-light.svg">
  <img src="docs/images/brand/milestones-light.svg" width="760" alt="Barkdown milestones. Profiles are accepted. Paper notes and the agent browser are in progress. Recovery and portability are next, cloud sync is upcoming, and installation is blocked.">
</picture>

1. **Write in Paper.** On Mac, edit a note yourself or ask an agent to revise it, with Undo for agent edits. [See the notebook demo](#the-notebook-in-use).
2. **Keep each chat’s work together.** Reopen a conversation with its own tabs and working folder. [See the workspace](#how-it-fits-together).
3. **Keep notes local.** The Mac app carries Barkpark, so Paper works offline. [Read the release guide](docs/RELEASE.md).

## How it fits together

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/brand/architecture-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/images/brand/architecture-light.svg">
  <img src="docs/images/brand/architecture-light.svg" width="880" alt="Barkdown’s file tree sits beside agent chat and work tabs for Paper and browsing. Claude Code or Codex runs agent sessions, and the carried Barkpark runtime backs Paper and local note storage.">
</picture>

## News

<!-- news:start -->
**Tuesday 8 December.** 12 pull requests merged in Barkdown. Open Papers can recover after a connection change, and Markdown imports keep nested lists when text starts on a new line. The green Mac nightly includes these fixes. [The full day](docs/news/2026-12-08.md)
- **Papers and Markdown:** Paper tabs without unsaved work can reload from a matching library. Markdown imports keep nested list text, and agent-created notes drop a matching opening H1. ([#192](https://github.com/FRIKKern/barkdown/pull/192), [#188](https://github.com/FRIKKern/barkdown/pull/188), [#190](https://github.com/FRIKKern/barkdown/pull/190))
- **Downloads and validation:** Find the Mac download in the README and get stricter checks for release inputs, package contents and diagnostic redaction. ([#193](https://github.com/FRIKKern/barkdown/pull/193), [#196](https://github.com/FRIKKern/barkdown/pull/196), [#199](https://github.com/FRIKKern/barkdown/pull/199))

**Monday 7 December.** Six pull requests merged in Barkdown. The 7 December Mac nightly included the status screenshot refresh. The 8 December Mac nightly includes all five later Monday merges and all 12 Tuesday merges, with builds for Apple silicon and Intel. [The full day](docs/news/2026-12-07.md)
- **Pages:** Pick up and move a page with the keyboard or drag its grip at phone width. ([#187](https://github.com/FRIKKern/barkdown/pull/187))
- **Library and imports:** Repair a verified macOS library and retry a refused Markdown import once. ([#176](https://github.com/FRIKKern/barkdown/pull/176), [#186](https://github.com/FRIKKern/barkdown/pull/186))
- **Startup and verification:** Retry a slow shell probe, refresh macOS visual evidence, and add the project favicon. ([#191](https://github.com/FRIKKern/barkdown/pull/191), [#185](https://github.com/FRIKKern/barkdown/pull/185), [#189](https://github.com/FRIKKern/barkdown/pull/189))
<!-- news:end -->

## Where we are

- **Mac.** Signed, notarized [nightlies](https://github.com/FRIKKern/barkdown/releases) are available for Apple silicon and Intel. The release workflow rehearses installation, reinstall, rollback and updates on both. [Release guide](docs/RELEASE.md).
- **Windows.** The merged source supports isolated profiles, Paper, guarded agent Undo, per-chat work tabs, browser tools and a PowerShell terminal. An unsigned engineering build passed note saving, search, restart and recovery after a forced exit on the tested Windows 11 machine. An unsigned installer has been built. Clean-machine installation and public distribution are still ahead. [Engineering checkpoint](https://github.com/FRIKKern/barkdown/pull/76) · [Source results](docs/cycles/evidence/C097/README.md) · [Package results](docs/cycles/evidence/C098/pty-package-review.md) · [Installer PR #79](https://github.com/FRIKKern/barkdown/pull/79).
- **Still being built.** Safe media cleanup, migration of real libraries, Mac-to-Windows transfer and optional sync. Barkpark’s server-side deletion change is deployed. Private tests preserve media across interruptions and block release while a document still holds it. The server still reports an unavailable renderer as 404. The safeguards need wider testing and an adoption decision. [Server deletion](docs/cycles/C105-server-delete-transaction.md) · [Windows media recovery](docs/cycles/C108-windows-media-custody.md) · [Combined tests](docs/cycles/evidence/C108/guard-compose-01/README.md) · [Held-asset refusal](docs/cycles/evidence/C108/guard-held-01/README.md) · [HTTP trace](docs/cycles/evidence/C108/controller-return-01/README.md) · [Workspace checks](docs/cycles/evidence/C108/controller-scope-01/README.md) · [Project checks](docs/cycles/evidence/C108/controller-project-01/README.md) · [Ordinary-mode checks](docs/cycles/evidence/C108/project-ordinary-01/README.md).

**Migration estimate (reviewed October 16, 2026).** About 75% of the estimated effort across six migration checkpoints. The range is 30–90%, with low confidence given the work left on real libraries and media recovery. [Effort basis and scenarios](docs/PLAN.md#migration-effort-estimate).

[Current work](docs/NEXT-AGENT.md) · [Plan](docs/PLAN.md) · [Verified results](docs/VALIDATION.md) · [Screenshots and recordings](docs/visual/README.md)

[![Barkdown roadmap: profiles accepted, Paper migration in progress, recovery and portability rehearsed on Mac and Windows, optional sync and installation, and the agent's browser now building.](docs/images/roadmap.svg)](docs/ROADMAP.md)

## The notebook in use

![A working notebook with a checklist, table and callout: an agent rewrites the opening, Undo restores it, and a person checks a task, edits a cell and finds a note.](docs/visual/agent-notes/runs/2026-11-19T10-34-17-290Z-notebook/readme-notebook.gif)

The recording uses the real app and scripted agent responses. The still shows live Paper beside a labeled sample conversation in an isolated local library. [Recording details](docs/visual/agent-notes/README.md#readme-demo) · [Capture provenance](docs/images/status/manifest.json).

<details>
<summary>Still view</summary>

![Barkdown: a conversation beside a Paper document in dark mode.](docs/images/status/paper-dark.fe94c8a8.png)

</details>

## Run from source

Use Node 22.13.1 or later, npm 11 and a desktop session on macOS or Windows.

```sh
git clone https://github.com/FRIKKern/barkdown.git
cd barkdown
npm ci
npm --prefix app ci
cd app
npx install-electron --no
cd ..
npm run doctor
npm run desktop
```

On Apple silicon, the first check or launch downloads the pinned Barkpark runtime (about 150 MB). A new profile can then open its local library without a separate Elixir or PostgreSQL install. On Intel Macs and Windows, supply a local runtime for the runtime check. Windows source builds use a built Barkpark checkout selected in Settings for Paper editing. [Local Barkpark setup](docs/LOCAL-BARKPARK.md).

For agent chat, use your Claude Code or Codex login, or configure an API key in Settings.

[Contributing](CONTRIBUTING.md) · [Agent instructions](AGENTS.md) · [Docs](docs/README.md) · [Third-party notices](THIRD-PARTY.md)

## Dreams for Barkdown

We want folders for notes, spreadsheets and media, with optional sync and a say in who can access each file, folder or workspace. You should be able to invite people and agents into a conversation, share a browser session and follow the pages and files an agent uses as it works.

We want to keep the notebook usable offline as we add collaboration, and make it easy to publish to a server you own.

## Barkpark ecosystem

[barkpark](https://github.com/FRIKKern/barkpark) · [agility-editor](https://github.com/FRIKKern/agility-editor) · [portable-doc](https://github.com/FRIKKern/portable-doc) · [barkpark-studio](https://github.com/FRIKKern/barkpark-studio) · [fluid-editor](https://github.com/FRIKKern/fluid-editor) · [barkever](https://github.com/FRIKKern/barkever) · [barkbot](https://github.com/FRIKKern/barkbot) · [barkdown](https://github.com/FRIKKern/barkdown) · [minmacs](https://github.com/FRIKKern/minmacs) · [barkpark-supervision](https://github.com/FRIKKern/barkpark-supervision) (private)

Wordmark and milestone art by the Barkpark brand kit, with knitted lettering and the rose stitch.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/brand/park-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/images/brand/park-light.svg">
  <img src="docs/images/brand/park-light.svg" width="768" alt="Pixel art of a walker and a llama passing stone terraces beneath the Andes.">
</picture>

Barkdown’s Cultural World Park draws on the terraces of Cusco, Peru, and the Inca Chakana.
