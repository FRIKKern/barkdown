# Visual health on darwin

Approved fixture captures of the real Electron UI on darwin (OS 25.6.0, Electron 44.5.1). The primary gallery in [README.md](README.md) is the Windows source machine's; this page stands beside it, never in its place. See [rules](RULES.md).

Reviewed by Agent review, barkdown #219 darwin recapture. Darwin recapture of PR #219 at 40b8aaec (shots commit 6b7a609fb) on the MacBook Air (darwin 25.6.0, arm64), the darwin baseline machine; environmentChanged false, source not dirty. Compared with run 2026-12-11T16-10-12-540Z: 45 of 47 frames have no changed pixel; 2 small differences with no geometry change: workspace quick-open (one pixel at a glyph edge in the palette list) and workspace narrow (two pixels at the send button corner), anti-aliasing only. Inspected the two diffs and frames from settings, profiles, documents and goals. No UI regression. The fixture tour keeps Settings › Cloud sync hidden (no library of its own); its pictures are in docs/images/sync-settings and the conflict card's in docs/images/sync-conflict, behavior in tests/sync-settings.test.mjs, tests/sync-conflict-card.test.mjs and tests/sync-conflict-card.live.mjs (passed on this machine).

Source commit: 6b7a609fbfffaf3bd93e932fe7f311f8648a5f51; review: docs/visual/reviews/approval-76265fa872076852d8ef54315c0c9079229feed00425f380ff0faa5199df221f.json.

## workspace

Real desktop navigation with disposable local notes; no cloud or provider.

![Current view on darwin](runs/2026-12-11T18-27-15-282Z/workspace-4.png)

![Recorded interaction](runs/2026-12-11T18-27-15-282Z/workspace.gif)

## chat

Shared main composer: draft, provider chooser and model chooser. No message is sent.

![Current view on darwin](runs/2026-12-11T18-27-15-282Z/chat-2.png)

![Recorded interaction](runs/2026-12-11T18-27-15-282Z/chat.gif)

## side-chat

A real saved side conversation and its independent composer, using disposable fixture state.

![Current view on darwin](runs/2026-12-11T18-27-15-282Z/side-chat-3.png)

![Recorded interaction](runs/2026-12-11T18-27-15-282Z/side-chat.gif)

## documents

Read-only legacy document viewer. The light frame is a theme-contrast comparison; no Paper server or editing is used.

![Current view on darwin](runs/2026-12-11T18-27-15-282Z/documents-2.png)

![Recorded interaction](runs/2026-12-11T18-27-15-282Z/documents.gif)

## retained

After the library switch the legacy notes are retained read-only. Dark by default; the light frame compares theme contrast. Fixture journal; no Paper server.

![Current view on darwin](runs/2026-12-11T18-27-15-282Z/retained-4.png)

![Recorded interaction](runs/2026-12-11T18-27-15-282Z/retained.gif)

## settings

Real Settings navigation and the approval choice at a narrow width. No server connection or credential is configured.

![Current view on darwin](runs/2026-12-11T18-27-15-282Z/settings-5.png)

![Recorded interaction](runs/2026-12-11T18-27-15-282Z/settings.gif)

## goals

Goal component with explicitly injected fixture snapshots and providers blocked. Saved worker chats use the ordinary composer; this is not live scheduler/provider proof.

![Current view on darwin](runs/2026-12-11T18-27-15-282Z/goals-8.png)

![Recorded interaction](runs/2026-12-11T18-27-15-282Z/goals.gif)

## profiles

Profile Settings controls with injected stable registry names. This tour makes no profile switch; real switching and Paper save protection have separate integration evidence.

![Current view on darwin](runs/2026-12-11T18-27-15-282Z/profiles-3.png)

![Recorded interaction](runs/2026-12-11T18-27-15-282Z/profiles.gif)

## adoption

Real recovery window with explicit fixture states; no migration is performed in this visual tour. Actual transaction/restart proof is separate.

![Current view on darwin](runs/2026-12-11T18-27-15-282Z/adoption-7.png)

![Recorded interaction](runs/2026-12-11T18-27-15-282Z/adoption.gif)

