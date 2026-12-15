# Current handoff

[README and Paper illustration](cycles/C111-readme.md) covers the documentation review. The desktop acceptance stages are unchanged.

## Paper tab reconnect — #126, PR #192

An open Paper reloads in place after a port move when the connection’s other identity fields match. The banner opens the Paper from a different library in a new tab. A successful assistant read refreshes the matching tab or replaces a clean stale view in that chat. Pending edits stay with their original connection.

- Source `477957a86` includes the post-#191 merge. The focused checks cover the CLI runner scan, bounded reload bindings and Claude Code and Codex read activity. In Electron, runtime readiness triggered a port rebind, and an assistant read reused clean inactive tabs both before and after a window reload. [Electron journey](../app/tests/paper-connection-ui.test.mjs)
- The private Barkpark journey exercised retained edits, Retry, Undo, CLI save and restart. The 820 px light-theme frame checks the recovery actions' contrast and reachability. [Native run](visual/paper-connection/runs/2026-12-07T23-08-05-255Z/manifest.json) · [Narrow frame](visual/paper-connection/runs/2026-12-07T23-08-05-255Z/04-narrow-retained-work.png)
- On the merged source `ae774bc8b`, Air passed 47 focused tests, including the Electron reconnect journey and the Markdown and draft-note regressions. The live Paper gallery uses an isolated Barkpark and a labeled sample conversation. All five stills and 37 GIF frames were reviewed. The separate macOS fixture comparison found matching control geometry across 47 frames. [Status capture](images/status/manifest.json) · [Fixture comparison](visual/runs/2026-12-08T01-40-14-446Z/README.md)
- The next review is the hosted Desktop result for [PR #192](https://github.com/FRIKKern/barkdown/pull/192).
- The migration estimate still applies. The registered worktrees include four detached checkouts, the separate review checkout for #192 and active lanes for other PRs. The repository owner should check open PRs, dirty files and remote tips after #192 integrates before retiring delivery lanes or detached worktrees.

## Markdown import recovery — PR #186

Retrying a legacy-refused note after restoring write access now also retries its authorization-refused image uploads. The journal reuses successful uploads and records permanent refusals. The [IPC regression](../app/tests/markdown-import.test.mjs) reproduced the missing uploads and passes on `664c469e2`.

- On macOS, all 63 focused Markdown import, draft creation, ZIP and writer-admission tests passed. `npm run verify` passed in 76.69 seconds. The rebase preserves the [macOS repair review](visual/runs/2026-12-07T19-27-26-792Z/README.md) and records the exact squash commit in the [status screenshot manifest](images/status/manifest.json).
- Check hosted results and review on [PR #186](https://github.com/FRIKKern/barkdown/pull/186) before merging. Check the remote tip before retiring its branch after merge.

## macOS library startup repair — PR #176

The repair checks the APFS volume, folder and writer records before startup or a profile switch. It preserves the original records, drafts and writer generation. Blocked recovery can reveal the library folder, and a blocked switch can keep the current library open.

- The merged source passed 58 targeted Node tests and all three Electron recovery journeys with disposable libraries. The APFS journey simulated the old device number and exercised startup, restart, profile-switch cancellation and repair, and draft preservation.
- The [macOS fixture review](visual/runs/2026-12-07T19-27-26-792Z/README.md) covers the help and repair actions at narrow widths. Review the hosted Desktop checks on the updated head before integration.
- Review and retire the branch after integration and a remote-tip check. The migration estimate still applies; the Windows custody cycle C108 is closed (see below).

## Approval mode and Codex path — merged in PR #177

The owner requested one approval mode and the local Codex executable fix on 22 November. The `codex/approval-mode-codex` branch kept this change separate from recovery and Windows custody.

- The installed nightly saved the requested Codex path in Settings. The CLI reported `0.167.0-alpha.3.2`, and a new Barkdown chat recorded `codex` and `gpt-6.2-sol` and answered `437` to a multiplication prompt.
- The approval and command checks passed in disposable Electron profiles. The background-run regression confirmed that switching profiles could change an active run’s approval rules, then verified the fix in both directions. The change merged to main as PR #177 (merge commit f745731e). A packaged launch remains unproved. [Validation ledger](VALIDATION.md)
- The `codex/approval-mode-codex` lane is merged; retire it after a branch-tip check. The checkout has 7 registered worktrees and other local branch refs. Classify those against their unique commits and open PRs at the next branch inventory. C108 is closed (see Windows custody below); the migration estimate stays current.

## Windows custody — closed 10 December 2026

[C108](cycles/C108-windows-media-custody.md) is closed. Its custody checkpoint merged through PR80 and PR79 on 17 October. The October closeout review and the C110 rehearsal plan exist only on closed draft PR 81 (`refs/pull/81/head`, `4b15d282`); that PR and Barkpark PR 23205 were closed unmerged.

- Before media cleanup can be fenced or enabled, start from the [media writer catalog](cycles/evidence/media-writer-catalog-01/README.md) for Barkpark `4b81fc97` (#204). It lists 725 writer call sites and every dynamic-dispatch, native-effect and macro-injected gap. To reuse it, rerun it against current Barkpark. Pending cleanup stays unfenced and disabled.
- task-0571ac0327eced87 (cache/rendition caller and physical-settlement coverage) stays an open Codex follow-up from the C108 closeout; the catalog is its current static input. It is not the next cycle.
- The next media-settlement cycle belongs to task-c76630810db8504a. C110 is not adopted; re-plan it from current main if it is still wanted.
- Windows clutter is still open: 48 locked retired worktrees, 15 untracked C105 evidence folders and the PowerShell cache. The [PR 81 closeout receipt](https://github.com/FRIKKern/barkdown/blob/4b15d2824f6bf271d4ebd48ab2b2b39da6a22518/docs/cycles/evidence/C108/closeout-01/repository.json) lists it. Review and clean it up at the next Windows branch inventory.

