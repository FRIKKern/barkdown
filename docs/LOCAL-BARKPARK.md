# Local Barkpark runtime

Barkdown owns a real Barkpark process and private PostgreSQL cluster for each local profile. Windows source checkouts remain supported; [C098](cycles/C098-windows-packaging.md) additionally proves the carried Windows release driver without developer PATH. macOS packaged releases use `node scripts/build-runtime-release.mjs <checkout>` ([C086](cycles/C086-packaged-runtime.md)). A release folder must carry the matching native runtime and metadata; Windows installer acceptance remains pending. Profile isolation is accepted; managed-local ordinary Paper notes have human/agent editing and deletion/recovery evidence. Migration acceptance, portability and cloud sync remain unfinished; see [current acceptance](VALIDATION.md).

## From source on Apple silicon

`npm run desktop` goes through `app/scripts/start.mjs`. It uses `runtime/barkpark-<pin9>-darwin-arm64` when that folder holds a release stamped with `app/BARKPARK_REF`, the folder `scripts/build-runtime-release.mjs` writes by default. Otherwise it downloads the `runtime-<pin9>` release asset, checks its SHA-256 and moves it into place. It then starts Electron with `BARKDOWN_CARRIED_RUNTIME` naming the folder, so a profile without a saved Barkpark choice runs on it, as in the installed app. A caller's own `BARKDOWN_CARRIED_RUNTIME` is left alone. `.github/workflows/runtime.yml` publishes the asset when the pin changes on `main`. Until it has, the launcher names the build command and starts the app without a runtime. `npm run doctor` checks Node, Electron and that same runtime lookup, printing one row for each. It exits non-zero when any row fails. Only darwin-arm64 has a published runtime to download. On Windows and Intel Macs the runtime row still passes when `BARKDOWN_CARRIED_RUNTIME` names a runtime folder or `scripts/build-runtime-release.mjs` has written `runtime/barkpark-<pin9>-<platform>-<arch>`; without either it reads FAIL and doctor exits 1, which is expected there. Choose a built checkout in Settings → Barkpark to run the app on it. Doctor does not read that setting.

## Start it from a Windows source checkout

On macOS or Linux, a built source checkout instead uses `mix` and `pg_ctl` from the inherited PATH, falling back to the Homebrew (and, for PostgreSQL, Debian) install locations; a runtime folder that carries `postgres/bin` uses its own PostgreSQL.

1. Prepare a Barkpark checkout with its Windows toolchain and build `api` in the required Visual Studio compiler environment. The launcher uses the Scoop Erlang, Elixir and PostgreSQL installations, avoiding stale system versions. It does not install tools or compile dependencies during desktop startup.
2. In Settings → Barkpark, choose **Local Barkpark**, select that checkout, enable the library and save. Enable fenced writes to edit its papers.
3. Settings reports starting, ready, recovering or failed. **Open data and logs** opens the owned directory; **Retry startup** retries after a failure.

The HTTP port defaults to 4540, PostgreSQL to 5540. Both bind to IPv4 loopback. The persisted `barkpark.local` settings also accept `port`, `pgPort` and an optional PostgreSQL `pgBin` directory. Busy ports are refused; existing services are never adopted or stopped. The development instance on 4000/5432 and the CLI's active server remain unchanged.

Before running checks from a separate shell, verify the actual executable paths and versions rather than assuming the desktop launcher's selection applies there. Use the selected Scoop Elixir/Erlang pair; upstream Bash/Python checks need a working Python invocation inside that shell. Follow the [preflight protocol](CYCLES.md#preflight-and-integration-first) and retain the successful invocation in the cycle evidence.

## Ownership and data

The profile runtime owns PostgreSQL, media, search state, bundle spill files and logs under its store's `local-barkpark/runtime` directory. The older app-wide `local-barkpark/default` directory is an adoption source, not a shared destination for new profiles. Credentials remain in protected settings storage. First boot initializes a password-authenticated cluster, runs Barkpark's own migrations, then its clean seed with a generated admin token that is never printed. Later boots migrate without reseeding. The checkout's development database is never selected.

The source bootstrap overrides the repository and endpoint configuration before starting Barkpark. It uses `mix run --no-start --no-compile --no-halt`; all content operations remain Barkpark's. A per-directory lease prevents concurrent Barkdown owners. A stale lease is retained as evidence, and an already-running orphan database is refused rather than taken over. Recovery after the entire desktop process is forcibly killed is not yet automatic.

Readiness requires completion of migrations/seed, a new PostgreSQL connection executing `SELECT 1`, and operational database, migrations and plugins in `/status.json`. Mail delivery is not required for the local editor. Paper IPC waits for readiness. New agent runs refuse while the local service is unavailable.

Health checks run every five seconds. Three missed checks in a row restart the owned Phoenix process and private cluster, with at most three automatic recovery attempts in a row; a passing health check clears that count. Startup checks inspect new PostgreSQL log output for Windows error 487/shared-memory worker failures. Shutdown uses a scoped `pg_ctl` fast stop, then immediate stop if necessary; it never kills every PostgreSQL process or removes a live pidfile. If shutdown cannot establish that the cluster stopped, ownership is retained and the failure is reported. An explicit retry resets the recovery budget.

Paper recovery preserves the existing canvas. Clean views refresh; failed initial opens retry on readiness. A queued edit waits for restart. An uncertain write retains the existing revision-checked Retry/conflict flow rather than blindly replaying a mutation. Normal app quit waits for its runtime shutdown.

## Verification and remaining scope

For Windows package prerequisite preparation, run `node scripts/audit-windows-imports.mjs <package-directory> <explicit-dumpbin.exe> <new-evidence-directory>`. The [reviewed C098 inventory](cycles/evidence/C098/import-prerequisites-review.md) binds actual packaged bytes, architecture and ordinary/delayed module names; it does not search the developer host for missing DLLs or prove loader resolution. Existing output/link refusals preserve prior evidence. This is not an installer or a complete dependency notice set.

`cd app; npm run test:local` runs `tests/local-barkpark.live.mjs` on ports 4549 (server) and 5549 (PostgreSQL), defaulting to `../barkpark-worktrees/barkdown-ref` beside this repository (matching `node scripts/chain.mjs`), followed by `tests/local-barkpark-ui.live.mjs` on ports 4548 (server) and 5548 (PostgreSQL), defaulting to `../barkpark-editor` beside this repository. Both boot isolated temporary clusters on Windows, macOS and Linux, check authenticated reads, database termination and recovery, restart, Electron paper editing across recovery, Settings status, and quit cleanup, and leave the temporary data for diagnosis. Set `BARKDOWN_TEST_BP_SOURCE` to use another built checkout for both suites. No cloud documents or development database are modified.

`cd app; npm test` includes lifecycle tests for single-flight startup, retry limits, cancellation and ownership refusal. Windows worker-failure detection can be injected in the unit suite; actually provoking OS error 487 is not a reliable test precondition.

Follow the [current handoff](NEXT-AGENT.md) for integration and migration work; the [plan](PLAN.md) owns the remaining recovery, portability, sync and installation sequence. Mac packages carry a runtime; C098 now proves the carried Windows runtime in an unsigned application directory, including generated reader assets, restart and owned recovery. Complete Windows notices, ordinary runtime prerequisites and clean installation remain open. Use disposable profiles and an isolated user-data root for tests; never use a person's library as a runtime fixture.
