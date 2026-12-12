# Visual health on darwin

Approved fixture captures of the real Electron UI on darwin (OS 25.6.0, Electron 44.5.1). The primary gallery in [README.md](README.md) is the Windows source machine's; this page stands beside it, never in its place. See [rules](RULES.md).

Reviewed by O3-lead. barkdown train/1 (#225 #231 #238 #232 #233 #234 #237 #239 #242): only #237's grip handle on the focused active Pages row (intended, focus kept after rebuild) + 2px side-chat antialiasing; capture now deterministic (#239); #242 changes only the lockfile in the fingerprint.

Source commit: ac519f094bfb1be59fd8ff39422a0d2d65377411; review: docs/visual/reviews/approval-183cbddadc8f61e7a46acb412f25df431b921c7da816962ea5501213560da404.json.

## workspace

Real desktop navigation with disposable local notes; no cloud or provider.

![Current view on darwin](runs/2026-12-12T17-49-50-875Z/workspace-4.png)

![Recorded interaction](runs/2026-12-12T17-49-50-875Z/workspace.gif)

## chat

Shared main composer: draft, provider chooser and model chooser. No message is sent.

![Current view on darwin](runs/2026-12-12T17-49-50-875Z/chat-2.png)

![Recorded interaction](runs/2026-12-12T17-49-50-875Z/chat.gif)

## side-chat

A real saved side conversation and its independent composer, using disposable fixture state.

![Current view on darwin](runs/2026-12-12T17-49-50-875Z/side-chat-3.png)

![Recorded interaction](runs/2026-12-12T17-49-50-875Z/side-chat.gif)

## documents

Read-only legacy document viewer. The light frame is a theme-contrast comparison; no Paper server or editing is used.

![Current view on darwin](runs/2026-12-12T17-49-50-875Z/documents-2.png)

![Recorded interaction](runs/2026-12-12T17-49-50-875Z/documents.gif)

## retained

After the library switch the legacy notes are retained read-only. Dark by default; the light frame compares theme contrast. Fixture journal; no Paper server.

![Current view on darwin](runs/2026-12-12T17-49-50-875Z/retained-4.png)

![Recorded interaction](runs/2026-12-12T17-49-50-875Z/retained.gif)

## settings

Real Settings navigation and the approval choice at a narrow width. No server connection or credential is configured.

![Current view on darwin](runs/2026-12-12T17-49-50-875Z/settings-5.png)

![Recorded interaction](runs/2026-12-12T17-49-50-875Z/settings.gif)

## goals

Goal component with explicitly injected fixture snapshots and providers blocked. Saved worker chats use the ordinary composer; this is not live scheduler/provider proof.

![Current view on darwin](runs/2026-12-12T17-49-50-875Z/goals-8.png)

![Recorded interaction](runs/2026-12-12T17-49-50-875Z/goals.gif)

## profiles

Profile Settings controls with injected stable registry names. This tour makes no profile switch; real switching and Paper save protection have separate integration evidence.

![Current view on darwin](runs/2026-12-12T17-49-50-875Z/profiles-3.png)

![Recorded interaction](runs/2026-12-12T17-49-50-875Z/profiles.gif)

## adoption

Real recovery window with explicit fixture states; no migration is performed in this visual tour. Actual transaction/restart proof is separate.

![Current view on darwin](runs/2026-12-12T17-49-50-875Z/adoption-7.png)

![Recorded interaction](runs/2026-12-12T17-49-50-875Z/adoption.gif)

