# Visual health on darwin

Approved fixture captures of the real Electron UI on darwin (OS 25.6.0, Electron 44.5.1). The primary gallery in [README.md](README.md) is the Windows source machine's; this page stands beside it, never in its place. See [rules](RULES.md).

Reviewed by Agent review, sync slice 3 (#7). Captured on the MacBook Air (darwin 25.6.0), the environment of the previous darwin approval; a capture on the Mac mini (darwin 24.5.0) was discarded because its text rendering differs everywhere. Inspected: 42 frames identical; 5 small differences (side-chat open/draft 0.0002%, goals new-goal/narrow/restore up to 0.005%) are anti-aliasing at the send button corner and the textarea resize grip, no geometry change. The sync conflict card and Settings sync row stay hidden in this fixture tour (sync is not set up); their own pictures, light and dark at 390 px and desktop, are in docs/images/sync-conflict from tests/sync-conflict-card.live.mjs, with behavior in tests/sync-conflicts.test.mjs and tests/sync-conflict-card.test.mjs.

Source commit: 75d5b29b5bd0d5306066e063c36e9ab97dc2583a; review: docs/visual/reviews/approval-8d42a26998af92f1c1222905c3fd2758d38b10d9cf5384ae5402ad9bbfd8944c.json.

## workspace

Real desktop navigation with disposable local notes; no cloud or provider.

![Current view on darwin](runs/2026-12-11T05-08-40-383Z/workspace-4.png)

![Recorded interaction](runs/2026-12-11T05-08-40-383Z/workspace.gif)

## chat

Shared main composer: draft, provider chooser and model chooser. No message is sent.

![Current view on darwin](runs/2026-12-11T05-08-40-383Z/chat-2.png)

![Recorded interaction](runs/2026-12-11T05-08-40-383Z/chat.gif)

## side-chat

A real saved side conversation and its independent composer, using disposable fixture state.

![Current view on darwin](runs/2026-12-11T05-08-40-383Z/side-chat-3.png)

![Recorded interaction](runs/2026-12-11T05-08-40-383Z/side-chat.gif)

## documents

Read-only legacy document viewer. The light frame is a theme-contrast comparison; no Paper server or editing is used.

![Current view on darwin](runs/2026-12-11T05-08-40-383Z/documents-2.png)

![Recorded interaction](runs/2026-12-11T05-08-40-383Z/documents.gif)

## retained

After the library switch the legacy notes are retained read-only. Dark by default; the light frame compares theme contrast. Fixture journal; no Paper server.

![Current view on darwin](runs/2026-12-11T05-08-40-383Z/retained-4.png)

![Recorded interaction](runs/2026-12-11T05-08-40-383Z/retained.gif)

## settings

Real Settings navigation and the approval choice at a narrow width. No server connection or credential is configured.

![Current view on darwin](runs/2026-12-11T05-08-40-383Z/settings-5.png)

![Recorded interaction](runs/2026-12-11T05-08-40-383Z/settings.gif)

## goals

Goal component with explicitly injected fixture snapshots and providers blocked. Saved worker chats use the ordinary composer; this is not live scheduler/provider proof.

![Current view on darwin](runs/2026-12-11T05-08-40-383Z/goals-8.png)

![Recorded interaction](runs/2026-12-11T05-08-40-383Z/goals.gif)

## profiles

Profile Settings controls with injected stable registry names. This tour makes no profile switch; real switching and Paper save protection have separate integration evidence.

![Current view on darwin](runs/2026-12-11T05-08-40-383Z/profiles-3.png)

![Recorded interaction](runs/2026-12-11T05-08-40-383Z/profiles.gif)

## adoption

Real recovery window with explicit fixture states; no migration is performed in this visual tour. Actual transaction/restart proof is separate.

![Current view on darwin](runs/2026-12-11T05-08-40-383Z/adoption-7.png)

![Recorded interaction](runs/2026-12-11T05-08-40-383Z/adoption.gif)

