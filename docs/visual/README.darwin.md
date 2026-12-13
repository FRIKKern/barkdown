# Visual health on darwin

Approved fixture captures of the real Electron UI on darwin (OS 25.6.0, Electron 44.5.1). The primary gallery in [README.md](README.md) is the Windows source machine's; this page stands beside it, never in its place. See [rules](RULES.md).

Reviewed by Air. #272 at f7400d4d (open sidebar ends above the toast row at 760 px and below) against the darwin train/4 baseline (2026-12-13T02-10-51): 47 of 47 frames within tolerance with 0 changed pixels (largest mean error 1.2e-04, pixel noise); no geometry change, environment unchanged. No captured frame shows the open narrow sidebar with a toast, so the expected change is not in the frames; it was checked separately on the Air at 390x760 light/dark: with one error toast the sidebar ends at 703.9 and the toast row starts at 711.9, below the account row (ends 693.9), covering neither the badge nor the focused Try again; with 0 toasts the sidebar reaches the window bottom (760). Status shots: editing.gif, paper-light.png and settings-barkpark.png re-shot; manifest updated.

Source commit: f7400d4d50b4aaf952d6bdbc9a829a067b2fe74c; review: docs/visual/reviews/approval-722e038650ff9b6950c2a711b12fa7a46ac7be3ba397dac1f4ce0bae8f2b20a8.json.

## workspace

Real desktop navigation with disposable local notes; no cloud or provider.

![Current view on darwin](runs/2026-12-13T04-45-27-693Z/workspace-4.png)

![Recorded interaction](runs/2026-12-13T04-45-27-693Z/workspace.gif)

## chat

Shared main composer: draft, provider chooser and model chooser. No message is sent.

![Current view on darwin](runs/2026-12-13T04-45-27-693Z/chat-2.png)

![Recorded interaction](runs/2026-12-13T04-45-27-693Z/chat.gif)

## side-chat

A real saved side conversation and its independent composer, using disposable fixture state.

![Current view on darwin](runs/2026-12-13T04-45-27-693Z/side-chat-3.png)

![Recorded interaction](runs/2026-12-13T04-45-27-693Z/side-chat.gif)

## documents

Read-only legacy document viewer. The light frame is a theme-contrast comparison; no Paper server or editing is used.

![Current view on darwin](runs/2026-12-13T04-45-27-693Z/documents-2.png)

![Recorded interaction](runs/2026-12-13T04-45-27-693Z/documents.gif)

## retained

After the library switch the legacy notes are retained read-only. Dark by default; the light frame compares theme contrast. Fixture journal; no Paper server.

![Current view on darwin](runs/2026-12-13T04-45-27-693Z/retained-4.png)

![Recorded interaction](runs/2026-12-13T04-45-27-693Z/retained.gif)

## settings

Real Settings navigation and the approval choice at a narrow width. No server connection or credential is configured.

![Current view on darwin](runs/2026-12-13T04-45-27-693Z/settings-5.png)

![Recorded interaction](runs/2026-12-13T04-45-27-693Z/settings.gif)

## goals

Goal component with explicitly injected fixture snapshots and providers blocked. Saved worker chats use the ordinary composer; this is not live scheduler/provider proof.

![Current view on darwin](runs/2026-12-13T04-45-27-693Z/goals-8.png)

![Recorded interaction](runs/2026-12-13T04-45-27-693Z/goals.gif)

## profiles

Profile Settings controls with injected stable registry names. This tour makes no profile switch; real switching and Paper save protection have separate integration evidence.

![Current view on darwin](runs/2026-12-13T04-45-27-693Z/profiles-3.png)

![Recorded interaction](runs/2026-12-13T04-45-27-693Z/profiles.gif)

## adoption

Real recovery window with explicit fixture states; no migration is performed in this visual tour. Actual transaction/restart proof is separate.

![Current view on darwin](runs/2026-12-13T04-45-27-693Z/adoption-7.png)

![Recorded interaction](runs/2026-12-13T04-45-27-693Z/adoption.gif)

