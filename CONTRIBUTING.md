# Working on Barkdown

Start with the [active plan](docs/PLAN.md), [agent instructions](AGENTS.md) and [accepted decisions](docs/DESIGN-DECISIONS.md). P1 is accepted; P2 moves ordinary notes onto the Paper engine. The [handoff](docs/NEXT-AGENT.md) identifies the relevant source files and first proof to build.

## Prepare the workspace

Use Node 22.13.1+ and npm 11 with a desktop session. Apple silicon runs on a packaged local runtime; Windows needs a built Barkpark checkout. These installation commands are for initial setup or dependency repair; reuse healthy locked installs otherwise. Follow the [toolchain and integration preflight](docs/CYCLES.md#preflight-and-integration-first) before expensive checks.

```sh
npm ci
npx playwright install chromium
npm --prefix app ci
cd app
npx install-electron --no
cd ..
npm run doctor
npm run plan
npm run desktop
```

The desktop runs with existing Claude Code/Codex logins or an API key configured in Settings. Paper editing requires a connected Barkpark. On Apple silicon `npm run desktop` fetches the packaged runtime at `app/BARKPARK_REF` into `runtime/` and starts Electron with `BARKDOWN_CARRIED_RUNTIME` naming it; `npm run doctor` reports whether it is in place. Only darwin-arm64 is published, so on Windows and Intel Macs the doctor runtime row is expected to read FAIL, and doctor to exit 1, unless `BARKDOWN_CARRIED_RUNTIME` names a runtime folder or `scripts/build-runtime-release.mjs` has written one into `runtime/` ([details](docs/LOCAL-BARKPARK.md#from-source-on-apple-silicon)). On Windows, managed local startup requires a built Barkpark checkout and the Windows toolchain: [runtime setup](docs/LOCAL-BARKPARK.md). No production data or provider login is required for the default scripted regression suite.

## Choose a slice, keep its evidence

1. Pick the next unblocked stage with `npm run plan`, or follow the user's explicit scope. Read its acceptance scenarios before implementation.
2. Work on a `codex/` branch. Keep unrelated working changes intact. Use isolated user-data folders and owned runtimes for persistence tests.
3. Change the actual owner: desktop/profile behavior here; PortableDoc, schema, reader and shared editor contracts in Barkpark with upstream review and gates. Audit APIs instead of guessing them.
4. Run the checks relevant to the change and record results and limitations. Update the handoff and queue when stage status changes; do not infer completion from an issue count.
5. Commit and push the implementation and required generated evidence. A source branch is not a merged release.

## Choose the right check

| Command, from repository root | What it proves |
|---|---|
| `npm run verify` | Roadmap integrity, documentation links, types, generated sources, screenshot provenance and historical concept tests. It runs `npm run build`; commit the regenerated `docs/PRD.md`, `preview/` and `evidence/artifact-manifest.json` with your change, because CI fails when they differ from source |
| `npm run check` | The fast gate inside `verify`, without the build or concept tests: types, demo names, `scripts/check.cjs` (local links, source references and fresh status screenshots; a commit under `app/main` fails here until it has a `uiExemptions` row in `docs/images/status/manifest.json` or new pictures), roadmap and release-script tests, `check:cycle` and the visual checks |
| `npm test` | Concept and handoff checks only (`scripts/test.cjs`); logs land in `test-results/` |
| `npm run check:cycle` | The current cycle record, handoff route and its tracked evidence paths |
| `npm run preview` | Serves the built `preview/` on `127.0.0.1` (port 4173, or `PORT`) for a look in a browser; proves nothing by itself |
| `npm run test:desktop` | Builds the renderer, then runs desktop unit and Electron regression suites: `app/tests/lib/test-chain.mjs` runs every `app/tests/*.test.mjs` by name, then the journeys it lists, and stops at the first failure. A new test file joins by its name, with no edit to `app/package.json`; the files it leaves out are on its skip list, each with its reason. `node tests/lib/test-chain.mjs --list` (from `app/`) prints the steps |
| `npm --prefix app run test:local` | Real isolated database/runtime startup, recovery, Paper save and restart on Windows, macOS or Linux (`local-barkpark.live.mjs` on ports 4549/5549 defaulting to `../barkpark-worktrees/barkdown-ref`, and `local-barkpark-ui.live.mjs` on ports 4548/5548 defaulting to `../barkpark-editor` beside this repository); set `BARKDOWN_TEST_BP_SOURCE` to point both at one built checkout |
| `npm --prefix app run test:parity` | Live editor/server comparisons; reaches only a loopback Barkpark the run started itself, named by the runtime record in `BARKDOWN_OWNED_RUNTIME` (written by `app/tests/ci/boot-barkpark.sh` or `app/tests/status-shots-isolated.mjs`), with no override |

On a pull request, Verify repository (`verify.yml`) always runs. Desktop suite (`desktop.yml`) runs only when the pull request touches `app/**`, `package.json`, `package-lock.json`, `scripts/playwright-electron-focus.cjs`, `scripts/demo-names.cjs`, `scripts/record-validation.cjs`, `docs/migration/**`, `docs/editor-consumption-audit.json`, `docs/third-party/paper-editor/**` or `.github/workflows/**` (Windows on every matching pull request, plus macOS on `train/*` branches or with the `macos` label; Linux runs weekly and on dispatch), so an ordinary documentation-only pull request waits for Verify alone. Editor parity (`parity.yml`) reports `parity-gate` on every pull request, and a repository ruleset will require it. It boots a local Barkpark and runs the parity rows only on a pull request that touches `app/BARKPARK_REF`, the vendored editor in `app/renderer/vendor/`, the package manifests (`app/package.json` and both lockfiles), Barkdown's editor host and save path (`canvas-bundle.js`, `tabs/paper.js`, `paper-notion.css`, `app/shared/`, `main/barkpark.js`) or the rows and what they run (the runner, `app/tests/lib/`, `app/tests/helpers/`, `app/tests/fixtures/`, `app/tests/ci/`, the visual fixture modules, `bp-runner.test.mjs`, the journey); the list is in its `changes` job. Otherwise the rows run weekly or on dispatch. A retargeted base reruns the gate; a title or body edit reruns nothing and cancels nothing, and its `parity-gate` repeats the newest real run's result for the head commit. `parity-gate` passes when no such path changed and otherwise only when the rows passed; the rows' table is in the run's summary. The same workflow runs the two-way sync acceptance (`app/tests/sync-two-way.integration.mjs`: two local Barkpark runtimes, a "cloud" and a "laptop", on Linux without Electron) on a pull request that touches the sync code (`app/main/sync-*`, `store.js`), the runtime launcher it boots both servers with, the test or its Barkpark pin `app/tests/sync-two-way.barkpark-ref`, and weekly. It is a normal check, not required, and `parity-gate` does not wait for it. Visual candidates (`visual.yml`) and Terminal on Windows (`terminal-windows.yml`) run only on dispatch. Dispatch them from the Actions tab when a change needs their proof.

Documentation-only changes do not require a live provider run. Mocked orchestration is not proof of real storage, cloud sync or cross-machine portability. Keep failing cases visible with their tested baseline.

For changes under `app/main`, `app/renderer` or `app/shared`: commit the code, run `npm --prefix app run shots`, then commit the updated screenshots, manifest and README links. A commit confined to `app/main` may instead add a `{commit, reason, date}` row under `uiExemptions` in `docs/images/status/manifest.json`; renderer and shared changes always need fresh screenshots. Do not alter old screenshots to imply a new capability; the gallery shows the actual app. Edit `docs/prd.source.html` rather than generated `docs/PRD.md`/`preview/prd.html`, then run `npm run build`.

## Preserve the product and the data

Profiles own library/account data; working folders belong to individual chats. Switching views must not rebind runs. People organize Pages. Side chats are full saved conversations. Direct agent document edits retain revision checks, human takeover and guarded Undo.

Migration needs a recoverable source, stable identity mapping, comparison and interruption/rollback proof before the old editor/store is retired. Never silently switch the CLI server, stop shared services, kill unrelated processes, commit credentials, change repository visibility or deploy production as part of routine work.

Keep credentials and real user content private; preserve [third-party notices](THIRD-PARTY.md). Historical plans remain in [the archive](docs/archive/README.md), not the active queue.

## Work in delivery cycles

Follow [the cycle protocol](docs/CYCLES.md), the single workflow reference for outcome budgets, proportionate validation, concise handoffs and repository truth. Run `npm run cycle` to find the current bounded goal, acceptance and handoff. Checkpoint during work and before yielding; close with tests, a repository truth pass and screenshot review. Root verification checks cycle structure, but cannot certify prose or replace real integration proof.

## Review what the code looks like

Use the [visual health pages](docs/visual/README.md) and [capture/review rules](docs/visual/RULES.md). Run `npm run visual:capture`, `npm run visual:compare`, inspect the actual report images, then explicitly approve with `npm run visual:approve -- --reviewer "Your name or agent" --note "What changed and what was checked"`. `npm run visual:retain` inventories older pictures in place without deleting or rewriting them. `npm run check:visual` rejects stale source fingerprints or altered evidence. New visible journeys require corresponding motion evidence and behavior checks; CI never blesses differences automatically.
