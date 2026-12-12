# Visual health on darwin

Approved fixture captures of the real Electron UI on darwin (OS 25.6.0, Electron 44.5.1). The primary gallery in [README.md](README.md) is the Windows source machine's; this page stands beside it, never in its place. See [rules](RULES.md).

Reviewed by O3-lead. quick-open highlighted-row differs (hover/selection nondeterminism in capture, same on #232); side-chat 2px AA; nothing from this PR. Backlog 140 makes capture deterministic.

Source commit: 6b501d2d8aba8cd45b60575cd4c575877f5a41d3; review: docs/visual/reviews/approval-b60198c389e01877995ecf1ae9a76e221ace9b256c7ee59044e5e41515bb5aa0.json.

## workspace

Real desktop navigation with disposable local notes; no cloud or provider.

![Current view on darwin](runs/2026-12-12T13-53-59-832Z/workspace-4.png)

![Recorded interaction](runs/2026-12-12T13-53-59-832Z/workspace.gif)

## chat

Shared main composer: draft, provider chooser and model chooser. No message is sent.

![Current view on darwin](runs/2026-12-12T13-53-59-832Z/chat-2.png)

![Recorded interaction](runs/2026-12-12T13-53-59-832Z/chat.gif)

## side-chat

A real saved side conversation and its independent composer, using disposable fixture state.

![Current view on darwin](runs/2026-12-12T13-53-59-832Z/side-chat-3.png)

![Recorded interaction](runs/2026-12-12T13-53-59-832Z/side-chat.gif)

## documents

Read-only legacy document viewer. The light frame is a theme-contrast comparison; no Paper server or editing is used.

![Current view on darwin](runs/2026-12-12T13-53-59-832Z/documents-2.png)

![Recorded interaction](runs/2026-12-12T13-53-59-832Z/documents.gif)

## retained

After the library switch the legacy notes are retained read-only. Dark by default; the light frame compares theme contrast. Fixture journal; no Paper server.

![Current view on darwin](runs/2026-12-12T13-53-59-832Z/retained-4.png)

![Recorded interaction](runs/2026-12-12T13-53-59-832Z/retained.gif)

## settings

Real Settings navigation and the approval choice at a narrow width. No server connection or credential is configured.

![Current view on darwin](runs/2026-12-12T13-53-59-832Z/settings-5.png)

![Recorded interaction](runs/2026-12-12T13-53-59-832Z/settings.gif)

## goals

Goal component with explicitly injected fixture snapshots and providers blocked. Saved worker chats use the ordinary composer; this is not live scheduler/provider proof.

![Current view on darwin](runs/2026-12-12T13-53-59-832Z/goals-8.png)

![Recorded interaction](runs/2026-12-12T13-53-59-832Z/goals.gif)

## profiles

Profile Settings controls with injected stable registry names. This tour makes no profile switch; real switching and Paper save protection have separate integration evidence.

![Current view on darwin](runs/2026-12-12T13-53-59-832Z/profiles-3.png)

![Recorded interaction](runs/2026-12-12T13-53-59-832Z/profiles.gif)

## adoption

Real recovery window with explicit fixture states; no migration is performed in this visual tour. Actual transaction/restart proof is separate.

![Current view on darwin](runs/2026-12-12T13-53-59-832Z/adoption-7.png)

![Recorded interaction](runs/2026-12-12T13-53-59-832Z/adoption.gif)

