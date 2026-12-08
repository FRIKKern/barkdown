# Visual health on darwin

Approved fixture captures of the real Electron UI on darwin (OS 25.6.0, Electron 44.5.1). The primary gallery in [README.md](README.md) is the Windows source machine's; this page stands beside it, never in its place. See [rules](RULES.md).

Reviewed by Codex. On MacBook Air, inspected 47 fixture frames and differences, including narrow and intermediate states. The capture environment and control geometry matched the prior macOS baseline. Two pixels exceeded the comparison threshold in the side-chat draft frame. The focused Electron test passed port rebind, banner navigation and restored-tab reuse. The fixture tour used disposable profiles with providers blocked.

Source commit: ae774bc8ba51f1bc7def9e497d5bdc1973686670; review: docs/visual/reviews/approval-dc1a014b2b75ad45f17d4da8806c73d31b5b91eb22a2a2182df26bbdd3aaf206.json.

## workspace

Real desktop navigation with disposable local notes; no cloud or provider.

![Current view on darwin](runs/2026-12-08T01-40-14-446Z/workspace-4.png)

![Recorded interaction](runs/2026-12-08T01-40-14-446Z/workspace.gif)

## chat

Shared main composer: draft, provider chooser and model chooser. No message is sent.

![Current view on darwin](runs/2026-12-08T01-40-14-446Z/chat-2.png)

![Recorded interaction](runs/2026-12-08T01-40-14-446Z/chat.gif)

## side-chat

A real saved side conversation and its independent composer, using disposable fixture state.

![Current view on darwin](runs/2026-12-08T01-40-14-446Z/side-chat-3.png)

![Recorded interaction](runs/2026-12-08T01-40-14-446Z/side-chat.gif)

## documents

Read-only legacy document viewer. The light frame is a theme-contrast comparison; no Paper server or editing is used.

![Current view on darwin](runs/2026-12-08T01-40-14-446Z/documents-2.png)

![Recorded interaction](runs/2026-12-08T01-40-14-446Z/documents.gif)

## retained

After the library switch the legacy notes are retained read-only. Dark by default; the light frame compares theme contrast. Fixture journal; no Paper server.

![Current view on darwin](runs/2026-12-08T01-40-14-446Z/retained-4.png)

![Recorded interaction](runs/2026-12-08T01-40-14-446Z/retained.gif)

## settings

Real Settings navigation and the approval choice at a narrow width. No server connection or credential is configured.

![Current view on darwin](runs/2026-12-08T01-40-14-446Z/settings-5.png)

![Recorded interaction](runs/2026-12-08T01-40-14-446Z/settings.gif)

## goals

Goal component with explicitly injected fixture snapshots and providers blocked. Saved worker chats use the ordinary composer; this is not live scheduler/provider proof.

![Current view on darwin](runs/2026-12-08T01-40-14-446Z/goals-8.png)

![Recorded interaction](runs/2026-12-08T01-40-14-446Z/goals.gif)

## profiles

Profile Settings controls with injected stable registry names. This tour makes no profile switch; real switching and Paper save protection have separate integration evidence.

![Current view on darwin](runs/2026-12-08T01-40-14-446Z/profiles-3.png)

![Recorded interaction](runs/2026-12-08T01-40-14-446Z/profiles.gif)

## adoption

Real recovery window with explicit fixture states; no migration is performed in this visual tour. Actual transaction/restart proof is separate.

![Current view on darwin](runs/2026-12-08T01-40-14-446Z/adoption-7.png)

![Recorded interaction](runs/2026-12-08T01-40-14-446Z/adoption.gif)
