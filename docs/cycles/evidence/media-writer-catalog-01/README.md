# Media writer catalog — Barkpark `4b81fc97`

Pending media cleanup must not be fenced or enabled until every place in Barkpark that writes media bytes is known, and the places that cannot be known statically are named. [#204](https://github.com/FRIKKern/barkdown/issues/204) carries that requirement forward from closed draft #81. This directory holds the catalog for current Barkpark main. It is a prerequisite record only: nothing here fences, enables or changes cleanup.

This catalog covers media **bytes** only. Fencing also needs an inventory of media **row** writers: `media_files` rows and pending-operation rows. For example, workspace bundle import writes `media_files` rows that name blob paths. Ecto `Repo` writes are counted here but not cataloged, so this catalog is not the whole prerequisite.

- Source: [FRIKKern/barkpark@`4b81fc97439f96f47c09880d34d35af55e0b2f38`](https://github.com/FRIKKern/barkpark/tree/4b81fc97439f96f47c09880d34d35af55e0b2f38) (main, 10 December 2026), parsed with Elixir 1.18.4 / OTP 27, the pair Barkpark's `.tool-versions` pins.
- [catalog.json](catalog.json) is the full catalog (one entry per line). [summary.json](summary.json) holds the totals, coverage and limits.
- Producer: [`scripts/media-writer-catalog.mjs`](../../../../scripts/media-writer-catalog.mjs) and its [extractor](../../../../scripts/media-writer-catalog/extract.exs). `npm run check` runs [the resolver tests and an artefact consistency check](../../../../scripts/media-writer-catalog.test.mjs). That check is **not** proof the catalog is correct (see [Rerun](#rerun)).

## Result

| | Count |
|---|---:|
| Source files (api/lib, cloud/lib), all parsed | 1,729 |
| Modules / function definitions | 1,829 / 44,885 |
| Alias declarations | 4,931 |
| Syntax call sites | 232,123 |
| Sink calls (file, archive, process, NIF, HTTP APIs) | 362 |
| Media-scoped sinks that write | 24 |
| Writer definitions (direct / all) | 14 / 200 |
| Writer call sites | 725 |

The 14 direct writers are the Local and S3 blobstores (put, delete, S3 cache download and warm, the S3 HTTP request), rendition generate, promote and delete, LQIP cleanup, the dataset-id backfill plan, the Vix `write_to_file` render and the ImageMagick process. The 186 transitive writers include `Barkpark.Media` upload, put-blob and delete paths, both media controllers, Studio field handlers, tenancy dataset delete, workspace bundle import and the stuck-processing sweeper. 474 of the 725 writer call sites are outside media modules, spread over 24 files (44 files hold writer call sites in all).

Every writer and writer call site has a tier:

- **resolved**: reached from a media sink through statically resolved calls only (169 definitions, 630 call sites).
- **behaviour-candidate**: reached only through a runtime receiver whose name/arity matches a `@callback`, for example `impl().put_file/3` reaching `Blobstore.Local` and `Blobstore.S3`. This tier covers the 31 remaining definitions, including every upload path, because `Blobstore` selects its backend at call time.

## Coverage of the categories #81 left open

#81 parsed 42 frozen files and 5 candidate texts and kept raw syntax: 3,296 sites, 1,193 definitions and 153 raw aliases. It left five categories unresolved. This catalog adds a sixth, macro-injected code, which #81 had folded into aliases.

| Category | Resolved here | Still unresolved, listed in `catalog.json` |
|---|---|---|
| Pipeline argument counts | All 21,686 piped calls use explicit arity + 1. For 5,821 of them, the explicit count would have matched a different definition or none. | 0 |
| Field-access syntax | Alias `Mod.fun` without parens is a call (none occur at this commit). 25,196 `value.name` sites are map field access; none matches a writer `name/0`. | 0 listed; the 25,196 are counted, not listed |
| Aliases | All 4,931 declarations expand (`alias`, `as:`, multi-alias, `__MODULE__`, nested-module aliases, `Elixir.`-prefixed names), plus aliases injected by project `use`. | 0 |
| Dynamic dispatch | 51 sites: module attributes bound to a module, literal `apply/3`, GenServer call/cast to a literal module, and Oban `Worker.new` to `perform/1` | **1,604**: 892 anonymous-function calls, 565 runtime receivers (8 with writer behaviour candidates), 123 message sends, 24 `apply` calls |
| Native effects | Plain `File`/`:file`, `:erl_tar`/`:zip` and `:dets` writes count as local filesystem writes | **185**: 113 Vix/Image NIF calls (112 in-memory by name), 31 external processes, 25 HTTP requests (`Req`, `:httpc`, `Mint.HTTP`), and 16 file, archive or IO-device calls. Those 16 have a runtime mode, device or destination, so they stay writer candidates, except 4 archive calls with a literal `[:memory]` option. |
| Macro-injected code | 173 of 744 `use` declarations followed into project quotes. 2,615 Ecto `Repo` calls are counted as database writes, not file writes. | **35**: 14 `use Barkpark.Plugin` injections that cannot be followed, including the media plugin, and 21 local calls matching a writer name (all `delete/2` route macros in the cloud router) |

Each unresolved entry has `file`, `line`, `col`, the enclosing module and function, `reason` and `possiblyWriter`:

- `candidate-writer`: a behaviour implementor or a native sink is a writer.
- `name-matches-writer`: same name/arity as a known writer.
- `no-known-writer-match`
- `unknown`: there is no name to match, as with anonymous functions and dynamic `apply` calls.

A site that is absent from the catalog has not been shown not to write. Only sites with a resolved non-writer target, or counted sites with no writer name match, are left out, and the counts say so.

## Stated limits

These are also in `catalog.json` under `limits`:

- **Static syntax only.** Nothing was compiled, evaluated or run. The catalog does not prove that a call executes or that a write settles: native settlement is not observable here.
- **Fixed file set.** The set is `api/lib` and `cloud/lib`. Tests, `priv` (migrations, seeds), config, scripts, Go/JS code and dependencies are not inspected.
- **Dependencies outside the sink table are assumed not to write.** A sink is dropped or marked in-memory only when the call site proves the destination safe with literals. A runtime value (a variable, an `if`, a computed list, or the piped argument) keeps it a writer candidate. Argument positions count the piped value as argument 1. A capture (`&IO.binwrite/2`, `&File.open/2`) has unknown arguments, so it stays a candidate. The table covers:
  - `File` writes.
  - `File.open`, `:file.open` and `:erl_tar.open`, unless the mode is absent or a literal list without `:write`, `:append`, `:exclusive` or `:read_write`.
  - `File.stream!`, unless it is consumed as a source by an `Enum`/`Stream` call or a `for` generator with only literal options. As the target of `Enum.into`/`Stream.into`, or with a literal write mode, it is a write.
  - `:file`/`:prim_file` writes.
  - `:zip` `create`/`zip`/`extract`/`unzip`/`zip_get` and `:erl_tar` `create`/`add`/`close`/`init`/`extract`. These count as in-memory only with a literal options list containing `:memory` and no `:cwd`. `zip_get` is always a candidate, because its handle may write to disk.
  - `:dets` writes, mutators (`insert`, `insert_new`, `delete`, `delete_object`, `delete_all_objects`, `match_delete`, `select_delete`, `update_counter`, `update_element`, `init_table`, `from_ets`) and `sync`/`close`/`open_file`.
  - `IO.binwrite`/`IO.write` with an explicit device, unless that device is literally `:stdio`, `:standard_io`, `:stderr` or `:standard_error`. `IO.write/1` writes to standard output.
  - `System.cmd`/`System.shell`/`Port.open`/`:os.cmd`/`:erlang.open_port`/MuonTrap/Exile/ExPTY processes.
  - Vix/Image NIFs.
  - HTTP through exactly these calls: `Req.request/put/delete/post/patch/run` (and their `!` forms), `:httpc.request` and `Mint.HTTP.request`. Other HTTP clients and `Req` read helpers such as `Req.get` are not sinks.
- **Media scope is a rule, not a judgement.** A module or path is media-scoped by name or path, or because a media path helper is used in the same function. The 226 sinks outside that rule are listed but not counted as media writers, even if a runtime path points into the media tree. They include workspace bundle tar packing and extraction (`tenancy/workspace_bundle/archive.ex`), which carries media, the cloud archive store's `:httpc` requests, which delete archived bundles, site deploys and mix tasks.
- **HTTP methods are not resolved.** Method-dependent HTTP in the S3 backend counts as a writer, so S3 reads are over-approximated as writers.
- **Alias scope is approximate.** Aliases inside nested `if`, `case` or `fn` blocks are treated as applying to the whole def.
- **Reachability follows resolved edges plus behaviour-candidate edges** (runtime receivers whose name/arity matches a `@callback`). Other unresolved sites marked `candidate-writer` or `name-matches-writer` may add callers. Framework callbacks (Phoenix, Plug, Oban, GenServer), macro-generated functions and external `use`/`import` are not expanded.
- **Ecto Repo calls are excluded.** They write rows, not media bytes. Media row writers need their own inventory before fencing (see the top of this page).

## Rerun: the only proof

Regenerating at the pinned commit with the same Elixir/OTP pair is the only check that the catalog is a correct reading of Barkpark:

```sh
git clone https://github.com/FRIKKern/barkpark /tmp/barkpark
git -C /tmp/barkpark checkout 4b81fc97439f96f47c09880d34d35af55e0b2f38
node scripts/media-writer-catalog.mjs generate --barkpark /tmp/barkpark --elixir /path/to/elixir   # Elixir 1.18.4 on OTP 27
git diff --exit-code -- docs/cycles/evidence/media-writer-catalog-01   # must be empty
```

Before cataloging, `generate` parses [selftest.ex](../../../../scripts/media-writer-catalog/selftest.ex). That fixture has a `raise` in its module body, which proves that no inspected body runs. The step fails on a regression in any of:

- multi-alias, `Elixir.`-prefixed and nested-module aliases
- pipe arity
- module-attribute dispatch and literal `apply`
- field access
- write modes, including a long option list
- `Enum.into` file targets and `:erl_tar` writes
- conditional `:memory` options, `:zip.zip_get`, piped `IO.write(:stdio)`, `:dets` mutators and `close`
- `File.stream!` consumed as a source, and literal versus runtime `File.open` modes
- captured `&IO.binwrite/2`, `&IO.write/2` and `&File.open/2`

`generate` also refuses a checkout with local changes under `api/lib` or `cloud/lib`.

Two runs at this commit produced byte-identical files:

- catalog.json sha256 `7c6f16c7bd6a5653564908517fde17ba66ee5849fe0e6308a0b1a712c5c54800`
- summary.json sha256 `cbee122bb7c70bcfc394bad013cfb406a614a9fb0ec94673c687f2171a20a1b3`
- catalog content hash `03d99874925149f2833310ca65497182dbc5d12a3fc13559f6c3f0318100f7fb`

Parsing took 8–14 s and resolution under 1 s on an Apple-silicon Mac.

CI does not regenerate the catalog, because that needs Elixir and a Barkpark checkout. `npm run check` (and `node scripts/media-writer-catalog.mjs check`) is a **consistency check, not proof of correctness**. It confirms four things:

- The counts match the entries.
- Every unresolved entry has a location and a reason.
- A content hash over every catalog entry matches `summary.json` and this README.
- The extractor, self-test fixture and resolver have not changed since generation (`source.tool`).

A partial hand edit therefore fails. A deliberate rewrite of all three artefacts would not, and only the regeneration above can expose it.

For a later Barkpark commit, regenerate the catalog and record its unresolved categories in the cycle that rebuilds media settlement under task-c76630810db8504a, as #204 asks.
