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
**Friday 18 December.** Eleven merges: ten bug fixes, each with a test that fails on main, and the news. The review tab now shows changed lines that start with -- or ++, such as a removed Markdown rule, and counts them; that fix is merged, not yet in a build. The other nine fix repo checks and scripts, three of them in the AGENTS.md link check added on Thursday. Thursday’s recap reached the README. [The full day](docs/news/2026-12-18.md)
- **App: review tab:** Diff lines that start with -- or ++ inside a change now show, and the file’s counts include them. Merged, not yet in a build. ([#287](https://github.com/FRIKKern/barkdown/pull/287))
- **Checks and scripts:** Cycle links follow GitHub’s anchors, impossible dates are refused, root and section links pass, a re-run’s CI delay is measured from its latest attempt, and review bundle headings lose their mojibake. ([#288](https://github.com/FRIKKern/barkdown/pull/288), [#289](https://github.com/FRIKKern/barkdown/pull/289), [#290](https://github.com/FRIKKern/barkdown/pull/290), [#291](https://github.com/FRIKKern/barkdown/pull/291), [#292](https://github.com/FRIKKern/barkdown/pull/292), [#293](https://github.com/FRIKKern/barkdown/pull/293), [#294](https://github.com/FRIKKern/barkdown/pull/294), [#295](https://github.com/FRIKKern/barkdown/pull/295), [#296](https://github.com/FRIKKern/barkdown/pull/296))
- **News:** Thursday’s recap reached the README. ([#286](https://github.com/FRIKKern/barkdown/pull/286))

**Thursday 17 December.** Five merges, none in the app. npm run check now runs six script tests that nothing ran before, with a guard that catches the next such file, and it passed 157 tests where it passed 147. Desktop and screenshot demos must now start on one dedicated Mac under a shared lock, and installer temp folders are checked to go away even after an interrupt. Wednesday’s recap reached the README. [The full day](docs/news/2026-12-17.md)
- **Checks and tests:** Six forgotten script tests run, AGENTS.md links to cycle sections that must exist, and 15 installer tests check temp folder clean-up. ([#281](https://github.com/FRIKKern/barkdown/pull/281), [#282](https://github.com/FRIKKern/barkdown/pull/282), [#284](https://github.com/FRIKKern/barkdown/pull/284))
- **Demos:** Live desktop and capture runs wait for one dedicated Mac instead of starting elsewhere. ([#283](https://github.com/FRIKKern/barkdown/pull/283))
- **News:** Wednesday’s recap reached the README. ([#280](https://github.com/FRIKKern/barkdown/pull/280))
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
