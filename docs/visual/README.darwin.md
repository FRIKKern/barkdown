# Visual health on darwin

Approved fixture captures of the real Electron UI on darwin (OS 25.6.0, Electron 44.5.1). The primary gallery in [README.md](README.md) is the Windows source machine's; this page stands beside it, never in its place. See [rules](RULES.md).

Reviewed by Codex. Reviewed all 47 macOS fixture stills against the library-repair baseline, including the difference views and nine GIFs. The Pages layout shifts stay in the sidebar. All eight recovery frames match the baseline within tolerance with identical control geometry, including blocked and narrow repair views. The focused Electron keyboard and touch tests passed with two tests on macOS. The light reader frames check theme contrast.

Source commit: a4e81e726e838d5069e59278b6399a8f0650e8aa; review: docs/visual/reviews/approval-d92b075435e7fd6c4b464f117480627f44874e3f6006554785bf465e4943d3c6.json.

## workspace

Real desktop navigation with disposable local notes; no cloud or provider.

![Current view on darwin](runs/2026-12-07T21-24-34-041Z/workspace-4.png)

![Recorded interaction](runs/2026-12-07T21-24-34-041Z/workspace.gif)

## chat

Shared main composer: draft, provider chooser and model chooser. No message is sent.

![Current view on darwin](runs/2026-12-07T21-24-34-041Z/chat-2.png)

![Recorded interaction](runs/2026-12-07T21-24-34-041Z/chat.gif)

## side-chat

A real saved side conversation and its independent composer, using disposable fixture state.

![Current view on darwin](runs/2026-12-07T21-24-34-041Z/side-chat-3.png)

![Recorded interaction](runs/2026-12-07T21-24-34-041Z/side-chat.gif)

## documents

Read-only legacy document viewer. The light frame is a theme-contrast comparison; no Paper server or editing is used.

![Current view on darwin](runs/2026-12-07T21-24-34-041Z/documents-2.png)

![Recorded interaction](runs/2026-12-07T21-24-34-041Z/documents.gif)

## retained

After the library switch the legacy notes are retained read-only. Dark by default; the light frame compares theme contrast. Fixture journal; no Paper server.

![Current view on darwin](runs/2026-12-07T21-24-34-041Z/retained-4.png)

![Recorded interaction](runs/2026-12-07T21-24-34-041Z/retained.gif)

## settings

Real Settings navigation and the approval choice at a narrow width. No server connection or credential is configured.

![Current view on darwin](runs/2026-12-07T21-24-34-041Z/settings-5.png)

![Recorded interaction](runs/2026-12-07T21-24-34-041Z/settings.gif)

## goals

Goal component with explicitly injected fixture snapshots and providers blocked. Saved worker chats use the ordinary composer; this is not live scheduler/provider proof.

![Current view on darwin](runs/2026-12-07T21-24-34-041Z/goals-8.png)

![Recorded interaction](runs/2026-12-07T21-24-34-041Z/goals.gif)

## profiles

Profile Settings controls with injected stable registry names. This tour makes no profile switch; real switching and Paper save protection have separate integration evidence.

![Current view on darwin](runs/2026-12-07T21-24-34-041Z/profiles-3.png)

![Recorded interaction](runs/2026-12-07T21-24-34-041Z/profiles.gif)

## adoption

Real recovery window with explicit fixture states; no migration is performed in this visual tour. Actual transaction/restart proof is separate.

![Current view on darwin](runs/2026-12-07T21-24-34-041Z/adoption-7.png)

![Recorded interaction](runs/2026-12-07T21-24-34-041Z/adoption.gif)
