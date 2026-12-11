# Visual health on darwin

Approved fixture captures of the real Electron UI on darwin (OS 25.6.0, Electron 44.5.1). The primary gallery in [README.md](README.md) is the Windows source machine's; this page stands beside it, never in its place. See [rules](RULES.md).

Reviewed by Agent review, barkdown #212 darwin recapture. Darwin recapture of PR #212 head ff238c4 on the MacBook Air (darwin 25.6.0, arm64, Electron 44.5.1), the same environment as the darwin baseline run 2026-12-11T05-08-40-383Z; environmentChanged false, source not dirty. Inspected: 45 of 47 frames have no changed pixel; 2 small differences, no geometry change: workspace quick-open (one pixel over threshold, glyph edge in the palette list) and side-chat open (two pixels at the side-chat send button corner), anti-aliasing only. GIFs are encoded from these same stills; byte differences come from sub-threshold noise in palette quantization. No UI regression. The sync conflict card and Settings sync row stay hidden in this fixture tour (sync not set up); their own pictures are in docs/images/sync-conflict, behavior in tests/sync-conflicts.test.mjs and tests/sync-conflict-card.test.mjs.

Source commit: ff238c471d2c5d6368539ffe102d6665648e3794; review: docs/visual/reviews/approval-42ce6af337ff652e8078b0a0ea11155854a9980a217e22463d2f22eef990fb13.json.

## workspace

Real desktop navigation with disposable local notes; no cloud or provider.

![Current view on darwin](runs/2026-12-11T16-10-12-540Z/workspace-4.png)

![Recorded interaction](runs/2026-12-11T16-10-12-540Z/workspace.gif)

## chat

Shared main composer: draft, provider chooser and model chooser. No message is sent.

![Current view on darwin](runs/2026-12-11T16-10-12-540Z/chat-2.png)

![Recorded interaction](runs/2026-12-11T16-10-12-540Z/chat.gif)

## side-chat

A real saved side conversation and its independent composer, using disposable fixture state.

![Current view on darwin](runs/2026-12-11T16-10-12-540Z/side-chat-3.png)

![Recorded interaction](runs/2026-12-11T16-10-12-540Z/side-chat.gif)

## documents

Read-only legacy document viewer. The light frame is a theme-contrast comparison; no Paper server or editing is used.

![Current view on darwin](runs/2026-12-11T16-10-12-540Z/documents-2.png)

![Recorded interaction](runs/2026-12-11T16-10-12-540Z/documents.gif)

## retained

After the library switch the legacy notes are retained read-only. Dark by default; the light frame compares theme contrast. Fixture journal; no Paper server.

![Current view on darwin](runs/2026-12-11T16-10-12-540Z/retained-4.png)

![Recorded interaction](runs/2026-12-11T16-10-12-540Z/retained.gif)

## settings

Real Settings navigation and the approval choice at a narrow width. No server connection or credential is configured.

![Current view on darwin](runs/2026-12-11T16-10-12-540Z/settings-5.png)

![Recorded interaction](runs/2026-12-11T16-10-12-540Z/settings.gif)

## goals

Goal component with explicitly injected fixture snapshots and providers blocked. Saved worker chats use the ordinary composer; this is not live scheduler/provider proof.

![Current view on darwin](runs/2026-12-11T16-10-12-540Z/goals-8.png)

![Recorded interaction](runs/2026-12-11T16-10-12-540Z/goals.gif)

## profiles

Profile Settings controls with injected stable registry names. This tour makes no profile switch; real switching and Paper save protection have separate integration evidence.

![Current view on darwin](runs/2026-12-11T16-10-12-540Z/profiles-3.png)

![Recorded interaction](runs/2026-12-11T16-10-12-540Z/profiles.gif)

## adoption

Real recovery window with explicit fixture states; no migration is performed in this visual tour. Actual transaction/restart proof is separate.

![Current view on darwin](runs/2026-12-11T16-10-12-540Z/adoption-7.png)

![Recorded interaction](runs/2026-12-11T16-10-12-540Z/adoption.gif)

