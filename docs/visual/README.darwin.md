# Visual health on darwin

Approved fixture captures of the real Electron UI on darwin (OS 25.6.0, Electron 44.5.1). The primary gallery in [README.md](README.md) is the Windows source machine's; this page stands beside it, never in its place. See [rules](RULES.md).

Reviewed by Air. train/4 at d98bebb2 (#261 #262 #263 #265, train/5 #266 #267 #268, #271) against the darwin train/3 baseline (2026-12-12T22-37-29): 46 of 47 frames within tolerance with 0 changed pixels, side-chat draft a small difference (2e-06, pixel noise); no geometry change, environment unchanged. No captured frame covers what the members changed: #266 deleted-notes sheet (its own 04/06 retakes live in its paper-deletions runs), #267 Opening line during a profile switch, #268 outline ring, #271 narrow toasts; those were checked separately on the Air. Status shots: editing.gif and settings-barkpark.png re-shot; manifest updated.

Source commit: d98bebb21e6fc1a7732d07d0f5b6db9bf7d82f00; review: docs/visual/reviews/approval-9de3c9c463fc0923007bfc2dd0b373ef8dcece0243a1336d35da677af1e2baa7.json.

## workspace

Real desktop navigation with disposable local notes; no cloud or provider.

![Current view on darwin](runs/2026-12-13T02-10-51-831Z/workspace-4.png)

![Recorded interaction](runs/2026-12-13T02-10-51-831Z/workspace.gif)

## chat

Shared main composer: draft, provider chooser and model chooser. No message is sent.

![Current view on darwin](runs/2026-12-13T02-10-51-831Z/chat-2.png)

![Recorded interaction](runs/2026-12-13T02-10-51-831Z/chat.gif)

## side-chat

A real saved side conversation and its independent composer, using disposable fixture state.

![Current view on darwin](runs/2026-12-13T02-10-51-831Z/side-chat-3.png)

![Recorded interaction](runs/2026-12-13T02-10-51-831Z/side-chat.gif)

## documents

Read-only legacy document viewer. The light frame is a theme-contrast comparison; no Paper server or editing is used.

![Current view on darwin](runs/2026-12-13T02-10-51-831Z/documents-2.png)

![Recorded interaction](runs/2026-12-13T02-10-51-831Z/documents.gif)

## retained

After the library switch the legacy notes are retained read-only. Dark by default; the light frame compares theme contrast. Fixture journal; no Paper server.

![Current view on darwin](runs/2026-12-13T02-10-51-831Z/retained-4.png)

![Recorded interaction](runs/2026-12-13T02-10-51-831Z/retained.gif)

## settings

Real Settings navigation and the approval choice at a narrow width. No server connection or credential is configured.

![Current view on darwin](runs/2026-12-13T02-10-51-831Z/settings-5.png)

![Recorded interaction](runs/2026-12-13T02-10-51-831Z/settings.gif)

## goals

Goal component with explicitly injected fixture snapshots and providers blocked. Saved worker chats use the ordinary composer; this is not live scheduler/provider proof.

![Current view on darwin](runs/2026-12-13T02-10-51-831Z/goals-8.png)

![Recorded interaction](runs/2026-12-13T02-10-51-831Z/goals.gif)

## profiles

Profile Settings controls with injected stable registry names. This tour makes no profile switch; real switching and Paper save protection have separate integration evidence.

![Current view on darwin](runs/2026-12-13T02-10-51-831Z/profiles-3.png)

![Recorded interaction](runs/2026-12-13T02-10-51-831Z/profiles.gif)

## adoption

Real recovery window with explicit fixture states; no migration is performed in this visual tour. Actual transaction/restart proof is separate.

![Current view on darwin](runs/2026-12-13T02-10-51-831Z/adoption-7.png)

![Recorded interaction](runs/2026-12-13T02-10-51-831Z/adoption.gif)

