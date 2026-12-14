# Scripts

## Root npm commands

Run each from the repository root with `npm run <command>` (`npm test` for `test`).

| Command | Runs | What it does |
| --- | --- | --- |
| `build` | [build.cjs](build.cjs) | Regenerates the PRD, HTML plan and concept previews. |
| `postinstall` | [playwright-electron-focus.cjs](playwright-electron-focus.cjs) | Runs after install; stops Playwright's focus emulation under Electron. |
| `preview` | [preview.cjs](preview.cjs) | Serves the built concept previews on a local port. |
| `plan` | [next.mjs](../.claude/skills/plan-followup/scripts/next.mjs) | Prints the active plan queue. |
| `check` | TypeScript, [check.cjs](check.cjs) and the script tests | Type-checks, runs the repository and script tests, then `check:cycle` and `check:visual`. |
| `test` | [test.cjs](test.cjs) | Runs the concept and handoff suites, logging to `test-results/`. |
| `verify` | `build`, `check`, `test` | The cycle closeout check, in that order. |
| `cycle` | [cycle.mjs](cycle.mjs) | Shows the current cycle's delivery phase, owner and remaining work. |
| `check:cycle` | [check-cycle.mjs](check-cycle.mjs) | Checks the cycle record, handoff route and agent guidance. |
| `desktop` | `app` `start` | Builds and starts the Electron app. |
| `doctor` | `app` `doctor` | Checks the desktop app can start, without opening it. |
| `test:desktop` | `app` `test` | Runs the desktop app's unit and live tests. |
| `test:canvas-candidate-restore` | `app` build, then its live test | Checks the canvas candidate restores. |
| `test:paper-candidate-baseline-save` | `app` build, then its live test | Checks the Paper candidate's baseline save with isolated screenshots. |
| `visual:capture` | `app` build, then [visual-capture.mjs](../app/tests/visual-capture.mjs) | Captures the app screenshots. |
| `visual:compare` | [visual.mjs](visual.mjs) `compare` | Compares captures with the approved baseline. |
| `visual:approve` | [visual.mjs](visual.mjs) `approve` | Records an explicit approval of reviewed captures. |
| `visual:retain` | [visual-retain.mjs](visual-retain.mjs) | Inventories older visual evidence in place, without deleting it. |
| `check:visual` | [visual.mjs](visual.mjs) `check` and [visual-retain.mjs](visual-retain.mjs) `--check` | Tests the visual tools and checks approvals and retained evidence. |

## Plan and roadmap checks

`npm run check` runs these through `check-plan.mjs` and `check:cycle`.

- [plan.mjs](plan.mjs) loads and validates `docs/plan.json` (IDs, statuses, evidence, dependencies, no cycles) and picks the next ready stage. `plan`, `cycle` and the checks share it.
- [check-plan.mjs](check-plan.mjs) checks every stage and gate has its acceptance and roadmap entry and in-repo evidence, tests stage selection, then runs `generate-roadmap.mjs --check`.
- [agent-guidance.mjs](agent-guidance.mjs) checks `CLAUDE.md` stays a thin import of `AGENTS.md`, the entry files route to their targets, `docs/NEXT-AGENT.md` links the current handoff and a done cycle's evidence is tracked. `check-cycle.mjs` calls it.
- [generate-roadmap.mjs](generate-roadmap.mjs) writes `docs/images/roadmap.svg` and `docs/ROADMAP.md` from the plan; `npm run build` runs it. With `--check` it writes nothing and fails if either file is stale. Root and output default to this repository and its `docs/images/roadmap.svg`; an unknown flag or a third path exits 2.

  `node scripts/generate-roadmap.mjs [--check] [root] [output.svg]`

## Runtime build helpers

[build-windows-app.mjs](build-windows-app.mjs) builds a local unsigned x64 NSIS engineering installer from an explicitly selected pinned runtime and reviewed file inventory. It refuses existing or linked outputs, mismatched bytes/architecture/pin and installed PostgreSQL state. The [packaged-source guard](../docs/cycles/evidence/C106/input-guard-01/README.md) also refuses untracked and Git-ignored source inputs before and after assembly; only four known regenerated renderer files are allowed. It preserves the manifest's existing resources, disables publishing and signing, and retains build/resource/checksum receipts. [terminal-notices-windows.mjs](terminal-notices-windows.mjs) now verifies the installed lock/manifest and actual 22 native hashes before output, carries the four sealed original texts with explicitly incomplete attribution, and checks actual packaged native/text bytes after assembly. Altered/native-extra/linked inputs refuse. This does not close all source/notices/CRT obligations. The installer selects per-user installation, leaves profile data on uninstall and does not start the app after assembly. These are configuration and payload checks; [actual build and extraction proof](../docs/cycles/evidence/C106/installer-05/README.md) does not establish installed-machine behavior, prerequisite closure or A5 acceptance.

[npm-notices-windows.mjs](npm-notices-windows.mjs) binds the two locked Codex/Webhooks packages to all 11 installed publication files and five actual archived code files, and carries three qualified original texts under `licenses/app-npm`. It refuses altered identities/code/text, links, extra files and forged attribution. Webhooks uses the library MIT original; its repository Apache text stays separate reference context. [Entry and publisher-file proof](../docs/cycles/evidence/C106/npm-consumer-entry-01/entry.json) and [actual adapter/refusal proof](../docs/cycles/evidence/C106/npm-consumer-controls-01/result.json) now have [fresh actual installer proof](../docs/cycles/evidence/C106/installer-05/README.md). Lazy-val, native-platform/embedded/source, CRT and clean-machine acceptance remain open.

14 December 2026: a stage may now show separate tracks. Installation renders as two columns, Mac distribution (signed, notarized nightlies) and Windows installer (blocked on signing and a clean machine), so one platform's blocker no longer hides what the other ships. Cloud sync rows link the merged sync tests and stay in progress until A4's two-device proof is recorded; evidence outside `docs/` links with `../`. Plan stages and statuses are unchanged. The regenerated SVG was checked by `--check` and XML parsing only; it was not inspected in a browser.

16 October 2026: roadmap summaries distinguish measured cache/checkout gaps and bounded private-candidate proof from delivered capability, and replace stale source/hosted-CI status. The generated dark roadmap was inspected at 1760×1130; application capture inputs are unchanged. [Evidence](../docs/cycles/evidence/C108/guard-held-01/roadmap-review.json).

The Windows reader builder in [runtime-wasm-assets.mjs](runtime-wasm-assets.mjs) archives the pinned Barkpark source, requires its Go version, builds into a new owned directory, checks gzip/loader identity and runs the upstream reader smoke tests. It retains source and compiler hashes in its report. Existing output refuses rather than being overwritten.

Go VCS stamping is disabled because the archive has no repository metadata: otherwise Go can record the surrounding Barkdown checkout. [Two-parent build proof](../docs/cycles/evidence/C098/reader-vcs-repair-review.md) compares complete WASM/gzip/loader hashes and reproduces the old defect with a control build. This repairs future reader builds; the previously tested carried runtime remains unchanged.

[build-runtime-release-windows.mjs](build-runtime-release-windows.mjs) consumes these assets when assembling a fresh Windows release. Full notices, prerequisites and ordinary installation remain separate gates in [C098](../docs/cycles/C098-windows-packaging.md).

[audit-runtime-notices-windows.mjs](audit-runtime-notices-windows.mjs) can bind the reviewed reader originals through the optional `reader` field in retained provenance. [reader-notices.mjs](reader-notices.mjs) checks the pinned source/compiler/module/text declaration and actual complete asset variant; unknown or altered inputs refuse before output. [Real audit and refusals](../docs/cycles/evidence/C098/reader-binding-review.md) retain all previous notices and nineteen reader originals. Missing reader provenance keeps the frontend gap explicit; this audit remains incomplete distribution preparation.

The P5 roadmap detail links the reviewed complete LiveView client/source correspondence; the active cycle retains the original compiler/configuration mismatches and notice limits. No runtime or renderer bytes changed in that evidence checkpoint.

The Windows notice audit accepts optional reviewed LiveView inputs through `liveview-notices.mjs` and its whole-client/source/compiler/20-input/two-original pin. It binds both complete notices to actual client bytes, refuses changed or unknown metadata before output and preserves old inputs with explicit gaps. Full embedded/frontend/native/source and installation closure remains separate.

The Windows auditor uses `client-notices.mjs` to bind optional reviewed Phoenix/xterm whole bundles and three package originals. Phoenix source reproduction stays distinct from published xterm dist-byte concatenation; unknown metadata, assets and original bytes refuse before output. Reader and LiveView associations remain separate. Broader editor/font/player/embedded/native/source and installation obligations remain open.

The offline runtime auditor binds all three measured Paper assets, six fonts and both player assets through `frontend-notices.mjs`. Its fixed graph preserves 45 named package roots, including both nested/root highlight.js versions, and 51 whole original texts. Published dist, font reproduction and selected Paper compilation have separate limits; this adds no installer or complete distribution approval.

Resolve each compiled input through its nearest package.json with a package name; ESM format-only package scopes are not dependency roots. Preserve the full installed root path as well as name/version: nested and root packages can share original text while remaining distinct compiled inputs.

Before source-bound checks, ensure generated code uses LF and compare staged owner bytes to the tested bytes. A trailing newline normalized only by Git can invalidate a raw source receipt even when JavaScript behavior is unchanged.

The retained fixed VC candidate graph separates measured package-import roots from optional candidate modules and unresolved external/API-set names. Native/parser table equality supports static correspondence; it does not establish a loader search path, runtime minimum, ABI or installation subset. No production arbitrary-PE graph API was introduced.

[vc-runtime-registration.mjs](vc-runtime-registration.mjs) interprets explicitly captured x64 HKLM registry views offline. It requires typed values and coherent numeric tuples, preserves missing/incomplete/unreadable/conflicting states and leaves minimum/loader/installation unknown. It performs no registry or application/installer operation. Native developer-host observation and captured-input refusal proof are in the [VC preparation review](../docs/cycles/evidence/C098/crt-detection-review.md). When adding a root check, prove that intentional package.json command delta separately from unchanged prior source owners.

For new raw evidence folders, set -text before first staging. If attributes change after staging, Git may keep an unchanged-stat cached blob: refresh that owned entry explicitly under text:unset and compare its bytes. Retain original diagnostics and normalized index controls; style checks apply to authored source/prose while raw evidence is verified by exact bytes. Use saved scripts and stop dependent commands on every failure.

The fixed Windows loader evidence review compares whole ordinary and delayed import tables against native dumpbin. Delay metadata and address-prefixed named/ordinal rows differ from ordinary tables; unfamiliar forms refuse and retain raw bytes. Selected LoadLibrary/GetProcAddress/directory-policy references are not executed callsites or parameter/flag/loaded-path proof. The [clean-machine contract](../docs/cycles/evidence/C098/loader-review.md) remains unexecuted.

Before broadening a selected native-table parser, inspect a full measured image fixture with ordinary and delayed named/ordinal rows. Earlier narrow correspondence cannot establish unexamined table syntax. Compare every interpreted symbol to the independent PE table and preserve failures instead of concluding that an unparsed API is absent.

The [owned runtime module evidence](../docs/cycles/evidence/C098/modules-review.md) guards explicit process identities before sampling module paths and current disk bytes. These are not mapped-memory hashes or complete loader proof. Before an expensive native journey, read the actual pinned bundle manifest and publish validation contract: this checkpoint retained a short-rationale refusal and an invented-vector-extension refusal before using the supported citext/pg_trgm/pgcrypto contract. No extension is copied or installed to make a fixture pass.

With a synthetic Windows device environment, explicitly set PSModuleAnalysisCachePath to an owned data path. PowerShell may otherwise write its analysis cache relative to cwd; retain and identify an unexpected artifact before moving it recoverably. The module observation checkpoint preserves that exact sole cache and its timestamp/hash receipt.

[Carried Argon2/ExPTY evidence](../docs/cycles/evidence/C098/nif-review.md) distinguishes exact packaged module loading/API observations from ExPTY lifecycle acceptance. Synthetic terminal children receive a fixed environment whitelist, owned cwd/cache and a nonce-based readback. A probe must record missing callbacks and unsupported kill returns rather than promoting basic I/O to lifecycle success. Read the actual receipt shape when reviewing metadata; the wrong top-level launcher lookup and its local replay remain retained.

[windows-sandbox-baseline.mjs](windows-sandbox-baseline.mjs) prepares a baseline-only .wsb configuration in a new absolute local folder. It maps only its collector read-only and its new output writable, disables network/clipboard/device sharing and never launches a guest. Existing output, junction ancestors, environment macros and overlapping maps refuse. [Native host and configuration review](../docs/cycles/evidence/C098/baseline-review.md) verifies the collector, typed CRT contract and output preservation; guest execution remains unproven.

The read-only collector records selected OS/virtualization/feature fields, both explicit CRT registry views, fixed system-file hashes/signatures and executable presence on PATH. It does not execute discovered tools or decide a supported minimum. The role is a caller label, never clean-machine proof. This host currently has Sandbox disabled and Hyper-V enabled; feature activation, guest media and effective guest policies require a separate checkpoint.

For local Hyper-V preflight, discover the actual versioned native module before declaring it unavailable and target the local computer explicitly. A sparse child environment can produce ArgumentNullException before authorization is evaluated; preserve structured diagnostics and use a fixed metadata whitelist. [Guest availability review](../docs/cycles/evidence/C098/guest-review.md) records the original probes and final permission denial. Empty filtered provider responses do not establish that no guests/images exist, and a module import does not authorize operating a guest.

For native PTY lifecycle review, trace configurable backends invoked through apply/3 as well as direct API references. Check explicit child PID absence before measuring the surviving host; sample again after all wrapper stops. [Carried resource review](../docs/cycles/evidence/C098/pty-resources-review.md) keeps callback, OS exit, wrapper stop and host cleanup as distinct observations. CPU ticks divided by monotonic elapsed time are logical-processor equivalents, not whole-machine usage or allocation attribution.

The [isolated ExPTY prototype](../docs/cycles/evidence/C098/pty-lifecycle-review.md) retains actual Release/BEAM compiler inputs and failure probes without adopting them into the runtime. Compile fixture helpers before expensive native launch: AST parsing alone misses macro errors. Verify boot-preloaded module identity, physical file identity for canonical/8.3 paths and actual JSON atom serialization. Mark skipped closed-API calls false when the wrapper is already dead; keep OS absence, callback and native cleanup evidence distinct.

[Fresh packaged ExPTY candidate](../docs/cycles/evidence/C098/pty-package-review.md) keeps complete runtime byte identity and relevant source/license copies separate from app acceptance. Prove the actual packaged native binding and real Electron save/restart/recovery before broad capture. An asynchronous module observation can race normal quit; retain that failure and do not infer a loaded module. Full standard captures stay separate from actual packaged Paper/reader evidence.

[demo-identity.cjs](demo-identity.cjs) holds the one made-up person and workspace that demo pages show. The concepts carry `{{demo.*}}` tokens that [build.cjs](build.cjs) fills into the previews, and the status screenshots take their quote attribution from it. [demo-names.cjs](demo-names.cjs), run by `npm run check`, reads each badge, avatar, byline, workspace title and quote attribution whole (all its text, plus aria-label and title) and allows only the demo forms it lists. A page that no longer shows a place it should fails, as does an unfilled token in a built preview. The status screenshots' published quote attributions are judged the same way. It is an allow-list: it never names what to refuse. A name held in script data is not read.

## Editor pin and notices

[bump-barkpark-ref.mjs](bump-barkpark-ref.mjs) moves the Barkpark pin in `app/BARKPARK_REF` to a merged upstream commit and rewrites the recorded source commit in the editor provenance, consumption audit and notices manifests. It refuses when a consumed or preserved editor asset differs at the target, unless the move is declared an editor upgrade with a rebuilt bundle that matches the committed one byte for byte. A changed dependency lock needs the full notices procedure. Without `--write` it only reports.

```
node scripts/bump-barkpark-ref.mjs <upstream-worktree> <commit> [--write]
node scripts/bump-barkpark-ref.mjs <upstream-worktree> <commit> --editor-upgrade --built <rebuilt bundle.js> [--write]
```

`<commit>` is a full 40-character lowercase sha.

[editor-notices.mjs](editor-notices.mjs) reproduces the editor's third-party notices in `docs/third-party/paper-editor/` from its locked installed dependency closure; `--verify` instead checks the retained notices, lock and bundle hashes against the upstream worktree. It refuses to overwrite a different retained notice.

```
node scripts/editor-notices.mjs <upstream-worktree> [--verify]
```

[collect-runtime-notices.mjs](collect-runtime-notices.mjs) writes `docs/third-party/runtime/NOTICES.md` and one licence text per component for what a built runtime folder carries. It refuses incomplete inputs before removing the existing notices; a component without a findable licence text is listed as such.

```
node scripts/collect-runtime-notices.mjs <runtime folder> <barkpark checkout>
```

## Media observations

[media-ownership-observations.mjs](media-ownership-observations.mjs) compares explicitly supplied raw row/file observations. [report-media-observations.mjs](report-media-observations.mjs) reads one bounded JSON input and creates one new absolute output path; existing output refuses. It operates on the observation files only. The report preserves stored physical keys, raw scope, null-key fallback, unclaimed/unobserved/absent/uncertain files and potential aliases, always partial and without recovery/deletion authority. [Actual observations and refusal proof](../docs/cycles/evidence/C101/review.md) retain the input format. A trusted full database/filesystem/exclusion collector and durable media repair are not implemented.

Run `node scripts/report-media-observations.mjs <absolute-input.json> <new-absolute-output.json>`. Do not label targeted/public metadata or a current hash as complete ownership, historical intent or authenticity. Unknown/malformed/unsafe values, invalid UTF8 and exhausted bounds refuse before output. Region ownership is checked before absence; cache/unknown absence cannot assert missing originals. Unrelated raw row columns are not echoed into reports.

Before a new observation parser reaches broad verification, review region ownership and lossless decoding against raw inputs and run explicit refusal cases. A helper default can hide an intentionally absent field; construct that value explicitly. C101 retains the original fixture and semantic regressions rather than treating its earlier root passes as final-source proof.

[media-row-snapshot.mjs](media-row-snapshot.mjs) builds static schema-qualified SQL for one repeatable-read, read-only transaction and interprets its raw rows, schema/count, opaque directory bytes, transaction identity and UTF8 declarations. It pins client encoding; callers must independently bind the actual owned cluster, enforce stable exclusion and decode transport with fatal UTF8. No arbitrary SQL endpoint or connection owner is added. Exhausted bounds retain an explicit incomplete prefix. Even completeRows is database rows only, never a complete filesystem inventory or recovery authority. [Actual Windows proof](../docs/cycles/evidence/C102/review.md) distinguishes three API originals from 10,001 deliberately seeded metadata-only rows, and holds/restarts without recover/reopen.

[windows-media-file-observation.mjs](windows-media-file-observation.mjs) observes one explicitly supplied offline NTFS key using a bound root identity and a static [native helper](windows-media-file-observation.ps1). It checks final handle paths, links, volume/type, size, timestamps and ancestor state around a bounded SHA256 read. Reparse/offline/case aliases/hardlinks and byte limits stay unsupported; sharing/native failures stay unreadable, and only a missing open beneath a bound root becomes absent. Input/transport is strict, private PowerShell cache directories are retained, and media is never created/deleted/rewritten. Root/region are caller declarations; there is no whole-tree/runtime exclusion/deletion or recovery authority. [Native Windows checks and retained originals](../docs/cycles/evidence/C103/review.md) describe the measured scope and race/remote/production limits.

C103 also retains a controlled pause-only native probe: sharing blocks ordinary writes/renames/new links but allows write-time metadata changes. Before/after metadata comparison must retain changed/uncertain observations with no digest; sharing alone is not a whole-runtime lease. Other filesystems and remote/recall behavior remain unaccepted despite conservative native flags.

[media-delete-intent.mjs](media-delete-intent.mjs) prepares a versioned SQL journal entry containing the authoritative media row and supplied native observation. It supports caller-owned transactions and rejects mismatched keys, size, competing operations and changed-row retries. Prepared means neither logical nor physical deletion. It has no connection owner, endpoint, production migration, durable address reservation or recovery authority. [Current checkpoint](../docs/cycles/C104-media-delete-intent.md) retains actual isolated PostgreSQL proof separately from server/API integration.

The [three remaining PostgreSQL DLL source review](../docs/cycles/evidence/C106/pg-components-01/README.md) separates source export/companion correspondence from exact compiled version. Pg_magic_func is inspected statically, never invoked; ABI18 and null module/version fields cannot establish an extension release. ICU testplug's source conditional, project/PDB association and zero exports stay distinct from any claimed compiler flag. Original raw files are hash/roundtrip preserved; production audit gaps remain open.

The current roadmap names audited writer doors, matching the bounded admission evidence and remaining writer/media reconciliation limits. It does not assert a repository-wide writer audit. Active G2 text records tested candidates and pending enforcement separately.

[prepare-gnu-sources.mjs](prepare-gnu-sources.mjs) prepares a separate private engineering source-input folder from explicit retained libiconv/gettext archives, original-text root, reviewed PostgreSQL root and unused output. It checks two full archive hashes, two DLL hashes, 15 originals and the reviewed package marker, reads only selected inputs, refuses links/changed/unknown/existing/overlapping inputs before output, and verifies the written bundle independently. [Controls and actual adapters](../docs/cycles/evidence/C106/gnu-source-controls-01/README.md) distinguish receipt tests from real byte checks; [actual private output](../docs/cycles/evidence/C106/gnu-source-bundle-01/README.md) independently verifies all 19 files and six mutated-output refusals. No archive/native code is executed or downloaded, no carried DLL is copied into the source folder, and this is not a corresponding-source offer, vendor patch/relinking or A5 acknowledgement.

The retained C106 engineering result is [archived npm-code correspondence](../docs/cycles/evidence/C106/npm-code-01/README.md): 5887 files/134 package roots, with 5754 direct matches and 133 exact transforms by the installed locked-version helper. Each package has one consistent source candidate; 43 contributor-metadata removals remain explicit. Actual installer/lock/source and all app/capture inputs stay unchanged. Existing [Codex/Paper](../docs/cycles/evidence/C106/provider-ui-edit-01/README.md) and [guarded human Undo](../docs/cycles/evidence/C106/undo-native-01/README.md) journeys retain their bounded proof; no new stage acceptance.

[Locked publisher-package comparison](../docs/cycles/evidence/C106/npm-publisher-01/README.md) now accounts for all 5,887 carried npm files: 5,752 direct publisher members, 133 byte-exact manifest transforms and two documented x64 console-binary relocations. All 133 cached tarballs match lock integrities; raw mismatches and immutable inputs remain. Corpus 1,284 ms/classification 210 ms. This is package provenance, not vendor authentication, complete source/notices/relinking, CRT or installation acceptance. P5 stays outside the unchanged migration effort basis.

[windows-media-custody.mjs](windows-media-custody.mjs) and its native PowerShell adapter prove an internal one-file NTFS custody boundary. The caller supplies an explicit observation and separate same-volume quarantine root. A sealed pre-move record and held source handle precede a no-replace rename; bounded read-only inspection distinguishes an unmoved original, retained custody, a later replacement and uncertainty. Neither a supplied intent nor a custody result grants server/recovery authority. There is no purge or HTTP/runtime adoption. [C108 proof and limits](../docs/cycles/C108-windows-media-custody.md).

The destination directory permits the kernel's FILE_ADD_FILE open while denying directory deletion/rename; the selected file and prepared record deny ordinary writes/deletion. Existing destinations still refuse atomically. This follows [Microsoft's rename target processing](https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-fsa/87f86c9b-6c2a-4803-84b7-131a74a434fa), [rename flags](https://learn.microsoft.com/en-us/windows/win32/api/winbase/ns-winbase-file_rename_info) and [sharing rules](https://learn.microsoft.com/en-us/windows/win32/api/fileapi/nf-fileapi-createfilew). Attribute access is not frozen by sharing, so changed metadata remains a refusal. Process termination is tested; power-loss durability and a complete namespace/runtime lease are not claimed.

## Local receipts

| Tool | Usage | Output |
| --- | --- | --- |
| [chain.mjs](chain.mjs) | `node scripts/chain.mjs [--retry-once]` | Runs `npm run check`, then `npm test` in `app/`, on a clean HEAD; receipt at `.release/chain/<sha>.json` (ignored). See [RELEASE: Phase 1](../docs/RELEASE.md#phase-1--a-release-script-with-the-invariants-this-mac). |
| [run-steps.mjs](run-steps.mjs) | `node scripts/run-steps.mjs <plan.json> <new-output-directory>` | Each step's log plus `result.json` in the new directory; stops on the first failure. See [CYCLES: Execute checks](../docs/CYCLES.md#execute-checks-without-losing-the-failure). |
| [ci-effort.mjs](ci-effort.mjs) | `node scripts/ci-effort.mjs --input snapshot.json`, or `--repo owner/repo --branch branch [--limit 12]`; optional `--output snapshot.json` | Timing summary on stdout; `--output` writes a new snapshot and never overwrites one. A wrong call exits 2; a failed collection, read or write exits 1. See [CYCLES: CI wait](../docs/CYCLES.md#make-ci-wait-useful-and-measurable). |
| [record-validation.cjs](record-validation.cjs) | `node scripts/record-validation.cjs`, after `npm run verify` passes | Reads each concept suite's `test-results/<suite>.log` and writes [evidence/validation.json](../evidence/validation.json) with this machine's environment. |

## Evidence tools

| Tool | Usage | Output |
| --- | --- | --- |
| [redaction-note.mjs](redaction-note.mjs) | `node scripts/redaction-note.mjs`, or import `REDACTION_FIELD`, `REDACTION_NOTE` and `redactionValue` | Prints the fixed `redaction` field sentences (`file`, `video`) and their order as JSON. A record that pins a redacted evidence file carries those sentences, each at most once. |
| [redact-beam-paths.mjs](redact-beam-paths.mjs) | `node scripts/redact-beam-paths.mjs [--dry] FILE.beam...` | Replaces the user folder of local user paths with `<user>` inside compiled Erlang/Elixir evidence modules, in place; `--dry` only reports. Refuses a file when a path remains or sits where it cannot be rewritten. |
| [ci-review-bundle.mjs](ci-review-bundle.mjs) | `node scripts/ci-review-bundle.mjs prepare\|pack <outside-source-directory>`, or `verify <extracted-artifact>` | Used by [visual.yml](../.github/workflows/visual.yml): `prepare` records the starting state, `pack` writes a hashed visual review artifact (never an approval), `verify` rechecks its hashes and links. |
