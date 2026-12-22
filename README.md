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

![A sample chat beside a live Paper note with a checklist and a table.](docs/images/status/paper-dark.85307213.png)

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
**Monday 21 December.** Six merges, four of them fixes to how notes go out to files and come back. An exported note keeps its title when its text opens on another heading, a heading in the middle of an imported file stays in the text, a .zip made by Windows keeps names such as Café.md, and an empty front matter block is read as one. All four are in the 22 December Mac nightly, which passed its full desktop tests on Apple silicon and Intel. The contributor guide was checked against the code and corrected, and Sunday’s recap reached the README. [The full day](docs/news/2026-12-21.md)
- **App: titles and headings:** Export writes the note’s title first unless the text already opens with it, and Markdown import takes a title only from the first line. In the 22 December Mac nightly. ([#360](https://github.com/FRIKKern/barkdown/pull/360), [#361](https://github.com/FRIKKern/barkdown/pull/361), [#364](https://github.com/FRIKKern/barkdown/pull/364))
- **App: .zip import:** Accented file names in a .zip without the UTF-8 mark, such as Windows writes, come through as written. In the 22 December Mac nightly. ([#362](https://github.com/FRIKKern/barkdown/pull/362))
- **Docs and news:** Four factual errors in the docs and contributor guide were fixed, and Sunday’s recap reached the README. ([#363](https://github.com/FRIKKern/barkdown/pull/363), [#358](https://github.com/FRIKKern/barkdown/pull/358))

**Sunday 20 December.** Eleven merges, ten of them on main. Six change how the app saves Paper notes for Barkpark’s new write wall, which refuses a change to existing content unless the save proves which version the editor saw: every save now carries that proof, a sign-in page returned with status 200 no longer counts as saved, notes with an image stay editable, and a failed read stops the edit and keeps the draft. All six are in the 21 December Mac nightly, which passed its full desktop tests on Apple silicon and Intel. A new test of 19,428 Markdown round trips found that headings at levels 4 to 6 come back as level 3; that is not fixed yet. [The full day](docs/news/2026-12-20.md)
- **App: saves prove what the editor saw:** Each Paper save sends the fingerprint of the view it was edited from, a 200 reply with HTML or no valid receipt no longer counts as saved, and mixed sync and HTML conversion use the same proof. In the 21 December Mac nightly. ([#347](https://github.com/FRIKKern/barkdown/pull/347), [#348](https://github.com/FRIKKern/barkdown/pull/348))
- **App: image notes and failed reads:** Notes with an image stay editable, a timeout or failed pull stops the edit and keeps the draft, and older servers and CLIs still save with one warning. In the 21 December Mac nightly. ([#353](https://github.com/FRIKKern/barkdown/pull/353), [#354](https://github.com/FRIKKern/barkdown/pull/354), [#355](https://github.com/FRIKKern/barkdown/pull/355), [#356](https://github.com/FRIKKern/barkdown/pull/356))
- **Tests and news:** 19,428 Markdown round trips checked against an independent parser, 33 Barkpark routes replayed offline, a sync race test carried to main after it first merged into a finished branch, and Saturday’s recap reached the README. ([#343](https://github.com/FRIKKern/barkdown/pull/343), [#346](https://github.com/FRIKKern/barkdown/pull/346), [#351](https://github.com/FRIKKern/barkdown/pull/351), [#352](https://github.com/FRIKKern/barkdown/pull/352), [#357](https://github.com/FRIKKern/barkdown/pull/357))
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
