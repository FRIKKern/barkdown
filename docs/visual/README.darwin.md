# Visual health on darwin

Approved fixture captures of the real Electron UI on darwin (OS 25.6.0, Electron 44.5.1). The primary gallery in [README.md](README.md) is the Windows source machine's; this page stands beside it, never in its place. See [rules](RULES.md).

Reviewed by implementation sub-agent (Opus) on the MacBook Air. Darwin recapture for #224 (sync-follow.js and a 5-line hook in index.js; no tour frame shows a sync-followed Paper). 47 frames, environment unchanged; 45 within tolerance, side-chat open differs by one pixel. One review-required frame, workspace quick-open (0.25%): the palette list and its styling are identical, only the selected row differs (Website instead of Interaction notes). Palette selection follows pointermove (index.js:661); this PR does not touch quick-open or the capture harness, and the same frame came out in both #229 captures on this host minutes earlier, so it is the host's pointer, not this change. Status pictures were retaken separately with npm run shots.

Source commit: 11dafab4775a397b3022514f336d2e9495278145; review: docs/visual/reviews/approval-ae6808e973e061146674cec6c9918bf91cd38356ca7d2a819156e96137d80691.json.

## workspace

Real desktop navigation with disposable local notes; no cloud or provider.

![Current view on darwin](runs/2026-12-12T10-13-48-332Z/workspace-4.png)

![Recorded interaction](runs/2026-12-12T10-13-48-332Z/workspace.gif)

## chat

Shared main composer: draft, provider chooser and model chooser. No message is sent.

![Current view on darwin](runs/2026-12-12T10-13-48-332Z/chat-2.png)

![Recorded interaction](runs/2026-12-12T10-13-48-332Z/chat.gif)

## side-chat

A real saved side conversation and its independent composer, using disposable fixture state.

![Current view on darwin](runs/2026-12-12T10-13-48-332Z/side-chat-3.png)

![Recorded interaction](runs/2026-12-12T10-13-48-332Z/side-chat.gif)

## documents

Read-only legacy document viewer. The light frame is a theme-contrast comparison; no Paper server or editing is used.

![Current view on darwin](runs/2026-12-12T10-13-48-332Z/documents-2.png)

![Recorded interaction](runs/2026-12-12T10-13-48-332Z/documents.gif)

## retained

After the library switch the legacy notes are retained read-only. Dark by default; the light frame compares theme contrast. Fixture journal; no Paper server.

![Current view on darwin](runs/2026-12-12T10-13-48-332Z/retained-4.png)

![Recorded interaction](runs/2026-12-12T10-13-48-332Z/retained.gif)

## settings

Real Settings navigation and the approval choice at a narrow width. No server connection or credential is configured.

![Current view on darwin](runs/2026-12-12T10-13-48-332Z/settings-5.png)

![Recorded interaction](runs/2026-12-12T10-13-48-332Z/settings.gif)

## goals

Goal component with explicitly injected fixture snapshots and providers blocked. Saved worker chats use the ordinary composer; this is not live scheduler/provider proof.

![Current view on darwin](runs/2026-12-12T10-13-48-332Z/goals-8.png)

![Recorded interaction](runs/2026-12-12T10-13-48-332Z/goals.gif)

## profiles

Profile Settings controls with injected stable registry names. This tour makes no profile switch; real switching and Paper save protection have separate integration evidence.

![Current view on darwin](runs/2026-12-12T10-13-48-332Z/profiles-3.png)

![Recorded interaction](runs/2026-12-12T10-13-48-332Z/profiles.gif)

## adoption

Real recovery window with explicit fixture states; no migration is performed in this visual tour. Actual transaction/restart proof is separate.

![Current view on darwin](runs/2026-12-12T10-13-48-332Z/adoption-7.png)

![Recorded interaction](runs/2026-12-12T10-13-48-332Z/adoption.gif)

