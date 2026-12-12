# Visual health on darwin

Approved fixture captures of the real Electron UI on darwin (OS 25.6.0, Electron 44.5.1). The primary gallery in [README.md](README.md) is the Windows source machine's; this page stands beside it, never in its place. See [rules](RULES.md).

Reviewed by O3 visual test sub-agent on the Air (Claude Opus), on the O3 lead's decision. train/3 at 2ecdbe11 against the darwin train/1 baseline: 41 frames unchanged; goals running, paused, narrow and restore change as #255 intends (status line at the top of the sheet); remaining frames within tolerance (pixel noise). #243, #245 and #254 change nothing captured. The lead accepted the 23:07 compare of d6e62df4, which differs from this head only in one test file.

Source commit: 2ecdbe11c5fc907b1ff36ff317bc12bf5a1087c0; review: docs/visual/reviews/approval-dbaae6d2814de444b1643f395e216d71f39131ab3fb8b7b9b2d053c1d151156b.json.

## workspace

Real desktop navigation with disposable local notes; no cloud or provider.

![Current view on darwin](runs/2026-12-12T22-37-29-827Z/workspace-4.png)

![Recorded interaction](runs/2026-12-12T22-37-29-827Z/workspace.gif)

## chat

Shared main composer: draft, provider chooser and model chooser. No message is sent.

![Current view on darwin](runs/2026-12-12T22-37-29-827Z/chat-2.png)

![Recorded interaction](runs/2026-12-12T22-37-29-827Z/chat.gif)

## side-chat

A real saved side conversation and its independent composer, using disposable fixture state.

![Current view on darwin](runs/2026-12-12T22-37-29-827Z/side-chat-3.png)

![Recorded interaction](runs/2026-12-12T22-37-29-827Z/side-chat.gif)

## documents

Read-only legacy document viewer. The light frame is a theme-contrast comparison; no Paper server or editing is used.

![Current view on darwin](runs/2026-12-12T22-37-29-827Z/documents-2.png)

![Recorded interaction](runs/2026-12-12T22-37-29-827Z/documents.gif)

## retained

After the library switch the legacy notes are retained read-only. Dark by default; the light frame compares theme contrast. Fixture journal; no Paper server.

![Current view on darwin](runs/2026-12-12T22-37-29-827Z/retained-4.png)

![Recorded interaction](runs/2026-12-12T22-37-29-827Z/retained.gif)

## settings

Real Settings navigation and the approval choice at a narrow width. No server connection or credential is configured.

![Current view on darwin](runs/2026-12-12T22-37-29-827Z/settings-5.png)

![Recorded interaction](runs/2026-12-12T22-37-29-827Z/settings.gif)

## goals

Goal component with explicitly injected fixture snapshots and providers blocked. Saved worker chats use the ordinary composer; this is not live scheduler/provider proof.

![Current view on darwin](runs/2026-12-12T22-37-29-827Z/goals-8.png)

![Recorded interaction](runs/2026-12-12T22-37-29-827Z/goals.gif)

## profiles

Profile Settings controls with injected stable registry names. This tour makes no profile switch; real switching and Paper save protection have separate integration evidence.

![Current view on darwin](runs/2026-12-12T22-37-29-827Z/profiles-3.png)

![Recorded interaction](runs/2026-12-12T22-37-29-827Z/profiles.gif)

## adoption

Real recovery window with explicit fixture states; no migration is performed in this visual tour. Actual transaction/restart proof is separate.

![Current view on darwin](runs/2026-12-12T22-37-29-827Z/adoption-7.png)

![Recorded interaction](runs/2026-12-12T22-37-29-827Z/adoption.gif)

