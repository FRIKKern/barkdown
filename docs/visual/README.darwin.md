# Visual health on darwin

Approved fixture captures of the real Electron UI on darwin (OS 25.6.0, Electron 44.5.1). The primary gallery in [README.md](README.md) is the Windows source machine's; this page stands beside it, never in its place. See [rules](RULES.md).

Reviewed by Claude (Unhobbling). On MacBook Air, same capture environment as the prior macOS baseline (darwin 25.6.0, Electron 44.5.1, scale 1). Inspected the comparison: 43 of 47 fixture frames within tolerance, no geometry change; the 4 small differences are single anti-aliasing pixels (the goal textarea resize grip in the three new-goal frames, one glyph edge in quick-open). The change is test-harness only: tests/lib/playwright.mjs now refuses every launch on a machine marked ~/.config/fleet/no-browser and is otherwise unchanged, so no pixel was expected to move. tests/no-browser.test.mjs and the capture-hook tests passed on the Mac mini. Fixture tour with disposable profiles, providers blocked.

Source commit: a4d533cb2572fcc1ddd925d5104f0136959c935d; review: docs/visual/reviews/approval-4e94c1b80ddbe0e5f917360f3d2fcd2198a515ff018207231aae8aa958921b41.json.

## workspace

Real desktop navigation with disposable local notes; no cloud or provider.

![Current view on darwin](runs/2026-12-11T05-56-17-447Z/workspace-4.png)

![Recorded interaction](runs/2026-12-11T05-56-17-447Z/workspace.gif)

## chat

Shared main composer: draft, provider chooser and model chooser. No message is sent.

![Current view on darwin](runs/2026-12-11T05-56-17-447Z/chat-2.png)

![Recorded interaction](runs/2026-12-11T05-56-17-447Z/chat.gif)

## side-chat

A real saved side conversation and its independent composer, using disposable fixture state.

![Current view on darwin](runs/2026-12-11T05-56-17-447Z/side-chat-3.png)

![Recorded interaction](runs/2026-12-11T05-56-17-447Z/side-chat.gif)

## documents

Read-only legacy document viewer. The light frame is a theme-contrast comparison; no Paper server or editing is used.

![Current view on darwin](runs/2026-12-11T05-56-17-447Z/documents-2.png)

![Recorded interaction](runs/2026-12-11T05-56-17-447Z/documents.gif)

## retained

After the library switch the legacy notes are retained read-only. Dark by default; the light frame compares theme contrast. Fixture journal; no Paper server.

![Current view on darwin](runs/2026-12-11T05-56-17-447Z/retained-4.png)

![Recorded interaction](runs/2026-12-11T05-56-17-447Z/retained.gif)

## settings

Real Settings navigation and the approval choice at a narrow width. No server connection or credential is configured.

![Current view on darwin](runs/2026-12-11T05-56-17-447Z/settings-5.png)

![Recorded interaction](runs/2026-12-11T05-56-17-447Z/settings.gif)

## goals

Goal component with explicitly injected fixture snapshots and providers blocked. Saved worker chats use the ordinary composer; this is not live scheduler/provider proof.

![Current view on darwin](runs/2026-12-11T05-56-17-447Z/goals-8.png)

![Recorded interaction](runs/2026-12-11T05-56-17-447Z/goals.gif)

## profiles

Profile Settings controls with injected stable registry names. This tour makes no profile switch; real switching and Paper save protection have separate integration evidence.

![Current view on darwin](runs/2026-12-11T05-56-17-447Z/profiles-3.png)

![Recorded interaction](runs/2026-12-11T05-56-17-447Z/profiles.gif)

## adoption

Real recovery window with explicit fixture states; no migration is performed in this visual tour. Actual transaction/restart proof is separate.

![Current view on darwin](runs/2026-12-11T05-56-17-447Z/adoption-7.png)

![Recorded interaction](runs/2026-12-11T05-56-17-447Z/adoption.gif)

