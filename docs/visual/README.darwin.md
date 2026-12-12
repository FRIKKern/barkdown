# Visual health on darwin

Approved fixture captures of the real Electron UI on darwin (OS 25.6.0, Electron 44.5.1). The primary gallery in [README.md](README.md) is the Windows source machine's; this page stands beside it, never in its place. See [rules](RULES.md).

Reviewed by implementation sub-agent (Opus) on the MacBook Air. Darwin recapture for #229 (Cloud sync locked card; renderer change limited to sync-settings.js and the [aria-invalid]/placeholder rules in styles.css, which no tour frame shows). 47 frames, environment unchanged; 46 within tolerance. One review-required frame, workspace quick-open (0.25% of pixels): the palette list and its styling are identical, only the selected row differs (Website instead of Interaction notes). Palette selection follows pointermove (index.js:661); nothing in this PR touches quick-open or the capture harness, and an immediate recapture gave the same frame, so it is the pointer position on this host, not a code change. Status pictures and the 16 locked-card pictures were retaken separately (npm run shots, npm run shots:sync-locked).

Source commit: 66e0b7b0bd9a51499f54506298621fcba6eca3a2; review: docs/visual/reviews/approval-760ee6dab19ca2e78dc853ecc69e385fd3cf1182909828646bdc652fe8e82ed0.json.

## workspace

Real desktop navigation with disposable local notes; no cloud or provider.

![Current view on darwin](runs/2026-12-12T10-10-39-687Z/workspace-4.png)

![Recorded interaction](runs/2026-12-12T10-10-39-687Z/workspace.gif)

## chat

Shared main composer: draft, provider chooser and model chooser. No message is sent.

![Current view on darwin](runs/2026-12-12T10-10-39-687Z/chat-2.png)

![Recorded interaction](runs/2026-12-12T10-10-39-687Z/chat.gif)

## side-chat

A real saved side conversation and its independent composer, using disposable fixture state.

![Current view on darwin](runs/2026-12-12T10-10-39-687Z/side-chat-3.png)

![Recorded interaction](runs/2026-12-12T10-10-39-687Z/side-chat.gif)

## documents

Read-only legacy document viewer. The light frame is a theme-contrast comparison; no Paper server or editing is used.

![Current view on darwin](runs/2026-12-12T10-10-39-687Z/documents-2.png)

![Recorded interaction](runs/2026-12-12T10-10-39-687Z/documents.gif)

## retained

After the library switch the legacy notes are retained read-only. Dark by default; the light frame compares theme contrast. Fixture journal; no Paper server.

![Current view on darwin](runs/2026-12-12T10-10-39-687Z/retained-4.png)

![Recorded interaction](runs/2026-12-12T10-10-39-687Z/retained.gif)

## settings

Real Settings navigation and the approval choice at a narrow width. No server connection or credential is configured.

![Current view on darwin](runs/2026-12-12T10-10-39-687Z/settings-5.png)

![Recorded interaction](runs/2026-12-12T10-10-39-687Z/settings.gif)

## goals

Goal component with explicitly injected fixture snapshots and providers blocked. Saved worker chats use the ordinary composer; this is not live scheduler/provider proof.

![Current view on darwin](runs/2026-12-12T10-10-39-687Z/goals-8.png)

![Recorded interaction](runs/2026-12-12T10-10-39-687Z/goals.gif)

## profiles

Profile Settings controls with injected stable registry names. This tour makes no profile switch; real switching and Paper save protection have separate integration evidence.

![Current view on darwin](runs/2026-12-12T10-10-39-687Z/profiles-3.png)

![Recorded interaction](runs/2026-12-12T10-10-39-687Z/profiles.gif)

## adoption

Real recovery window with explicit fixture states; no migration is performed in this visual tour. Actual transaction/restart proof is separate.

![Current view on darwin](runs/2026-12-12T10-10-39-687Z/adoption-7.png)

![Recorded interaction](runs/2026-12-12T10-10-39-687Z/adoption.gif)

