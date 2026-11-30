# Barkdown desktop

[C098 Windows runtime proof](../docs/cycles/C098-windows-packaging.md) covers the carried PostgreSQL/Barkpark driver and actual Electron New page, save/search, quit/restart and forced-host reclaim. Installation, full notices and clean-machine acceptance remain open. Captures now use dark mode by default, with explicitly captioned light-theme contrast frames; legacy galleries show a read-only viewer. The Unicode native worker regression retains nonsecret receipts under `app/test-results/goal-process-unicode`, already included in Desktop CI artifacts.

[Provider sign-in assistance](../docs/visual/provider-login/README.md) records source `1c94f8d`: preserved main/side drafts and images, browser-login lifecycle controls, explicit retry and shared goal help. Actual Electron UI uses controlled transports; it is not a real account-login claim. See C039 for remaining integration gates.

The experimental [goal coordinator](../docs/goals/HANDOFF.md) runs in profile-owned conversations. Profiles are the ordinary launch; the earlier opt-in Windows evidence below retains its original scope. [C015 source 61eea4d](../docs/goals/evidence/61eea4d/README.md) passes authenticated Codex planning/three workers/evidence reviews/summary, actual Electron planning-crash recovery, full desktop/root and inspected fixture/live gates. [C020 test source 17c2cc8](../docs/goals/evidence/17c2cc8/README.md) adds verified stop races and native interrupted review/summary recovery with fresh desktop/root and visual evidence. [C023 source 3e9c0a9](../docs/cycles/C023-windows-atomic-write.md) passes 44 focused and 68 goal/native checks; its original final desktop/visual/live/root gates passed with [retained logs](../docs/goals/evidence/3e9c0a9/README.md), with subsequent combined integration evidence recorded in [C008](../docs/cycles/C008-integration.md). [Goal visual health](../docs/visual/goals/README.md) separates fixture, actual Electron and authenticated evidence. The C015 proof used workers sharing a captured folder. In the app, each saved worker conversation has its own folder/provider/model choices; explicit Start or Resume captures the pending task choices. Shared-folder assignments must be disjoint or dependency-ordered; no automatic worktrees are created. Model reviews are not human verification; uncertain effects require a person. These checks do not establish broad goal completion, power-loss durability or cross-machine portability.

[Earlier authenticated worker concurrency](../docs/goals/evidence/beefded/authenticated-codex.json), [crash-dialog recovery](../docs/goals/evidence/e9be019/README.md) and [C013 saved-credential crash proof](../docs/goals/evidence/f7d91e6/README.md) remain separate evidence. The coordinator shares a three-turn admission cap and disables native delegation.

The working Electron application: notes and conversations on the left, agents and their work alongside them. [Product overview](../README.md) · [Active roadmap](../docs/PLAN.md) · [Contributing](../CONTRIBUTING.md)

Code-area health: [Main process](main/README.md) · [Renderer](renderer/src/README.md) · [Work tabs](renderer/src/tabs/README.md).

## Run and verify

Coordinator failure diagnostics retain the fixture's launch records, receipt read errors, bounded Electron stderr and Windows descendant identities. They omit command lines and environment. The [retained hosted startup failure](../docs/cycles/evidence/C097/hosted-desktop-22-failure/failure.json) reached a running plan but had no HTTP request or receipt; its cause remains unconfirmed. These diagnostics do not alter worker behavior, waits or assertions.

The native coordinator journey targets Enter at the quick-open input, confirms the selected Goals command and retains navigation state/screenshots on failure. A controlled focus-loss regression covers this harness boundary; it does not establish the cause of every hosted timeout. The coordinator regression suite waits for persisted states with a bounded polling helper. Initial click acknowledgement and plan-stream startup share one 90-second budget; the journey records both timings and requires exactly one goal, attempt and initial request. A timed-out click is never retried because it may already have dispatched work. [Start-action evidence](../docs/cycles/evidence/C097/coordinator-click-review.md) retains hosted and synthetic failures as well as the scoped successful replay. Shutdown reconciliation now waits for the single action to settle within the existing 90-second stage budget, then requires no error and the review form within 5 seconds. [Hosted25 evidence and controlled reproduction](../docs/cycles/evidence/C097/coordinator-ack-review.md) retain a busy verifier at the old30-second deadline and a later successful review; no retry or production deadline changed. [C097](../docs/cycles/evidence/C097/coordinator-ci-01/result.json) passes all104 adjacent checks; a [delayed transport case](../docs/cycles/evidence/C097/coordinator-slow-after/result.json) verifies three-attempt retry and person reconciliation without changing production deadlines.

For fresh setup, follow [Contributing](../CONTRIBUTING.md). After dependencies and Electron are installed, from the repository root:

```sh
npm run desktop
npm run test:desktop
```

From `app/`, `npm start` builds and launches; `npm run dev` also opens DevTools. Start the dev app only this way: launched any other way outside a packaged build, it refuses to start the Barkpark CLI unless a test runtime is recorded. Requires Node 22.13.1+, npm 11 and a desktop session. Install Playwright Chromium from the root before the Electron test suite. Live runtime/editor suites reach only a Barkpark the run started itself; see `test:live` below.

Other `app/` scripts:

- `npm run watch` rebuilds the renderer bundle whenever a renderer source changes; it needs installed dependencies and launches nothing.
- `npm run dist` builds, then writes an unpacked electron-builder directory to `app/release/`; it needs installed dependencies and makes no installer.
- `npm run hosts` checks `host-profile/barkdown.json` against the pinned editor surface (`tests/host-profile.test.mjs`, 300-second timeout); it needs installed dependencies.
- `npm run test:live` runs the live chain: providers, Paper, Paper proposal, editor, code editor, images and side chat. It needs a built app and existing provider logins, and each suite refuses any server the run did not start: run it under `tests/status-shots-isolated.mjs` (for example `node tests/status-shots-isolated.mjs tests/providers.live.mjs`), which starts a disposable Barkpark from the built checkout in `BARKDOWN_TEST_BP_SOURCE`; see the live-check rows in [Contributing](../CONTRIBUTING.md) and [source-runtime verification](../docs/visual/RULES.md).

## What runs today

| Surface | Implementation |
|---|---|
| Notes | Real Barkpark Paper canvas, PortableDoc ops, acknowledged save, revision conflicts, server echo and guarded assistant Undo. Managed local New Page and API/MCP creation use exact drafts; [human proof](../docs/visual/paper-notes/README.md) and [agent proof](../docs/visual/agent-notes/README.md) distinguish accepted scope and remaining limits. Retained legacy documents are read-only; Settings switches them to Paper with comparison, recovery and rollback ([C087](../docs/cycles/C087-legacy-retirement.md)). |
| Conversations | Shared main/side composer, provider/model/effort controls, images, 100-message recall, independent drafts and saved parent links. |
| Workspaces | Per-chat working folders and tabs for notes, project files, websites, terminal, reviews and side chats. Favorites reopen individual destinations. |
| Pages | Human-controlled nesting and order. Cloud discovery stays in Cloud archive; opening a paper does not place it. |
| Agent work | Document read/search/create/direct-edit tools, visible activity, revision checks and Undo. File/command permissions retain their provider-specific boundaries. |
| Local runtime | Windows source setup uses a built Barkpark checkout and an owned PostgreSQL cluster. The [C098 unsigned Windows package](../docs/cycles/evidence/C098/pty-package-review.md) carries the runtime and proves Paper save/restart, bounded forced-host recovery, reader and PowerShell terminal on the developer host. macOS nightlies also carry a runtime. From source on Apple silicon, `npm start` fetches the packaged runtime for `app/BARKPARK_REF` into `runtime/` and starts Electron with `BARKDOWN_CARRIED_RUNTIME` ([source runtime](../docs/LOCAL-BARKPARK.md#from-source-on-apple-silicon)). Clean Windows installation remains open. |

## Providers

| Provider | Connection | Execution boundary |
|---|---|---|
| Claude Code | Existing local login, Claude Agent SDK | Per-chat sessions and folder; approval handling for file edits/commands |
| Codex | Existing local login, Codex SDK | Per-chat sessions; sandboxed to the captured folder, read-only without a folder |
| Claude API | Key saved in Settings, or `ANTHROPIC_API_KEY` (or `ANTHROPIC_AUTH_TOKEN`) in the environment; a saved key wins | Barkdown's streaming tool loop and tool approval handling |

The provider truth runner (`tests/providers.live.mjs`) classifies what a provider did to one note; since the legacy retirement its successful edits land on a Paper, so `npm run test:providers-runner:isolated` runs every scenario under the isolated runtime (point `BARKDOWN_TEST_BP_SOURCE` at a packaged release under `runtime/`), and the plain `test:providers-runner` skips the three that need it.

No-folder conversations remain valid. A folder selected in the composer never scopes the global sidebar. Side chats inherit settings once and may change them independently.

## Command line

`barkdown` controls the running app; it carries nothing out itself. From source, run `node app/main/cli/barkdown.js commands` to list what there is and what may run now, and `node app/main/cli/barkdown.js help <command>` for one command in full. The running app also writes a launcher to `bin/barkdown` (`bin\barkdown.cmd` on Windows) in its user data folder that runs on the app's own runtime; its terminal tabs have that folder on their `PATH` and `BARKDOWN_CONTROL` set, so a plain `barkdown` there reaches that app.

Bare `barkdown` (or `barkdown help`) prints the catalogue even with no app running; `commands` needs a running app.

`barkdown completion zsh` (or `bash`, `fish`) prints a tab-completion script for groups, actions and each command's flags, built from the same catalogue and with no app running; for example `barkdown completion zsh > _barkdown` in a folder on `$fpath`, or `barkdown completion bash >> ~/.bashrc`.

Global flags: `--json` for the raw answer, `--instance <pid>` or `--user-data <dir>` to pick an app, `--timeout <seconds>`, `--version` for the running app's version, and `--help` or `-h` for one command or group. Admin commands need the No approvals mode; approval mode changes, quitting and restarting stay with the person.

Text arguments take `-` for standard input and `@file` for a file's contents, and `\n` in a word or flag value becomes a line break. A folder or file argument is resolved like a shell resolves it, from the current folder or from `~`, and keeps its backslashes, so `C:\new\notes` stays a Windows folder; a folder given as `none` stays that word.

| Exit code | Meaning |
|---|---|
| 0 | OK |
| 1 | The command failed |
| 2 | Usage error, an unknown command, or more than one running app (pick one with `--instance` or `--user-data`) |
| 3 | No running app found, including for `commands` and `--version` |
| 4 | Needs No approvals, or the command is forbidden |

## Source map

| Directory/module | Owns |
|---|---|
| `main/main.js`, `preload.js` | Native window, settings and IPC boundary |
| `main/profile-registry.js`, `profile-service.js`, `workspace-repository.js` | Main-owned profile identity, workspace persistence and captured conversation context |
| `main/store.js`, `documents.js`, `conversations.js` | Bound local stores, document revisions and conversation reads; retained legacy notes remain readable before switching and after rollback |
| `main/migration-preflight.js` | Offline P2 inventory, structural refusals, exact backups and restartable preparation |
| `main/migration-references.js` | Canonical same-profile references resolved before staging and rewritten to native ID-pinned wikilinks |
| `main/migration-images.js` / `migration-media.js` | Captured owned PNG validation and single-attempt upload reconciliation with exact binary readback; unsupported sources refuse |
| `main/migration-staging.js` | Durable intent, insert-only Paper staging and exact readback/restart reconciliation; no UI wiring or authority switch |
| `main/migration-restore.js` | Verified committed-backup restoration into an empty closed legacy profile; never overwrites later human data |
| `main/migration-workspace.js` | Hash-bound offline navigation preview preserving human Pages, favorites and chat paths; explicit blockers, no authority switch |
| `main/migration-evidence.js`, `original-history.js` | Verified retained history and profile-owned backup references; Settings → Original history reads original revisions, proposals and receipts with no executable historical actions. [Native evidence](../docs/visual/original-history/README.md) |
| `main/local-barkpark*` | Private runtime lifecycle and Windows source bootstrap |
| `main/barkpark.js`, `canvas-bundle.js`, `agent-edits.js` | Barkpark adapter, editor delivery and edit receipts |
| `main/providers/`, `agent.js`, `mcp-server.js` | Provider orchestration and document tools |
| `main/goals.js`, `goal-service.js`, `goal-provider.js`, `goal-process.js`, `goal-coordinator.js`, `goal-coordination.js`, `goal-worker.js`, `goal-worker-agent.js` | Durable, bounded goal orchestration: profile journals and side chats, the bridge to the provider runtime, coordinator replies that never choose ownership, and owned worker processes (Windows job or POSIX process group) |
| `main/control.js`, `control-client.js`, `main/cli/barkdown.js`, `cli-spawn.js` | Command line: the private local control socket and its command gate, the `barkdown` CLI that sends one command to the running app, and the one place the Barkpark CLI is started |
| `main/files.js`, `git.js`, `chat-search.js` | Project files and review: working-folder access confined to the chat's folder, read-only git for code review tabs, and read-only search inside one profile's chats |
| `main/provider-tools.js`, `provider-cli.js`, `provider-discovery.js`, `provider-login*.js` | Provider discovery: locating and verifying the user's own Claude Code and Codex, fixed authentication commands, CLI-reported login status, and owned short-lived login processes |
| `renderer/src/state.js`, `index.js`, `composer.js`, `tabs/` | Workspace state, shared composer and tab hosts |
| `shared/` | PortableDoc/Markdown and operation helpers |
| `tests/` | Unit, Electron and live adapter/editor checks |

The canvas loads from the connected Barkpark, with cached and vendored fallback. The consumed fallback pin is Barkpark commit `1482fb675d14b7cce477100a6baf705ca14a9214`, recorded in [`BARKPARK_REF`](BARKPARK_REF) and the [shipped provenance](renderer/vendor/paper-editor-provenance.json) (moved 26 October). [C074](../docs/cycles/C074-original-history.md) is the earlier `b7021409` consumption record with exact bundle reproduction and preserved notices. [The parity matrix](../docs/EDITOR-PARITY.md) carries the exact proof and limitations. Preserve vendored licenses. Selection remains connected server, then verified profile-owned cache, then vendored fallback. Updating the fallback or parity pin does not upgrade an older reachable server or valid old cache; a renderer restart is needed to change its loaded custom element. [The historical consumption audit](../docs/EDITOR-CONSUMPTION-AUDIT.md) preceded E011; [original consumption evidence](../docs/visual/fallback-consumption/IMPORT.md) now proves bounded fallback compatibility against private a544 and54579 servers.

## Remaining work

P1–P5 deliver profile isolation, migration to one editor, interruption recovery and portability, optional sync, and clean-machine installation. Unsaved project buffers are still session memory. Windows source setup requires a built checkout; the C098 unsigned package carries its runtime. Original native checks cover bounded profile isolation and process-death recovery; C035 additionally proves the unpacked Electron38 application’s terminal ownership. Clean-machine installation, broader platform coverage, whole-profile portability and sync remain unproved. P1 is accepted at C039; P2–P5 remain unfinished.

Use [the local-runtime guide](../docs/LOCAL-BARKPARK.md) for setup and [the acceptance scenarios](../docs/ACCEPTANCE.md) to decide when a stage is complete. The prototype uses direct provider adapters; no T3 runtime import is claimed.

## Visual health by area

- [Workspace navigation](../docs/visual/workspace/README.md): renderer shell, sidebar, tabs and quick open.
- [Main chat](../docs/visual/chat/README.md) and [side chat](../docs/visual/side-chat/README.md): shared composer and conversation controls.
- [Local documents](../docs/visual/documents/README.md): retained legacy documents in the read-only viewer (legacy editing is retired); live Paper evidence remains in the root gallery.
- [Settings](../docs/visual/settings/README.md): preferences and connection controls.
- [Goals](../docs/visual/goals/README.md): component stills/GIFs; [actual coordinator recovery](../docs/visual/coordinator-recovery/README.md) and [authenticated C015 execution](../docs/goals/evidence/61eea4d/README.md) are separate evidence.

Each page contains a still, recorded interaction GIF, provenance and changelog. [Rules and coverage limits](../docs/visual/RULES.md) distinguish visual review from functional/runtime proof.

- [Terminal ownership](../docs/visual/terminal-ownership/README.md): C018 native process proof passed; combined actual UI/evidence closeout pending.

- [Project-buffer preservation](../docs/visual/project-buffers/README.md): actual CodeMirror refusal preserves unsaved text until explicit Save.

- [Editor cache integrity](../docs/visual/cache-integrity/README.md): C025 corruption refusal, owned repair and profile-isolated fallback reviewed at b93f832; combined source validation remains separate.

C026: shared composers preserve draft text and images until start acknowledgement, guard duplicate sends and newer typing, and expose keyboard/touch attachment removal. Human errors retain exact collapsed diagnostics. [Actual managed and legacy evidence](../docs/visual/send-preservation/README.md) covers rejection, restart and explicit retry; unknown dispatch outcomes are never labelled not started.

E009 clipboard fixture and original evidence are imported. The original scoped behavior was proven on connected upstream3495 while the vendor was a544. Use `test:rich-clipboard:isolated` with the explicitly built3495 source. [Evidence](../docs/visual/rich-clipboard/README.md); E011 subsequently consumed54579 with separate original native fallback proof.

## Imported milestone health — 22 September 2026

At audited candidate `3ce6b21`, the coordinator reports full desktop52348 passed at source `5e8433e`. C036 capture-lifecycle changes were imported afterward and independently pass17 controlled cases; that full-suite pass does not cover them. Dedicated combined journeys, deterministic review, live status and root closure remain pending. Global approvals still describe the earlier fallback; no P1 completion is implied.

- C016: [actual two-profile restart manifest](../docs/visual/profiles/isolation-runs/2026-09-22T04-04-36-864Z/manifest.json), source `34ef068` with a544; original reading position, draft, media and A-only Undo proof.
- C026: [managed gallery](../docs/visual/send-preservation/runs/1e138aa-managed/manifest.json) and [legacy gallery](../docs/visual/send-preservation/runs/1e138aa-legacy/manifest.json), final `1e138aa`; full44651 remains attributed to pre-CSS80ba196, with final keyboard removal covered by actual targeted proof.
- E009: [native clipboard gallery](../docs/visual/rich-clipboard/runs/2026-09-22T04-50-27-798Z/manifest.json), Barkdown `25cb114` / connected upstream3495. This historical proof did not update the then-vendored a544 fallback; E011 subsequently did.
- C028: [runner failure enforcement](../docs/cycles/C028-parity-exit.md); 24 controlled runner cases pass, while historical root freshness remains separate.
- [Third-party notices](../THIRD-PARTY.md): 49-package metadata/license/provenance audit and E011 exact54579 editor assets/pin are imported.

- E011: [original fallback import](../docs/visual/fallback-consumption/IMPORT.md), 755 blobs and 53 review hashes verified; original native old/new-server, full/visual/live/root gates passed, combined gates pending.
- C032: [native refusal and restart motion](../docs/visual/folder-preflight/README.md), original8b51fbc, six stills/four videos/two GIFs; no provider dispatch.
- C033: [context reservation](../docs/cycles/C033-context-reservation.md), 15 controlled races; no native race claim.


## Current journey links

| What a person can do | Source-bound evidence and limit |
|---|---|
| Plan a goal and open three full worker chats | [C015 actual coordinator](../docs/goals/evidence/61eea4d/README.md), [C020 interruption/retry views](../docs/visual/coordinator-recovery/README.md). Worker chats retain parent links and ordinary controls; model reviews are not human verification. |
| Keep an unavailable selected folder without losing an unsent prompt | [C032 actual main/side and selected-B motion](../docs/visual/folder-preflight/README.md), source8b51fbc. Ordinary Claude/Codex refuse before dispatch; API/null-folder paths are unchanged and goal-worker preflight is outside this slice. |
| Switch profiles and recover explicit missing data | [C016 two-runtime restart/Undo GIF](../docs/visual/profiles/isolation-runs/README.md), [C012 missing/corrupt workspace stills](../docs/visual/workspace-recovery/README.md), [C022 repeated cold-adoption GIF](../docs/visual/adoption-repeat/README.md). No automatic repair or cross-machine portability claim. |
| Launch the packaged Windows application | [C035 Electron38.8.6 gallery and original videos](../docs/visual/packaging38/README.md), source89a0fd2. Unpacked EXE terminal switch/crash/restart passed; this is not a clean-machine installer or bundled-runtime proof. |

C034’s [actual Codex read/edit/read and stopped Job receipt](../docs/cycles/evidence/C034/codex-7e07099/manifest.json) is a local-document test at7e07099, not a screenshot tour, Claude pass or remote Paper proof. Device CLI login and environment API keys remain separate from profile-owned encrypted secrets. E012's bf23f773 editor baseline was subsequently consumed in C008.

### C039 authentication recovery work

Initial Settings discovery now checks supported CLI status, including keyring-backed sessions, while keeping an explicitly selected provider. Shared computer login/environment authentication remains the default; owned API keys retain precedence. An expired accepted turn keeps its original message in the transcript and offers sign-in assistance plus an explicit copy into an empty draft. Copying never overwrites newer input or resends work. Quota, transport and tool-permission failures are not classified by broad authentication keywords.

The accepted [C039 login journey](../docs/cycles/C039-provider-authentication.md) covers cancellation, explicit retry, expired-session help and newer-draft protection. Controlled adapter/repository checks cover captured owners and restart metadata; these do not manufacture real account expiry. Its source-bound [login gallery](../docs/visual/provider-login/README.md) remains historical evidence; [NEXT-AGENT](../docs/NEXT-AGENT.md) identifies current work.

C075 adds captured writer generations and durable admission before migration preparation. The internal gate refuses stale note writers and retains unresolved operations. [Proof and remaining activation limits](../docs/visual/writer-fence/README.md).

Native editor evidence observes agreement between browser focus/selection and the Paper model before chaining setup keys. C079 retains the main-run failure where initial setup entered the heading; the observer never moves the caret, retries input or repairs document content. [Current validation and limits](../docs/cycles/C079-editor-entry.md).

C097 capture repair: the status recording starts from the actual Tables row header, verifies Tab reaches its Score cell, and checks other table content remains intact. [Rejected recording and repair requirement](../docs/cycles/evidence/C097/review-file-alias-rejected.json) retain the earlier wrong-cell edit; capture assertions supplement image review.

C098 capture retention: the isolated wrapper stops its own processes and retains successful, failed and interrupted runtime folders. It no longer deletes older successful siblings. Cleanup requires an explicit recoverable action; a successful screenshot is not permission to discard its runtime data. Regression checks exercise both successful and failed capture exits with old byte-identical sibling data.
C097 import-preservation validation extends the disposable native import journey with identity-bearing drafts/messages, real guarded Undo and deleted-note recovery; the two-installation UI journey checks literal source-profile text. Current results and limitations are in the [repair receipt](../docs/cycles/evidence/C097/import-content-repair.md).

C097 profile-recovery navigation addresses Enter to the palette input while document search is pending, preserving the delayed-search regression. Focus loss no longer sends Enter to the document body; failures retain palette/focus state and a screenshot. [Failure and repair review](../docs/cycles/evidence/C097/catalog-control-review.md).

C097 captured assistant connections now refuse after profile selection, including after returning to the original profile. Ordinary CLI access and Full YOLO gating retain native regression coverage. [Ownership repair evidence](../docs/cycles/evidence/C097/assistant-owner-review.md); full integration remains in C097.

C097 terminal ownership validation now addresses the Settings shortcut to the real terminal input after folder re-rendering, asserts Settings was closed and retains key/focus diagnostics. The original timeout remains unconfirmed; there is no retry or production shortcut change. [Current checkpoint](../docs/cycles/C097-windows-return.md).

C097 portability validation: the local two-installation harness clears its quit watchdog after settlement while retaining the90-second refusal budget. This affects test-process cleanup only. [Proof and limits](../docs/cycles/evidence/C097/quit-timer-review.md).

C097 import recovery: unreadable or malformed existing import journals now block profile selection and remain available for inspection. Ordinary profiles and valid imported profiles still open. Actual refusal/restart and positive controls pass; the new native check joins the Desktop chain and writes retained screenshots to its existing CI artifact folder. [Evidence and remaining limits](../docs/cycles/evidence/C097/import-journal-review.md).
