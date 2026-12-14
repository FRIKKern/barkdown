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
**Sunday 13 December.** 25 pull requests merged in Barkdown, and two merge trains brought 24 reviewed changes to main. Across the app, places that showed a raw error or nothing at all now say why and offer Try again: the file explorer, the website tab, the account badge, backlinks, Quick open and the @ picker. Dialogs, work tabs, the chat list, the terminal and the chat transcript now work from the keyboard and with a screen reader, and a profile switch can no longer reload over unsaved typing. All of it is in Sunday’s nightly, 0.6.0-nightly.20261213.1. [The full day](docs/news/2026-12-13.md)
- **Errors that say why:** See why a folder, page, search, save or delete failed, press Try again, and never be told something landed when Barkdown cannot know. ([#247](https://github.com/FRIKKern/barkdown/pull/247), [#248](https://github.com/FRIKKern/barkdown/pull/248), [#256](https://github.com/FRIKKern/barkdown/pull/256), [#257](https://github.com/FRIKKern/barkdown/pull/257), [#259](https://github.com/FRIKKern/barkdown/pull/259), [#262](https://github.com/FRIKKern/barkdown/pull/262), [#246](https://github.com/FRIKKern/barkdown/pull/246), [#249](https://github.com/FRIKKern/barkdown/pull/249), [#261](https://github.com/FRIKKern/barkdown/pull/261), [#241](https://github.com/FRIKKern/barkdown/pull/241))
- **Keyboard and screen readers:** Cross the work tabs in one Tab stop, close dialogs back to where you were, and hear toasts, chat replies, goal changes and terminal copies. ([#243](https://github.com/FRIKKern/barkdown/pull/243), [#254](https://github.com/FRIKKern/barkdown/pull/254), [#245](https://github.com/FRIKKern/barkdown/pull/245), [#252](https://github.com/FRIKKern/barkdown/pull/252), [#251](https://github.com/FRIKKern/barkdown/pull/251), [#255](https://github.com/FRIKKern/barkdown/pull/255), [#271](https://github.com/FRIKKern/barkdown/pull/271))
- **Profile switch, trains and tests:** Switch profiles without losing typed text, add a test without editing a shared line, and read Saturday’s recap. ([#263](https://github.com/FRIKKern/barkdown/pull/263), [#265](https://github.com/FRIKKern/barkdown/pull/265), [#267](https://github.com/FRIKKern/barkdown/pull/267), [#244](https://github.com/FRIKKern/barkdown/pull/244), [#260](https://github.com/FRIKKern/barkdown/pull/260), [#270](https://github.com/FRIKKern/barkdown/pull/270), [#269](https://github.com/FRIKKern/barkdown/pull/269), [#273](https://github.com/FRIKKern/barkdown/pull/273))

**Saturday 12 December.** 18 pull requests merged in Barkdown, and its first merge train carried nine reviewed changes at once. Cloud sync grew up: a profile moved to another computer keeps its sync and asks only for the token, a cloud edit now reaches Pages and the open Paper, a note removed elsewhere shows as removed with unsaved words kept, and pictures cross between computers. The Pages sidebar and Quick open now work from the keyboard and with a screen reader. Only the moved-profile change is in a build, Saturday’s nightly; the rest is merged, not yet in a build. [The full day](docs/news/2026-12-12.md)
- **Cloud sync:** Move a profile to another computer and keep syncing with only the token, see cloud edits and removals in Pages and the open Paper, and have pictures show on the other computer. ([#229](https://github.com/FRIKKern/barkdown/pull/229), [#224](https://github.com/FRIKKern/barkdown/pull/224), [#225](https://github.com/FRIKKern/barkdown/pull/225), [#231](https://github.com/FRIKKern/barkdown/pull/231), [#232](https://github.com/FRIKKern/barkdown/pull/232))
- **Keyboard and screen readers:** Open sub-pages and the page menu in the Pages sidebar by keys, and hear Quick open’s chosen row and result count. ([#237](https://github.com/FRIKKern/barkdown/pull/237), [#233](https://github.com/FRIKKern/barkdown/pull/233), [#250](https://github.com/FRIKKern/barkdown/pull/250))
- **Tests, captures and CI:** Make the status pictures without ImageMagick, keep capture frames still, pass tests on a stock Mac, install with strict peers, and run macOS on PRs only for trains or a macos label. ([#227](https://github.com/FRIKKern/barkdown/pull/227), [#228](https://github.com/FRIKKern/barkdown/pull/228), [#239](https://github.com/FRIKKern/barkdown/pull/239), [#235](https://github.com/FRIKKern/barkdown/pull/235), [#242](https://github.com/FRIKKern/barkdown/pull/242), [#236](https://github.com/FRIKKern/barkdown/pull/236), [#240](https://github.com/FRIKKern/barkdown/pull/240), [#264](https://github.com/FRIKKern/barkdown/pull/264), [#226](https://github.com/FRIKKern/barkdown/pull/226), [#230](https://github.com/FRIKKern/barkdown/pull/230))
<!-- news:end -->

## Where we are

- **Mac.** Signed, notarized [nightlies](https://github.com/FRIKKern/barkdown/releases) are available for Apple silicon and Intel; the newest on 14 December 2026 is [v0.6.0-nightly.20261214.1](https://github.com/FRIKKern/barkdown/releases/tag/v0.6.0-nightly.20261214.1). The release workflow rehearses installation, reinstall, failed-upgrade rollback and signed updates on both. No stable release yet. [Release guide](docs/RELEASE.md).
- **Windows.** The merged source supports isolated profiles, Paper, guarded agent Undo, per-chat work tabs, browser tools and a PowerShell terminal. An unsigned engineering build passed note saving, search, restart and recovery after a forced exit on the tested Windows 11 machine. An unsigned installer has been built. Windows installation is blocked on a signing identity and a clean-machine test; this does not affect the Mac nightlies. [Engineering checkpoint](https://github.com/FRIKKern/barkdown/pull/76) · [Source results](docs/cycles/evidence/C097/README.md) · [Package results](docs/cycles/evidence/C098/pty-package-review.md) · [Installer PR #79](https://github.com/FRIKKern/barkdown/pull/79).
- **Cloud sync.** Two-way sync with a Barkpark cloud is merged ([#7](https://github.com/FRIKKern/barkdown/issues/7), closed 11 December): offline edits, conflicts with both versions kept, removals, moved profiles and pictures. CI tests it against two local Barkpark runtimes; proof on two real devices is still to record. [Roadmap rows](docs/ROADMAP.md#cloud-sync--merged-not-accepted).
- **Still being built.** Safe media cleanup, migration of real libraries, Mac-to-Windows transfer and two-device sync acceptance. Barkpark’s server-side deletion change is deployed. Private tests preserve media across interruptions and block release while a document still holds it. The server still reports an unavailable renderer as 404. The safeguards need wider testing and an adoption decision. [Server deletion](docs/cycles/C105-server-delete-transaction.md) · [Windows media recovery](docs/cycles/C108-windows-media-custody.md) · [Combined tests](docs/cycles/evidence/C108/guard-compose-01/README.md) · [Held-asset refusal](docs/cycles/evidence/C108/guard-held-01/README.md) · [HTTP trace](docs/cycles/evidence/C108/controller-return-01/README.md) · [Workspace checks](docs/cycles/evidence/C108/controller-scope-01/README.md) · [Project checks](docs/cycles/evidence/C108/controller-project-01/README.md) · [Ordinary-mode checks](docs/cycles/evidence/C108/project-ordinary-01/README.md).

**Status by checkpoint (reviewed 14 December 2026).**

| Checkpoint | State |
|---|---|
| Profiles | Accepted for the Windows source prototype. |
| Paper notes | Create, edit, search, agent Undo, deleted-note recovery and original history demonstrated. Migration: 3 of 6 checkpoints demonstrated, 3 in progress; no real library has switched. |
| Recovery & portability | Export, import and draft recovery demonstrated on Mac and Windows; transfer between real machines unverified. |
| Cloud sync | Merged and tested in CI; two-device acceptance (A4) still to record. |
| Mac distribution | Signed, notarized nightlies for Apple silicon and Intel, newest v0.6.0-nightly.20261214.1. |
| Windows installer | Blocked: signing identity and a clean-machine test. |
| The agent’s browser | In progress: 8 of 8 automated bench tasks pass; the owner’s desktop comparison and a day without Chrome remain. |

The effort percentage in the plan was last reviewed in the autumn and is not restated here. [Effort basis and scenarios](docs/PLAN.md#migration-effort-estimate) · [Roadmap](docs/ROADMAP.md).

[Current work](docs/NEXT-AGENT.md) · [Plan](docs/PLAN.md) · [Verified results](docs/VALIDATION.md) · [Screenshots and recordings](docs/visual/README.md)

[![Barkdown roadmap: profiles accepted, Paper migration in progress, recovery and portability rehearsed on Mac and Windows, cloud sync merged but not yet accepted, signed Mac nightlies out, the Windows installer blocked, and the agent's browser now building.](docs/images/roadmap.svg)](docs/ROADMAP.md)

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
