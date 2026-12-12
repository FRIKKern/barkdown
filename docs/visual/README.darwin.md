# Visual health on darwin

Approved fixture captures of the real Electron UI on darwin (OS 25.6.0, Electron 44.5.1). The primary gallery in [README.md](README.md) is the Windows source machine's; this page stands beside it, never in its place. See [rules](RULES.md).

Reviewed by implementation sub-agent (Opus) on the MacBook Air. Darwin recapture for #225 on top of #224 (removed-note state in tabs/paper.js and sync-follow.js; no tour frame shows a Paper whose note a sync removed). 47 frames, environment unchanged, compared with the #224 approval run; 45 within tolerance, side-chat draft differs by one pixel. The review-required frame, workspace quick-open (0.25%), is the palette's selected row only: here the default Interaction notes is selected, where the #224 and #229 captures had Website. #225 contains all of #224's code, so that row depends on the host's pointer (selection follows pointermove, index.js:661), not on either change. Status pictures were retaken separately with npm run shots.

Source commit: 7b00add994d5af522ca230cd122f491aaeb81dfc; review: docs/visual/reviews/approval-7ece50a5cd50b03864c9d75c0032e4ab5565df9da5202b5a35913c7c91257b93.json.

## workspace

Real desktop navigation with disposable local notes; no cloud or provider.

![Current view on darwin](runs/2026-12-12T10-16-23-694Z/workspace-4.png)

![Recorded interaction](runs/2026-12-12T10-16-23-694Z/workspace.gif)

## chat

Shared main composer: draft, provider chooser and model chooser. No message is sent.

![Current view on darwin](runs/2026-12-12T10-16-23-694Z/chat-2.png)

![Recorded interaction](runs/2026-12-12T10-16-23-694Z/chat.gif)

## side-chat

A real saved side conversation and its independent composer, using disposable fixture state.

![Current view on darwin](runs/2026-12-12T10-16-23-694Z/side-chat-3.png)

![Recorded interaction](runs/2026-12-12T10-16-23-694Z/side-chat.gif)

## documents

Read-only legacy document viewer. The light frame is a theme-contrast comparison; no Paper server or editing is used.

![Current view on darwin](runs/2026-12-12T10-16-23-694Z/documents-2.png)

![Recorded interaction](runs/2026-12-12T10-16-23-694Z/documents.gif)

## retained

After the library switch the legacy notes are retained read-only. Dark by default; the light frame compares theme contrast. Fixture journal; no Paper server.

![Current view on darwin](runs/2026-12-12T10-16-23-694Z/retained-4.png)

![Recorded interaction](runs/2026-12-12T10-16-23-694Z/retained.gif)

## settings

Real Settings navigation and the approval choice at a narrow width. No server connection or credential is configured.

![Current view on darwin](runs/2026-12-12T10-16-23-694Z/settings-5.png)

![Recorded interaction](runs/2026-12-12T10-16-23-694Z/settings.gif)

## goals

Goal component with explicitly injected fixture snapshots and providers blocked. Saved worker chats use the ordinary composer; this is not live scheduler/provider proof.

![Current view on darwin](runs/2026-12-12T10-16-23-694Z/goals-8.png)

![Recorded interaction](runs/2026-12-12T10-16-23-694Z/goals.gif)

## profiles

Profile Settings controls with injected stable registry names. This tour makes no profile switch; real switching and Paper save protection have separate integration evidence.

![Current view on darwin](runs/2026-12-12T10-16-23-694Z/profiles-3.png)

![Recorded interaction](runs/2026-12-12T10-16-23-694Z/profiles.gif)

## adoption

Real recovery window with explicit fixture states; no migration is performed in this visual tour. Actual transaction/restart proof is separate.

![Current view on darwin](runs/2026-12-12T10-16-23-694Z/adoption-7.png)

![Recorded interaction](runs/2026-12-12T10-16-23-694Z/adoption.gif)

