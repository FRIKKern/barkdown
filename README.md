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
**Friday 25 December.** When two people write in the same shared note, Barkdown now keeps your words, shows what the other person wrote and asks before anything is replaced. A note says Saved only when it is saved, and if the app stops first, your words are there as a draft the next time. All of it is in the Mac nightly from 26 December. [The full day](docs/news/2026-12-25.md)
- **App: shared notes:** The box about someone else’s change shows their words, unsaved words are held on your disk, and one note that can’t be opened no longer stops sync for the others. In the 26 December Mac nightly. ([#387](https://github.com/FRIKKern/barkdown/pull/387))
- **Releases:** A new version can no longer be numbered below the latest stable one. ([#329](https://github.com/FRIKKern/barkdown/pull/329))
- **News:** Open the recap for 24 December from the project front page. ([#386](https://github.com/FRIKKern/barkdown/pull/386))

**Thursday 24 December.** A quiet Thursday: nothing in the app changed. One test of papers can now run alone, and Wednesday’s recap reached the README. The Mac nightly from 25 December has the same app as the one from 24 December. [The full day](docs/news/2026-12-24.md)
- **Tests:** The test of papers makes its own Paper first, so it no longer depends on the tests before it. ([#385](https://github.com/FRIKKern/barkdown/pull/385))
- **News:** Open the recap for 23 December from the project front page. ([#384](https://github.com/FRIKKern/barkdown/pull/384))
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
