# Barkdown agent instructions

Read `docs/NEXT-AGENT.md`, `docs/PLAN.md`, `docs/DESIGN-DECISIONS.md`, and the current acceptance stage before changing behavior. Run `npm run plan` for the active queue. The user’s latest instructions take precedence. This is a public working Electron prototype; the original PRD and concepts are historical references, not the implementation backlog.

## Entry and conflict resolution

`AGENTS.md` is the canonical repository instruction file; `CLAUDE.md` imports it and the planning skill routes here. The active plan/cycle chooses work; source and measured evidence establish what exists. Product decisions record intent, with explicit supersession; archives and test fixtures are never a second instruction queue. If a material contradiction remains, resolve it against the latest user direction and actual implementation, then correct the active document in the same cycle. Do not silently select whichever text permits the easiest change.

Before editing, inspect Git status, branch and applicable directory instructions. Read the affected owner modules and their tests, using `docs/ARCHITECTURE.md` for boundaries. A legacy name, compatibility alias or old proposal renderer is not automatically dead code; trace callers and persisted data before changing it. Keep comments about invariants and reasons; current task status belongs in the cycle, not scattered TODO lists. Do not assert that a repository-wide audit proves every module correct.

`npm run check:cycle` checks the current handoff route, canonical entry points and tracked completion evidence. Stage referenced evidence before marking a cycle done and running its final check; ignored local logs are not delivered proof. Automated checks do not guarantee that an agent follows instructions or that prose is true; review remains required.

## Preserve the product model

- Barkdown stays app-wide. Working folders belong to agents in individual chats. Do not add an active-project selector to the global sidebar or make file navigation silently change an agent's folder.
- Documents are above recent chats. No dedicated Agents section, permanent ready/status row, or Follow toolbar.
- Chat is 60% of the working width by default. Browser-like work tabs occupy the right side and can contain documents, websites, reviews, project files, or side chats.
- Each chat remembers its own tabs, drafts, paths, and agent context. Direct document navigation opens without expanding a chat panel.
- Favorites bookmark individual destinations (D19a supersedes pins). Preserve side chats as full conversations, human-organized Pages and direct revision-checked agent edits with guarded Undo.
- Avoid visible scrollbar tracks and collapsed vertical pane rails. Preserve scrolling and keyboard reachability.
- Reuse Barkpark's real Paper editor and PortableDoc operations. The concept's `contenteditable`, textareas, timers, and simulated saves are not a production editor or runtime.

## Work from the right source

`app/` owns the current implementation. `docs/PLAN.md` and `docs/plan.json` own the delivery direction: profile isolation, one note engine, recovery/portability, optional sync, then ordinary installation. Concepts remain historical interaction references; never replace real behavior with their simulations. `docs/prd.source.html` generates `docs/PRD.md` and the HTML plan. Rebuild generated outputs with `npm run build`.

Types in `docs/contracts/workspace.ts` are proposals. Audit actual upstream APIs and runtime-validate persisted or remote data. Do not invent endpoint support, CRDT guarantees, or save acknowledgements.

Keep credentials and real content out of the handoff. Do not enable public hosting or change repository visibility without a new user instruction. Publishing authorized code changes here is within this repository's intended workflow; credentials and real user content remain private.

## Active delivery rules

- Stage and cycle status live in `docs/PLAN.md`, `docs/plan.json` and `docs/cycle.json`; read them with `npm run plan` and `npm run cycle` instead of restating them here. Legacy editing is retired on macOS; retained originals and rollback evidence remain. Retirement implementation does not establish A2 acceptance. The blocked legacy CI issue is a separate release gate. Consult `docs/ACCEPTANCE.md` for measurable exits and `docs/VALIDATION.md` for actual evidence.
- Profile ownership is distinct from per-chat working folders. Capture profile identity in documents, tabs, drafts, favorites, caches and runs; switching must not rebind work or substitute same-slug content.
- Preserve source data and backups. Do not retire the legacy editor/store until migration comparison, interruption/resume and rollback are proven. Audit actual export/sync APIs; do not zip a live database and claim portability.
- Keep existing tests and editor matrix as regression gates. Closed issues and prior local passes do not establish a new stage’s completion or upstream merge readiness.
- Archive superseded plans rather than deleting evidence. `docs/archive/` and the old PRD are not executable instructions. Update the active queue, handoff and evidence together.

## Implementation workflow

Use a `codex/` branch for implementation; reuse the current suitable delivery lane before creating another. Do not switch branches or alter unrelated files in the sibling Barkpark checkout. Do not run destructive cleanup commands; use recoverable trash if cleanup is necessary. No production deployment is part of this handoff.

For initial setup or dependency repair, run `npm ci` and install Playwright Chromium. Reuse healthy locked dependencies otherwise; run `npm run verify` at cycle closeout. Add production integration checks as real adapters are built; concept tests alone cannot prove production behavior. Keep CI and generated outputs consistent. Commit and push work, report exact validation and limitations, and update the handoff when a milestone changes status.

Do not install or copy the paid Tiptap Notion template by default. It is an interaction reference. Preserve upstream and dependency licenses when code is introduced.

## Delivery cycles

Use `docs/CYCLES.md` for workflow and `docs/visual/RULES.md` for visual evidence. Keep one plan, one current cycle and one concise handoff. Read archives only for a specific evidence question.

- Before implementation, run `npm run cycle`. Plan one bounded outcome in `docs/cycle.json` with a stopping condition and validation budget. Follow [preflight](docs/CYCLES.md#preflight-and-integration-first) and record affected boundaries, adjacent checks and ready-checkpoint proof. Resolve or assign integration blockers before expanding dependent work.
- [Finish before expanding](docs/CYCLES.md#finish-before-expanding). After targeted acceptance, prioritize validation and integration. Return extra features to the plan. A local pass or pushed branch alone does not deliver the checkpoint.
- [Stop on failed checks](docs/CYCLES.md#execute-checks-without-losing-the-failure). Prove the action with a scoped assertion before expensive capture. Complete the visual smoke journey and area README edits first. Never weaken a gate. During CI, do authorized independent review and check before pushing again.
- [Checkpoint](docs/CYCLES.md#keep-a-checkpoint-while-working) after meaningful changes, failures and blockers, and before yielding. Link evidence, name uncommitted and untested work and give the next action. Report measured time and token usage when available. Label estimates.
- [Closeout](docs/CYCLES.md#close-with-a-repository-truth-pass) requires tests, repository truth and screenshot review. For app changes, commit implementation, capture screenshots, then commit evidence. Require proof before marking a cycle or stage done. Archive the completed cycle before replacing it.

Keep `main` plus at most three active delivery branches per repo. Record temporary exceptions with owner, reason and next review in the handoff. At closeout inventory local and remote branches, worktrees and tasks. Check remote tips and open PRs before retiring merged branches. Cherry-picks do not prove a merge. Preserve unique commits, dirty files and evidence. Leave other contributors’ checkouts and PRs alone.

[Replace superseded instructions](docs/CYCLES.md#keep-one-source-for-each-claim). Move completed tasks out of the active queue. Check references and preserve recoverable history before removing dead code or docs. Record remaining clutter and the next cleanup action even with a clean Git status.

## Writing and presentation

Show README readers what changed, what works, the current obstacle and the next observable result. Link reviewed evidence and state limits. Maintain the estimate in `docs/PLAN.md` and its dated README summary under [effort-weighted progress](docs/CYCLES.md#effort-weighted-progress). Review at entry, material changes and handoff. Explain movement in either direction. Learning and estimated progress never grant acceptance.

Keep public-facing docs and replies short, direct and calm. Lead with the useful result; cut repeated status, slogans, procedural narration and defensive caveats. Link detailed evidence instead of reciting it. Keep material limits clear. Root README is a quick introduction, not a handoff or validation log.

Use dark-mode screenshots and recordings by default. Light mode needs a specific purpose, such as contrast review, theme comparison or a light-theme bug; say why in the caption. Follow `docs/visual/RULES.md` for capture and evidence requirements.

## Desktop demos (permanent, 17 Dec 2026 at 13:10 CET)

Barkdown demos and all similar screenshot, screen recording or desktop-control demos run **only on Mac mini** (`mac-mini`). This includes windows, focus, mouse and keyboard, across projects and tools, even in a browser. Check the actual payload before dispatch. A task named `parity` running `node app/tests/editor-images.live.mjs` launches Electron. Use the [demo gate](scripts/README.md#desktop-demos) for the whole job.

This rule supersedes previous Air routing and the Mini ban only for demos. Never fall back to Air or Studio. Wait if Mini is unavailable, busy, locked or lacks permissions. Leave the watcher, both no-browser markers and privacy settings untouched. Ordinary browser tests remain off Studio and Mini. Normal coding and MinMacs `mm` + `gui` routing to Air or hosted macOS are unchanged.

One addition, 22 Dec 2026: the README's status pictures may also be taken on a Mac that GitHub owns, through the hand-started [status-shots workflow](scripts/README.md#status-pictures-on-githubs-mac). No Mac of ours opens a window for it, and our own Actions runners refuse.

## Visual tripwires

Follow `docs/visual/RULES.md`. App/dependency/capture changes require `visual:capture`, `visual:compare`, actual agent/human image inspection and explicit `visual:approve`, plus behavior tests. Never auto-accept a visual baseline or remove old evidence to pass CI. Review intermediate frames, geometry, narrow layouts and the code-area README changelogs. Keep live Paper evidence distinct from deterministic fixture tours. Existing `shots` freshness rules still apply.
