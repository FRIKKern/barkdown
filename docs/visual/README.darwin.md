# Visual health on darwin

Approved fixture captures of the real Electron UI on darwin (OS 25.6.0, Electron 44.5.1). The primary gallery in [README.md](README.md) is the Windows source machine's; this page stands beside it, never in its place. See [rules](RULES.md).

Reviewed by Agent review, barkdown #220 darwin recapture. Darwin recapture of PR #220 at aa9aa439 (shots commit 797a5736b) on the MacBook Air (darwin 25.6.0, arm64), the darwin baseline machine; environmentChanged false, source not dirty. Compared with run 2026-12-11T18-27-15-282Z (#219): 46 of 47 frames have no changed pixel; workspace narrow has a few pixels at the send button corner, anti-aliasing only, no geometry change. Inspected that diff and the final frames of workspace, chat, side-chat, documents, retained, settings (barkpark, shortcuts, approvals-narrow), goals, profiles and adoption. No UI regression. The fixture tour keeps Settings › Cloud sync hidden (no library of its own); #220's change there (no gap under the scope fields at 760 px and below; summary reads Last synced after connect) is shown in docs/images/sync-settings, retaken in the shots commit from the real sync-service.js against two port-0 contract fakes, and tested in tests/sync-settings.test.mjs.

Source commit: 797a5736bd4068edd0faf33787901c1a9cc4e506; review: docs/visual/reviews/approval-ca7c120897f165aaa4dd0a1bcfac4ccc1222f194ab2202d661970ab8478b1cd7.json.

## workspace

Real desktop navigation with disposable local notes; no cloud or provider.

![Current view on darwin](runs/2026-12-11T19-39-43-244Z/workspace-4.png)

![Recorded interaction](runs/2026-12-11T19-39-43-244Z/workspace.gif)

## chat

Shared main composer: draft, provider chooser and model chooser. No message is sent.

![Current view on darwin](runs/2026-12-11T19-39-43-244Z/chat-2.png)

![Recorded interaction](runs/2026-12-11T19-39-43-244Z/chat.gif)

## side-chat

A real saved side conversation and its independent composer, using disposable fixture state.

![Current view on darwin](runs/2026-12-11T19-39-43-244Z/side-chat-3.png)

![Recorded interaction](runs/2026-12-11T19-39-43-244Z/side-chat.gif)

## documents

Read-only legacy document viewer. The light frame is a theme-contrast comparison; no Paper server or editing is used.

![Current view on darwin](runs/2026-12-11T19-39-43-244Z/documents-2.png)

![Recorded interaction](runs/2026-12-11T19-39-43-244Z/documents.gif)

## retained

After the library switch the legacy notes are retained read-only. Dark by default; the light frame compares theme contrast. Fixture journal; no Paper server.

![Current view on darwin](runs/2026-12-11T19-39-43-244Z/retained-4.png)

![Recorded interaction](runs/2026-12-11T19-39-43-244Z/retained.gif)

## settings

Real Settings navigation and the approval choice at a narrow width. No server connection or credential is configured.

![Current view on darwin](runs/2026-12-11T19-39-43-244Z/settings-5.png)

![Recorded interaction](runs/2026-12-11T19-39-43-244Z/settings.gif)

## goals

Goal component with explicitly injected fixture snapshots and providers blocked. Saved worker chats use the ordinary composer; this is not live scheduler/provider proof.

![Current view on darwin](runs/2026-12-11T19-39-43-244Z/goals-8.png)

![Recorded interaction](runs/2026-12-11T19-39-43-244Z/goals.gif)

## profiles

Profile Settings controls with injected stable registry names. This tour makes no profile switch; real switching and Paper save protection have separate integration evidence.

![Current view on darwin](runs/2026-12-11T19-39-43-244Z/profiles-3.png)

![Recorded interaction](runs/2026-12-11T19-39-43-244Z/profiles.gif)

## adoption

Real recovery window with explicit fixture states; no migration is performed in this visual tour. Actual transaction/restart proof is separate.

![Current view on darwin](runs/2026-12-11T19-39-43-244Z/adoption-7.png)

![Recorded interaction](runs/2026-12-11T19-39-43-244Z/adoption.gif)

