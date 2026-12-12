# Visual health on darwin

Approved fixture captures of the real Electron UI on darwin (OS 25.6.0, Electron 44.5.1). The primary gallery in [README.md](README.md) is the Windows source machine's; this page stands beside it, never in its place. See [rules](RULES.md).

Reviewed by O3 lead (agent on Air). Darwin recapture for PR #227 (Node GIF encoder) at 214fe7b7 on the MacBook Air (darwin 25.6.0, arm64), the darwin baseline machine; environmentChanged false. Compared with run 2026-12-11T19-39-43-244Z (#220): 47 frames, 47 paired, none new or removed, no geometry change; visual:compare rates 45 within tolerance and 2 small-difference (side-chat open 2 px, workspace quick-open 1 px of 814000). Exact pixel check: 36 frames byte-identical; 11 frames differ in 615 px in all, largest settings approvals-narrow 415 px (a 1 px horizontal line under the tab bar and the rounded corners of the segmented control and code chips), max channel delta 29. I viewed the stills and zoomed before/after/diff crops of quick-open, side-chat, settings approvals-narrow, retained light and profiles narrow: every changed pixel is antialiasing on rounded borders, checkbox outlines, icons or glyph edges, with identical layout, text and colours. Expected: the PR changes only the status-GIF encoder and dependencies, not renderer code. GIFs are built from these same stills, so their few-byte size changes follow from the same pixels. Electron launched with --use-mock-keychain via a local preload (not committed). Behaviour tests: not run here; CI covers them.

Source commit: 214fe7b7653cf63c94a13daf918d1278cfa2a740; review: docs/visual/reviews/approval-eb9ffe92e9120c224e9036b3cebac6e6ea67a993d593d8bb5ed8f1ac7d804fee.json.

## workspace

Real desktop navigation with disposable local notes; no cloud or provider.

![Current view on darwin](runs/2026-12-12T06-46-21-936Z/workspace-4.png)

![Recorded interaction](runs/2026-12-12T06-46-21-936Z/workspace.gif)

## chat

Shared main composer: draft, provider chooser and model chooser. No message is sent.

![Current view on darwin](runs/2026-12-12T06-46-21-936Z/chat-2.png)

![Recorded interaction](runs/2026-12-12T06-46-21-936Z/chat.gif)

## side-chat

A real saved side conversation and its independent composer, using disposable fixture state.

![Current view on darwin](runs/2026-12-12T06-46-21-936Z/side-chat-3.png)

![Recorded interaction](runs/2026-12-12T06-46-21-936Z/side-chat.gif)

## documents

Read-only legacy document viewer. The light frame is a theme-contrast comparison; no Paper server or editing is used.

![Current view on darwin](runs/2026-12-12T06-46-21-936Z/documents-2.png)

![Recorded interaction](runs/2026-12-12T06-46-21-936Z/documents.gif)

## retained

After the library switch the legacy notes are retained read-only. Dark by default; the light frame compares theme contrast. Fixture journal; no Paper server.

![Current view on darwin](runs/2026-12-12T06-46-21-936Z/retained-4.png)

![Recorded interaction](runs/2026-12-12T06-46-21-936Z/retained.gif)

## settings

Real Settings navigation and the approval choice at a narrow width. No server connection or credential is configured.

![Current view on darwin](runs/2026-12-12T06-46-21-936Z/settings-5.png)

![Recorded interaction](runs/2026-12-12T06-46-21-936Z/settings.gif)

## goals

Goal component with explicitly injected fixture snapshots and providers blocked. Saved worker chats use the ordinary composer; this is not live scheduler/provider proof.

![Current view on darwin](runs/2026-12-12T06-46-21-936Z/goals-8.png)

![Recorded interaction](runs/2026-12-12T06-46-21-936Z/goals.gif)

## profiles

Profile Settings controls with injected stable registry names. This tour makes no profile switch; real switching and Paper save protection have separate integration evidence.

![Current view on darwin](runs/2026-12-12T06-46-21-936Z/profiles-3.png)

![Recorded interaction](runs/2026-12-12T06-46-21-936Z/profiles.gif)

## adoption

Real recovery window with explicit fixture states; no migration is performed in this visual tour. Actual transaction/restart proof is separate.

![Current view on darwin](runs/2026-12-12T06-46-21-936Z/adoption-7.png)

![Recorded interaction](runs/2026-12-12T06-46-21-936Z/adoption.gif)

