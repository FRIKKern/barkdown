# Visual health on darwin

Approved fixture captures of the real Electron UI on darwin (OS 25.6.0, Electron 44.5.1). The primary gallery in [README.md](README.md) is the Windows source machine's; this page stands beside it, never in its place. See [rules](RULES.md).

Reviewed by Codex. Reviewed 47 macOS fixture frames across nine journeys and the comparison against the prior Air capture. Control geometry matches and the only above-threshold pixel difference is in the narrow workspace, with no visible layout change. Inspected the live status stills and all 37 GIF frames. Electron fixtures cover the ready event and inactive tab reuse. A private Barkpark run covers retained edits, guarded Undo, CLI save and restart. The status transcript is a labeled sample.

Source commit: 477957a8606258fc9cf33afec0a68be38fb14f62; review: docs/visual/reviews/approval-64a382508599bfe3dd7f7027a464c38e08d392f745c8615f86c6c09466157d0c.json.

## workspace

Real desktop navigation with disposable local notes; no cloud or provider.

![Current view on darwin](runs/2026-12-07T23-09-11-048Z/workspace-4.png)

![Recorded interaction](runs/2026-12-07T23-09-11-048Z/workspace.gif)

## chat

Shared main composer: draft, provider chooser and model chooser. No message is sent.

![Current view on darwin](runs/2026-12-07T23-09-11-048Z/chat-2.png)

![Recorded interaction](runs/2026-12-07T23-09-11-048Z/chat.gif)

## side-chat

A real saved side conversation and its independent composer, using disposable fixture state.

![Current view on darwin](runs/2026-12-07T23-09-11-048Z/side-chat-3.png)

![Recorded interaction](runs/2026-12-07T23-09-11-048Z/side-chat.gif)

## documents

Read-only legacy document viewer. The light frame is a theme-contrast comparison; no Paper server or editing is used.

![Current view on darwin](runs/2026-12-07T23-09-11-048Z/documents-2.png)

![Recorded interaction](runs/2026-12-07T23-09-11-048Z/documents.gif)

## retained

After the library switch the legacy notes are retained read-only. Dark by default; the light frame compares theme contrast. Fixture journal; no Paper server.

![Current view on darwin](runs/2026-12-07T23-09-11-048Z/retained-4.png)

![Recorded interaction](runs/2026-12-07T23-09-11-048Z/retained.gif)

## settings

Real Settings navigation and the approval choice at a narrow width. No server connection or credential is configured.

![Current view on darwin](runs/2026-12-07T23-09-11-048Z/settings-5.png)

![Recorded interaction](runs/2026-12-07T23-09-11-048Z/settings.gif)

## goals

Goal component with explicitly injected fixture snapshots and providers blocked. Saved worker chats use the ordinary composer; this is not live scheduler/provider proof.

![Current view on darwin](runs/2026-12-07T23-09-11-048Z/goals-8.png)

![Recorded interaction](runs/2026-12-07T23-09-11-048Z/goals.gif)

## profiles

Profile Settings controls with injected stable registry names. This tour makes no profile switch; real switching and Paper save protection have separate integration evidence.

![Current view on darwin](runs/2026-12-07T23-09-11-048Z/profiles-3.png)

![Recorded interaction](runs/2026-12-07T23-09-11-048Z/profiles.gif)

## adoption

Real recovery window with explicit fixture states; no migration is performed in this visual tour. Actual transaction/restart proof is separate.

![Current view on darwin](runs/2026-12-07T23-09-11-048Z/adoption-7.png)

![Recorded interaction](runs/2026-12-07T23-09-11-048Z/adoption.gif)
