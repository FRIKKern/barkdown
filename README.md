<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/brand/wordmark-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="docs/images/brand/wordmark-light.svg">
    <img src="docs/images/brand/wordmark-light.svg" width="500" alt="Barkdown, a Barkpark project">
  </picture>
</h1>

**Barkdown brings notes and agents together in one desktop workspace.** Write offline in Barkpark’s Paper editor, or ask an agent to turn your checklist into a summary right in the note.

<p align="center">
  <a href="docs/ROADMAP.md">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="docs/images/brand/milestones-dark.svg">
      <source media="(prefers-color-scheme: light)" srcset="docs/images/brand/milestones-light.svg">
      <img src="docs/images/brand/milestones-light.svg" width="830" alt="Signed Mac nightlies, an unsigned Windows installer, agent edits in Paper, recovery rehearsals, and sync and browser testing.">
    </picture>
  </a>
</p>

### Three things matter most

1. **[Keep writing offline.](docs/visual/paper-notes/README.md)** Create a note, close the app and find it again on your Mac.
2. **[See what changed.](#the-notebook-in-use)** The agent edits the open note. Undo checks the revision so it won’t overwrite newer work.
3. **[Pick up a conversation.](docs/visual/workspace/README.md)** Each chat remembers its own tabs, draft and working folder.

<p align="center">
  <a href="docs/images/hero.svg">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="docs/images/brand/hero-dark.svg">
      <source media="(prefers-color-scheme: light)" srcset="docs/images/brand/hero-light.svg">
      <img src="docs/images/brand/hero-light.svg" width="830" alt="Pages in the left sidebar, BarkBot chat in the center and Q4 Launch Notes on the right. BarkBot adds a summary to the note. Three of four tasks are done. Mia still needs to approve the launch email. Undo is available in chat.">
    </picture>
  </a>
</p>

*BarkBot illustrates the edit. In the app, you [choose your own agent](app/README.md#providers).*

## Run it

**[Download the Mac nightly](https://frikkern.github.io/barkdown/)** for Apple silicon or Intel. Open **New page** to write locally. You only need an agent login or API key for chat.

To run from a clone on Apple silicon, use Node.js 22.13.1 or later and npm 11. The first check downloads the local Barkpark runtime once per version (about 150 MB).

```sh
npm ci
npm --prefix app ci
(cd app && npx install-electron --no)
npm run doctor
npm run desktop
```

[Other source setups](docs/LOCAL-BARKPARK.md) · [Development and tests](CONTRIBUTING.md)

## Where we are

| Area | What you can use | What remains |
| --- | --- | --- |
| [Mac](docs/RELEASE.md) | Signed, notarized nightlies for both architectures | A stable release |
| [Windows](docs/cycles/evidence/C098/pty-package-review.md) | The source app and a tested engineering build | [Installer signing and a clean-machine test](docs/ROADMAP.md#windows-installer--blocked) |
| [Notes](docs/ROADMAP.md#inside-migration) | Paper editing, search, [deleted-note recovery](docs/visual/paper-deletions/README.md) and agent Undo | Moving a real library to Paper and proving rollback |
| [Transfer](docs/ROADMAP.md) | Profile export and import rehearsed on Mac and Windows | A transfer between the two machines |
| [Optional sync](docs/ROADMAP.md#cloud-sync--merged-not-accepted) | Two local servers exchange edits, pictures and removals in tests | Repeating the journey on two devices |

The [migration estimate](docs/PLAN.md#migration-effort-estimate) from 7 October 2026 was about 75% of the effort, with low confidence and a 30–90% range. A real library rollback is the biggest uncertainty.

## The notebook in use

<details>
<summary>Watch a Paper edit and Undo in the desktop app</summary>

![An agent revises the opening, Undo restores it, and the writer checks a task, edits a table and finds a note.](docs/visual/agent-notes/runs/2026-11-19T10-34-17-290Z-notebook/readme-notebook.gif)

The [recording](docs/visual/agent-notes/README.md#readme-demo) uses scripted agent responses. The [still](docs/images/status/manifest.json) shows live Paper and a sample conversation in an isolated library.

![A sample chat beside a live Paper note with a checklist and a table.](docs/images/status/paper-dark.fe94c8a8.png)

</details>

## How we build it

Barkdown runs in Electron. Each profile has its own library, and Barkpark handles document revisions and local storage. [Design decisions](docs/DESIGN-DECISIONS.md) · [Architecture](docs/ARCHITECTURE.md) · [Tested journeys](docs/VALIDATION.md)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/brand/architecture-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/images/brand/architecture-light.svg">
  <img src="docs/images/brand/architecture-light.svg" width="830" alt="Pages and recent chats sit beside agent chat and work tabs. The chosen agent runs the chat and local Barkpark stores Paper notes.">
</picture>

## News

<!-- news:start -->
**Monday 14 December.** At 760 pixels wide or less, the open sidebar now ends above error messages so Try again stays in view. The roadmap separates signed Mac downloads from the Windows installer, which still needs signing and a clean-machine test. [The full day](docs/news/2026-12-14.md)
- **Sidebar:** The account row stays above a library error, and the sidebar uses the full height when the message clears. ([#272](https://github.com/FRIKKern/barkdown/pull/272))
- **Installation:** The roadmap records a signed Mac nightly for Apple silicon and Intel. ([#275](https://github.com/FRIKKern/barkdown/pull/275))
- **Barkpark:** The comparison tests start two add-ons, down from 13. ([#276](https://github.com/FRIKKern/barkdown/pull/276))

**Sunday 13 December.** 25 pull requests merged in Barkdown, and two merge trains brought 24 reviewed changes to main. Across the app, places that showed a raw error or nothing at all now say why and offer Try again: the file explorer, the website tab, the account badge, backlinks, Quick open and the @ picker. Dialogs, work tabs, the chat list, the terminal and the chat transcript now work from the keyboard and with a screen reader, and a profile switch can no longer reload over unsaved typing. All of it is in Sunday’s nightly, 0.6.0-nightly.20261213.1. [The full day](docs/news/2026-12-13.md)
- **Errors that say why:** See why a folder, page, search, save or delete failed, press Try again, and never be told something landed when Barkdown cannot know. ([#247](https://github.com/FRIKKern/barkdown/pull/247), [#248](https://github.com/FRIKKern/barkdown/pull/248), [#256](https://github.com/FRIKKern/barkdown/pull/256), [#257](https://github.com/FRIKKern/barkdown/pull/257), [#259](https://github.com/FRIKKern/barkdown/pull/259), [#262](https://github.com/FRIKKern/barkdown/pull/262), [#246](https://github.com/FRIKKern/barkdown/pull/246), [#249](https://github.com/FRIKKern/barkdown/pull/249), [#261](https://github.com/FRIKKern/barkdown/pull/261), [#241](https://github.com/FRIKKern/barkdown/pull/241))
- **Keyboard and screen readers:** Cross the work tabs in one Tab stop, close dialogs back to where you were, and hear toasts, chat replies, goal changes and terminal copies. ([#243](https://github.com/FRIKKern/barkdown/pull/243), [#254](https://github.com/FRIKKern/barkdown/pull/254), [#245](https://github.com/FRIKKern/barkdown/pull/245), [#252](https://github.com/FRIKKern/barkdown/pull/252), [#251](https://github.com/FRIKKern/barkdown/pull/251), [#255](https://github.com/FRIKKern/barkdown/pull/255), [#271](https://github.com/FRIKKern/barkdown/pull/271))
- **Profile switch, trains and tests:** Switch profiles without losing typed text, add a test without editing a shared line, and read Saturday’s recap. ([#263](https://github.com/FRIKKern/barkdown/pull/263), [#265](https://github.com/FRIKKern/barkdown/pull/265), [#267](https://github.com/FRIKKern/barkdown/pull/267), [#244](https://github.com/FRIKKern/barkdown/pull/244), [#260](https://github.com/FRIKKern/barkdown/pull/260), [#270](https://github.com/FRIKKern/barkdown/pull/270), [#269](https://github.com/FRIKKern/barkdown/pull/269), [#273](https://github.com/FRIKKern/barkdown/pull/273))
<!-- news:end -->

## The Barkpark family

[Barkpark](https://github.com/FRIKKern/barkpark) · [Agility Editor](https://github.com/FRIKKern/agility-editor) · [PortableDoc](https://github.com/FRIKKern/portable-doc) · [Barkpark Studio](https://github.com/FRIKKern/barkpark-studio) · [Fluid Editor](https://github.com/FRIKKern/fluid-editor) · [Barkever](https://github.com/FRIKKern/barkever) · [BarkBot](https://github.com/FRIKKern/barkbot) · [Barkdown](https://github.com/FRIKKern/barkdown) · [Minmacs](https://github.com/FRIKKern/minmacs) · [Supervision](https://github.com/FRIKKern/barkpark-supervision) (private)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/brand/park-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/images/brand/park-light.svg">
  <img src="docs/images/brand/park-light.svg" width="830" alt="A walker leads a llama past terraced hills inspired by Cusco, Peru.">
</picture>

Barkpark’s house art pairs knitted letters with a rose stitch. Barkdown’s park draws on the terraces of Cusco and the Inca Chakana.

Barkdown grants no open-source license for its original work. [Third-party notices](THIRD-PARTY.md) · [Geist and Geist Mono license](docs/images/brand/fonts/Geist-OFL.txt)
