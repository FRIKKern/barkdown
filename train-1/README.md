# barkdown `train/1`: visuell sammenligning fra Air

Toget: #225, #231, #238, #232, #233, #234, #237 og #239. Grunnlaget var `898c36a0`, og etter bildecommiten er toget på `98cdba9b`. Ikke godkjent. Det gjør leaden.

**Oppsett:** Klonet med `--depth 1`. `npm ci` i roten og i `app`. `BARKDOWN_TEST_BP_SOURCE` peker på den pakkede Barkpark på `app/BARKPARK_REF` (`1482fb675`, hentet med `npm run doctor` inn i `runtime/`), og `BARKDOWN_MOCK_KEYCHAIN=1` er satt. Hvert steg kjørte under `visual-lock`, holdt av en `sleep 1200`-prosess med grense på 19 min. Steget startet først når `air-mm-u1` og `air-mm-u2` var `busy=false` og 1-minutts load var under 24.

| Steg | Tid | Resultat |
|---|---|---|
| `npm run shots` | 72 s | 6 bilder og manifest, 42 skjermbilder sjekket |
| `npm run shots:sync-locked` | 18 s | 16 bilder |
| `npm run visual:capture` nr. 1 | 30 s | `docs/visual/runs/2026-12-12T15-43-40-873Z`, 47 rammer |
| `npm run visual:capture` nr. 2 | 31 s | `docs/visual/runs/2026-12-12T15-44-11-758Z`, 47 rammer |
| `npm run visual:compare` | – | fangst 2 mot darwin-baseline `2026-12-12T13-53-59-832Z` (fra `6b501d2d`, 41 commits før toget). Samme miljø (`environmentChanged: false`). |

## Fangsten er deterministisk (#239)

Fangst 1 og fangst 2 er sammenlignet med repoets `comparePixels` (toleranse 20):

- **`workspace/quick-open`:** 0 endrede piksler (`within-tolerance`), og geometrien er lik.
- **Resten:** 45 av 47 rammer har 0 endrede piksler. Unntaket er `side-chat/open` og `side-chat/draft`, som skiller seg med **2 px (0,0002 %)** i området (1050–1052, 690–692). Det er det eneste som varierer mellom to fangster på rad. Det samme ene avviket finnes også mot baseline, så det er støy i fangsten og kommer ikke fra toget.

## Per flate mot baseline

| Flate | Endring | Trolig PR |
|---|---|---|
| `documents` open / dark / light, `retained` open / dark / light | **46 px (0,0057 %)** i sidepanelet, x 173–178, y 99–109 (`small-difference`, ingen hot tiles). Et grep-håndtak ⋮⋮ har kommet til høyre for den aktive Pages-raden «Interaction notes». | **#237** (Pages fra tastaturet) |
| `workspace/quick-open` | **0 px**. Bare geometrien er endret: hver rad har fått en id (`bw-palette-option-0` … `-12`). Boksene er like. | **#233** (hurtigåpning for skjermlesere) |
| `side-chat` open / draft | 2 px (0,0002 %), den samme støyen som mellom fangst 1 og 2 | ingen (støy) |
| De andre 37 rammene (workspace, chat, settings, goals, profiles, adoption, retained badge/interrupted) | 0 px | – |
| @-velgeren | Finnes ikke i fangstturen. #234 gjelder skjermleseren (ARIA), og det gir ingen piksler å måle. | #234: ikke målbart her |
| Cloud sync-linja og tokenfeltet | Finnes ikke i fangstturen (`visual-capture.mjs` har ingen Cloud sync-, token- eller @-trinn). Se de låste sync-bildene under. | #232 / #238 / #231: ikke dekket av turen |

### Låste Cloud sync-bilder (`shots:sync-locked`, mot forrige `train/1`)

- **Størrelse:** Alle 12 element-bilder er 16 px større, med 8 px marg på hver side (for eksempel 646×292 → 662×308). Det kommer fra **#239**.
- **Innhold (marg skåret bort):** Det eneste som er endret, er server-linja «127.0.0.1:**50188** → **55479** · acme / notes / production» (bbox 55,61–224,71; 472–861 px). Porten er tilfeldig for hver kjøring. Tokenfeltet, avvisningsteksten og knappene er piksellike, i både lyst og mørkt, ved 390 og desktop.
- **#232:** Merket forsvinner når feltet redigeres, og et stillbilde fanger ikke det. **#238** (linja for bildesynk) og **#231** vises ikke i noen av disse bildene.

### Status-bildene (`shots`)

`paper-dark/light`, `quick-open`, `slash-menu` og `settings-barkpark` har 0,21–0,48 % endret (`review-required`). Alt ligger i chattekolonnen og avsnittet som blir lagt til på slutten. Det er et ekte agentsvar med annen ordlyd og andre tall for tokens og pris, så det kommer ikke fra toget ([diff](status-paper-dark-diff.png)).

## Bilder

| | |
|---|---|
| Pages-raden, baseline (zoom) | ![](pages-row-baseline-zoom.png) |
| Pages-raden, `train/1` (zoom): ⋮⋮ fra #237 | ![](pages-row-train-zoom.png) |
| `documents/open`, diff mot baseline | ![](documents-open-diff.png) |
| `documents/open` [baseline](documents-open-baseline.png) · [train](documents-open-train.png) | |
| `side-chat/open`, diff (2 px støy) | ![](side-chat-open-diff.png) |
| `workspace/quick-open`, train (0 px endret) | ![](workspace-quick-open-train.png) |
| Låst sync, avvist, mørk desktop, innhold-diff | ![](sync-locked-refused-dark-desktop-inner-diff.png) |
| Server-linja før / etter | ![](sync-server-line-before.png) ![](sync-server-line-after.png) |
| Status `paper-dark`, diff (agentsvar) | ![](status-paper-dark-diff.png) |

## Ikke gjort

- **Godkjenning:** `visual:approve` er ikke kjørt.
- **Fangstmappene:** De to fangstmappene og `comparison.json` er ikke committet til `train/1`, fordi bare bildene fra `shots` skulle dit. Rapporten og diff-bildene ligger her.
- **#232, #238 og #231:** Turen dekker ikke Cloud sync-feilene og @-velgeren. Hvis disse skal ha pikselbevis, trengs det egne trinn i `visual-capture.mjs` eller egne `shots`.
