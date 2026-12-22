# Desktop HTTP contracts

Run `node --test app/tests/barkpark-contract.test.mjs` from the repository root. The
[tests](../barkpark-contract.test.mjs) replace fetch with [synthetic replies](barkpark-responses.json)
and exercise the real clients. They check the complete request sequence, including refusals
and retries. No server, port, credentials or installed runtime is needed.

## Counting routes

Count a method and path template once, ignoring query parameters. A workspace prefix
`W = /w/:workspace/p/:project` changes the route. `D` is the dataset. In the tables,
`B = /v1/plugins/bulldocs/papers` and `A = /v1/admin/write-admission`.
Module names refer to [app/main](../../main).

At `3f94b5c`, 29 of the original 33 routes already had client tests with injected responses
or local HTTP fakes. The four additions are backlinks, related, publish and proposals.
The last one is an exported adapter with no desktop caller found, covered on refusal only.
Excluding it, coverage of called routes goes from 29 to 32. The existing tests include
`api-paper`, `paper-catalog`, `draft-notes`, `paper-deletions`, `sync-{pull,push,paper,media}`,
`media-upload`, `migration-{staging,media}`, `upstream-admission` and `canvas-bundle`.
The suite now replays 34 routes in memory, including the scoped BPML source. It does not
establish what a running server returns.

## Flat data and Bulldocs routes (12)

`barkpark.js` accepts a bare value or `result` for reads. Its list helper accepts an
array or `documents`, `revisions`, `results`, `items` or `data`. Unrecognized envelopes
can silently become empty lists. Catalog, draft and migration paths have stricter checks.

| Method and path | Consumer and expected reply |
| --- | --- |
| GET `/v1/data/query/D/paper` | `barkpark` test/list uses list length or summaries. `paper-catalog` via `barkpark`, `draft-notes` and `migration-comparison` checks `documents[]._id`, perspective, limit, offset, count, total, hasMore and nextOffset. `profile-export` also checks pagination. |
| GET `/v1/data/doc/D/paper/:id` | `barkpark` accepts the paper or `document`. `_rev` identifies the row and `rev` fences block edits. `draft-notes` checks draft identity, published ID and blocks. `migration-staging` compares content and revisions. |
| GET `/v1/data/search/D` | `barkpark` uses summaries, snippet and score. `draft-notes` requires an array, documents or results with string IDs. |
| GET `/v1/data/backlinks/D/:id` | `barkpark` maps papers to summaries by `_id` and title. |
| GET `/v1/data/related/D/:id` | `barkpark` also reads `_reasons` or `reasons`. |
| GET `/v1/data/history/D/paper/:id` | `barkpark` reads revision, date, actor and summary. `paper-deletions` needs a matching draft delete in `revisions`. |
| GET `/v1/data/revision/D/:revision` | `paper-deletions` checks `revision` against the retained identity, title, action, revision and blocks. |
| POST `/v1/data/mutate/D` | `draft-notes` reads back the exact create. `paper-deletions` needs one matching `results[].document` or reconciles from history. `migration-switch` checks status only for tag setup. |
| POST `B` | Legacy transport probe only. Native fixture blocks use create-only. HTML conversion requires the opened Paper's proof and uses a batch. HTML without a BPML view stays unchanged. |
| POST `B/:slug/ops` | The batch carries `ifRev`, `ops` and the matching `bpmlView` when available. Direct and draft writes require JSON with a safe integer `rev` at least as new as `ifRev`, with optional `unchanged` and `op_count`. Direct and draft writes refuse an `op_count` other than the number of ops sent (0 is allowed at the same revision); assistant edits and Keep also require it to be present. `sync-paper` also requires successful JSON. A missing receipt fingerprint triggers a fresh read. A 412 is a conflict. |
| POST `B/:slug/create` | `sync-paper` expects successful JSON. `migration-staging` matches 201 `slug` and `rev` to readback, or reconciles 409 `paper_exists`. |
| POST `B/:slug/proposals` | `barkpark.propose` passes replies through. The test checks propagation of 404 and the error code without assuming a success schema. |

## Workspace data routes (7)

| Method and path | Consumer and expected reply |
| --- | --- |
| GET `W/papers/:slug/source` | `paper-view` requests `format=bpml`, `perspective=raw` and `dataset=D` with Bearer authentication. `x-paper-rev` binds `x-bpml-view` (lowercase SHA-256 of the response bytes) to the revision. |
| GET `W/v1/data/changes/D` | `sync-pull` and `sync-push` need `changes`, opaque string cursor and boolean `has_more`. Entries carry doc_id, type, deleted, cursor and optional rev/project_id. `sync-service` also probes this route. |
| GET `W/v1/data/query/D/:type` | `sync-pull` indexes published `result.documents` by _type, _id and _rev and follows hasMore. |
| GET `W/v1/data/doc/D/:type/:id` | `sync-pull` accepts bare or result with matching _id and _type. A 404 or different identity yields null. `barkpark.getPaper` verifies the scoped row against the flat read before attaching a fingerprint. |
| GET `W/v1/data/history/D/:type/:id` | `sync-push` requires revisions with id, action, content, optional rev, boolean has_more and an advancing next_since_rev when paged. |
| POST `W/v1/data/mutate/D` | `sync-paper` and `sync-pull` register tags by creating a draft and publishing. They expect successful JSON. |
| POST `W/v2021-06-07/data/mutate/D` | `sync-push` requests documents and looks for the matching `results[].document._rev`. `sync-pull` and `sync-paper` use the exact-ID route without returned documents. |

## Media (7)

| Method and path | Consumer and expected reply |
| --- | --- |
| POST `/media/upload` | `barkpark.uploadMedia` expects url and optional assetDocId, also accepts absoluteUrl or asset.fileInfo.url. The dataset travels in the form. |
| POST `/v1/media/D/upload` and POST `W/v1/media/D/upload` | `sync-media` uses url, originalUrl or safe path, optionally inside result, and top-level existing. `migration-media` requires flat 201 with matching file identity and metadata. |
| GET `/v1/media/D` | `migration-media` requires assets, matching total and hasMore false for the pending filename. |
| GET `/v1/media/D/:id` | `migration-media` checks id, mediaFileId, dataset, originalName, MIME, size, path and URLs against the intent. |
| GET `/media/files/:path` and GET `W/media/files/:path` | `sync-media` checks image MIME and bounded bytes, including storage redirects. `migration-media` verifies PNG size and hash. `migration-comparison` and `note-export` also read image URLs. |

## Runtime and editor (8)

| Method and path | Consumer and expected reply |
| --- | --- |
| GET `A` and POST `A/recover` | `upstream-admission` needs a known phase. Recovery uses generation and pending count. Missing writer counts cannot prove an empty journal. |
| POST `A/hold`, GET `A/hold/:capability` and DELETE `A/hold/:capability` | `upstream-admission` reads phase, capability, generation, boot and operation. Unknown phases fail. |
| GET `/status.json` | `local-barkpark-source` needs operational database, migrations and plugins in components. `canvas-bundle` records version or null. |
| GET `/assets/bp-paper-editor.bundle.js` and GET `/assets/bp-paper-editor.css` | `canvas-bundle` caches a pair of successful byte responses with their hashes and falls back on fetch failure. Tests never execute the assets. |

## Limits and other network boundaries

- No production call to `/v1/paperflow/*` was found. A separate transport probe simulates
  `POST /v1/paperflow/papers/:slug/ops` and a missing alias. It makes no claim about Core availability.
- The URL versions above are pinned in the tests. The server build in `status.json` is informational.
  There is no common response-version check. A changed fixture version fails the expectation,
  while the client can still accept unfamiliar versions or ignore a version field.
- Direct and draft edits reject HTML with HTTP 200 as `paper_save_unconfirmed`.
  An HTML response can still yield a successful zero-paper connection test or an empty search.
- `agent` reads arbitrary pages as text or HTML. `main` extracts a title or null and passes fetch
  to the blocker for prebuilt data. `browser-tools` and the website tab navigate user URLs.
  `note-export` can read external image bytes. These URLs depend on content or a library.
- `agent` consumes Anthropic Messages streaming events and final content, stop reason and usage.
  `providers/claude` and `providers/codex` consume SDK events. `updates` consumes release versions,
  progress and errors from the updater. The CLI supplies JSON for server discovery, documents,
  Bulldocs and media. Those libraries and processes own their HTTP paths.
- Outside desktop runtime, `app/scripts/source-runtime.mjs` fetches GitHub release archives and
  checksums. `site/index.html` and `scripts/site-build.mjs` use GitHub release lists and assets,
  with a baked `latest.json` on the site. `scripts/site-smoke.mjs` checks downloads by HEAD.
  `scripts/editor-notices.mjs` reads npm metadata and upstream package/license files.
  Audit and fixture scripts also probe deletion restore, publish review and packaging behavior.
  These are excluded from the desktop count.
