# Visual health on darwin

Approved fixture captures of the real Electron UI on darwin (OS 25.6.0, Electron 44.5.1). The primary gallery in [README.md](README.md) is the Windows source machine's; this page stands beside it, never in its place. See [rules](RULES.md).

Reviewed by Codex. Inspected all 47 macOS fixture frames and the three small comparisons against the same-environment baseline. Control bounds matched, including the narrow settings, goals and recovery views. All 47 Markdown tests passed on the integrated source. A separate Electron smoke test verified Pages import, Paper readback and narrow rendering against the pinned disposable runtime.

Source commit: 18f416a27b45d89488d739570fac6cf3934dcb9a; review: docs/visual/reviews/approval-3f222a88c3ea8d0bf41345ae82c43fb156240214d1908075e2b309ff88d0de53.json.

## workspace

Real desktop navigation with disposable local notes; no cloud or provider.

![Current view on darwin](runs/2026-12-07T21-05-43-204Z/workspace-4.png)

![Recorded interaction](runs/2026-12-07T21-05-43-204Z/workspace.gif)

## chat

Shared main composer: draft, provider chooser and model chooser. No message is sent.

![Current view on darwin](runs/2026-12-07T21-05-43-204Z/chat-2.png)

![Recorded interaction](runs/2026-12-07T21-05-43-204Z/chat.gif)

## side-chat

A real saved side conversation and its independent composer, using disposable fixture state.

![Current view on darwin](runs/2026-12-07T21-05-43-204Z/side-chat-3.png)

![Recorded interaction](runs/2026-12-07T21-05-43-204Z/side-chat.gif)

## documents

Read-only legacy document viewer. The light frame is a theme-contrast comparison; no Paper server or editing is used.

![Current view on darwin](runs/2026-12-07T21-05-43-204Z/documents-2.png)

![Recorded interaction](runs/2026-12-07T21-05-43-204Z/documents.gif)

## retained

After the library switch the legacy notes are retained read-only. Dark by default; the light frame compares theme contrast. Fixture journal; no Paper server.

![Current view on darwin](runs/2026-12-07T21-05-43-204Z/retained-4.png)

![Recorded interaction](runs/2026-12-07T21-05-43-204Z/retained.gif)

## settings

Real Settings navigation and the approval choice at a narrow width. No server connection or credential is configured.

![Current view on darwin](runs/2026-12-07T21-05-43-204Z/settings-5.png)

![Recorded interaction](runs/2026-12-07T21-05-43-204Z/settings.gif)

## goals

Goal component with explicitly injected fixture snapshots and providers blocked. Saved worker chats use the ordinary composer; this is not live scheduler/provider proof.

![Current view on darwin](runs/2026-12-07T21-05-43-204Z/goals-8.png)

![Recorded interaction](runs/2026-12-07T21-05-43-204Z/goals.gif)

## profiles

Profile Settings controls with injected stable registry names. This tour makes no profile switch; real switching and Paper save protection have separate integration evidence.

![Current view on darwin](runs/2026-12-07T21-05-43-204Z/profiles-3.png)

![Recorded interaction](runs/2026-12-07T21-05-43-204Z/profiles.gif)

## adoption

Real recovery window with explicit fixture states; no migration is performed in this visual tour. Actual transaction/restart proof is separate.

![Current view on darwin](runs/2026-12-07T21-05-43-204Z/adoption-7.png)

![Recorded interaction](runs/2026-12-07T21-05-43-204Z/adoption.gif)
