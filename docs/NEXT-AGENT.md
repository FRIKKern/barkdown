# Current handoff

## Paper tab reconnect — #126, PR #192

An open Paper reloads in place after a port move when the connection’s other identity fields match. The banner opens the Paper from a different library in a new tab. A successful assistant read refreshes the matching tab or replaces a clean stale view in that chat. Pending edits stay with their original connection.

- Source `477957a86` includes the post-#191 merge. The focused checks cover the CLI runner scan, bounded reload bindings and Claude Code and Codex read activity. In Electron, runtime readiness triggered a port rebind, and an assistant read reused clean inactive tabs both before and after a window reload. [Electron journey](../app/tests/paper-connection-ui.test.mjs)
- The private Barkpark journey exercised retained edits, Retry, Undo, CLI save and restart. The 820 px light-theme frame checks the recovery actions' contrast and reachability. [Native run](visual/paper-connection/runs/2026-12-07T23-08-05-255Z/manifest.json) · [Narrow frame](visual/paper-connection/runs/2026-12-07T23-08-05-255Z/04-narrow-retained-work.png)
- Air captured the live Paper gallery with a labeled sample conversation and inspected five stills and all 37 GIF frames. The README still reproduced byte for byte. The separate fixture comparison covered 47 frames with no control geometry changes. [Status capture](images/status/manifest.json) · [Fixture comparison](visual/runs/2026-12-07T23-09-11-048Z/README.md)
- Check the hosted Desktop suites and review on [PR #192](https://github.com/FRIKKern/barkdown/pull/192).
- The migration estimate still applies. The registered worktrees include four detached checkouts, the separate review checkout for #192 and active lanes for other PRs. The repository owner should check open PRs, dirty files and remote tips after #192 integrates before retiring delivery lanes or detached worktrees.

## Markdown import recovery — PR #186

Retrying a legacy-refused note after restoring write access now also retries its authorization-refused image uploads. The journal reuses successful uploads and records permanent refusals. The [IPC regression](../app/tests/markdown-import.test.mjs) reproduced the missing uploads and passes on `664c469e2`.

- On macOS, all 63 focused Markdown import, draft creation, ZIP and writer-admission tests passed. `npm run verify` passed in 76.69 seconds. The rebase preserves the [macOS repair review](visual/runs/2026-12-07T19-27-26-792Z/README.md) and records the exact squash commit in the [status screenshot manifest](images/status/manifest.json).
- Check hosted results and review on [PR #186](https://github.com/FRIKKern/barkdown/pull/186) before merging. Check the remote tip before retiring its branch after merge.

## macOS library startup repair — PR #176

The repair checks the APFS volume, folder and writer records before startup or a profile switch. It preserves the original records, drafts and writer generation. Blocked recovery can reveal the library folder, and a blocked switch can keep the current library open.

- The merged source passed 58 targeted Node tests and all three Electron recovery journeys with disposable libraries. The APFS journey simulated the old device number and exercised startup, restart, profile-switch cancellation and repair, and draft preservation.
- The [macOS fixture review](visual/runs/2026-12-07T19-27-26-792Z/README.md) covers the help and repair actions at narrow widths. Review the hosted Desktop checks on the updated head before integration.
- Review and retire the branch after integration and a remote-tip check. The Windows custody handoff and its migration estimate still apply.

## Approval mode and Codex path — merged in PR #177

The owner requested one approval mode and the local Codex executable fix on 22 November. The `codex/approval-mode-codex` branch kept this change separate from recovery and Windows custody.

- The installed nightly saved the requested Codex path in Settings. The CLI reported `0.167.0-alpha.3.2`, and a new Barkdown chat recorded `codex` and `gpt-6.2-sol` and answered `437` to a multiplication prompt.
- The approval and command checks passed in disposable Electron profiles. The background-run regression confirmed that switching profiles could change an active run’s approval rules, then verified the fix in both directions. The change merged to main as PR #177 (merge commit f745731e). A packaged launch remains unproved. [Validation ledger](VALIDATION.md)
- The `codex/approval-mode-codex` lane is merged; retire it after a branch-tip check. The checkout has 7 registered worktrees and other local branch refs. Classify those against their unique commits and open PRs at the next branch inventory. The C108 acceptance route and migration estimate stay current.

## Windows custody — 17 October 2026 UTC

Owner-authorized integration: PR80 is merged346d1389. PR79 is refreshed from main in its existing installer worktree; combined check chains retain packaging and custody tests, active C108 route takes precedence over historical C106. Full combined verification passes127741ms; refreshed PR79 commit/push/hosted/merge next. No app/pin/package execution or stage acceptance.

PR80 merged346d1389 at owner request; source checkpoint73890500: [combined held refusal](cycles/evidence/C108/guard-held-01/README.md) passes6checks/HTTP200200503. Real cold320JPEG/native whole-record positive and holder checkout/exact revision BEFORE actual hold/awaitHeld/trusted held0 then undo503/admission_closed/exact message/request-id. Checked-out whole doc/revision/cache/native original/media row unchanged/no release-delete hook/config restored/natural DOWN normal/trusted held0/owned backendPG stopped/held journal retained/tokens capability private/no reopen/recovery/cleanup. FOUR1345 full+post-start loaded MD5/exports/24 carried originals/source38. Fixture9987ms/lifecycle69009ms/root55 118611ms/hosted38984428618 exact checkout/tree/5 remote blobs/all67 artifact hashes pass. Actual JPEG/dark1381/1382 inspected; no full drain/native completion/census/policy/adoption acceptance.

Next .git/C108-guard-pending-next1387.json/source trace1387/ready1391/entry .git/guard-pending-entry1392.cjs/runner .git/media-guard-pending1390.mjs prepared, NOT executed/output absent/entry not called. Exact fixture compile1388 2745ms/boot AST1389 1421ms/runtime6193 unchanged, FOUR module reference1345 unchanged/no repeated module compile. Source41/24 carried original modules before setup. Owner distinction review1391 before first runtime/original producer retained; fixture/module/compiler unchanged. After integration, rebind entry1392 to the actual continuing lane/head/claim; do not run its stale head guard.

First full scoped upload/private asset/cold HTTP320JPEG/native original+derived/whole media-row/private-asset positive then holder checkout200/linked revision/cache exact. Only afterward fresh native-validated original request/actual prepare_media_delete_v1 prepared/rowStillPresent/exact operation before admin undo. Actual HTTP caller monitor registers in existing intent hook before Content; verify live open/pending1/writers1, caller distinct from fixture, only pending-owner-go continuation. Connection:close request permits natural actual caller DOWN; record matched owner/observer/actual reason, never assume normal/testkill. Source predicts actual503 canonical storage_unavailable AFTER Content holder clears/new revision but BEFORE physical pending-key refusal: cache/original/media row/operation unchanged/no delete hooks, recovery/pending1/writers0/dead1 after caller DOWN. UNEXECUTED prediction/UNACCEPTED policy, not atomicity; retain first mismatch, never force counters or repair state. Observe exact changed Content/revision and unchanged files/media row/operation/config through fixture natural DOWN/owned shutdown. No hold/reopen/recovery/cleanup/commit_pending_delete/native termination, raw tokens private. Stop only owned backendPG/retain all files/cache/DB/journal.

Task-0571ac0327eced87 remains0/4; claim58 expires00:51:20UTC. Primary codex/windows-delivery-followup retains its two saved volatile route/cycle edits; no owned services. Installer codex/windows-installer is refreshing from main for owner-authorized PR79 integration. SourcePR23205 frozenfce63/app pin944a; installer payload remains frozen385bcf38 unsigned/unexecuted while owner-authorized PR79 branch integration advances. Owner now authorizes Barkdown PR80/79 merges after integration checks. PR78/paired Barkpark and sourcePR23205 independent review gates remain; no reviewer spawn, installer execution or production deploy authorized. G2 frozen/paired integration remains/Mac export unavailable/real-library transfer unproved. Heartbeat ACTIVE until17October08:17:04UTC. Composition general errors/ordinary/native-owner-loss/fullwriter/remote settlement/reconciliation/policy/independent adoption remain; public pending-delete local-only.

[C108 custody](cycles/C108-windows-media-custody.md) retains evidence. Effort495/(495+156),46/156/980 reviewed unchanged/private proof grants no acceptance. Clutter: main+3 Barkdown lanes/48worktrees,171 inherited G2 files/15folders+exact PowerShell cache(172total),205 originals/private journals retained. Source main+6lanes/19worktrees/4467 remote heads unclassified. Codex Windows delivery inventories/classifies at next authorized integration; preserve unique/dirty/frozen lanes/no cleanup/ignore/unrelated Barkpark changes.
