# #232 visuell sammenligning og fokusring på Air, 2026-12-12

PR: [#232](https://github.com/FRIKKern/barkdown/pull/232), gren `feat/token-field-invalid-clears`, head `327405a7`.
Vert: Air (darwin arm64; `environmentChanged: false`). Kjørt under `~/fleet-ops/visual-lock`, med `BARKDOWN_MOCK_KEYCHAIN=1` og `BARKDOWN_TEST_BP_SOURCE` = pakket Barkpark `1482fb675` (darwin-arm64).

## 1. capture og compare

Kandidat: `docs/visual/runs/2026-12-12T13-21-09-296Z`. Baseline (darwin): `docs/visual/runs/2026-12-12T10-10-39-687Z` (`66e0b7b0b`).
**Ikke godkjent.** `node scripts/visual.mjs check` stopper fortsatt på snubletråden (darwin, win32).

| Flate | Steg | Utslag | Endrede piksler | Andel |
|---|---|---|---|---|
| workspace | quick-open | review-required | 2 009 av 814 000 | 0,247 % |
| side-chat | open | small-difference | 2 | 0,0002 % |
| øvrige 45 (med settings/barkpark) | | within-tolerance | 0 | 0 % |

- **workspace / quick-open** ([diff](visual-2026-12-12T13-21-09-296Z/diff/workspace-1-diff.png), [etter](visual-2026-12-12T13-21-09-296Z/frames/workspace-1-etter.png), [baseline](visual-2026-12-12T13-21-09-296Z/frames/workspace-1-baseline.png)): markert rad i hurtigåpneren er «Interaction notes», mot «Website» i baselinen. **Ikke forventet ut fra PR-en**, som bare endrer `sync-settings.js`. Utslaget er identisk med #224 og kommer fra baselinerammen.
- **side-chat / open**: 2 piksler kantutjevning, som i #224.
- Endringen PR-en gjør (tokenfeltet mister `aria-invalid` og rød kant når det redigeres) finnes ikke i fikstur-turen. Settings › Barkpark viser ikke en avvist token der, så den er ikke synlig i disse 47 rammene. Den bevises av `tests/sync-settings.test.mjs` og bildene i `docs/images/sync-settings/`.

Alle diff-bilder: [diff/](visual-2026-12-12T13-21-09-296Z/diff/), [comparison.json](visual-2026-12-12T13-21-09-296Z/comparison.json).

Godkjenning (ikke kjørt), på Air i en klon av `feat/token-field-invalid-clears` på `327405a7` etter ny `visual:capture` og `visual:compare`:

```sh
npm run visual:approve -- --reviewer "<navn>" --note "<hva som ble sett på, grenser, atferdstester>"
```

Den skriver `docs/visual/approved.darwin.json`. Klonen herfra er slettet, så kandidaten må fanges på nytt.

## 2. Fokusringen i «refused»: appen eller utsnittet?

**Det er utsnittet, ikke appen.** Ringen tegnes helt i appen.

Gjenskapt som i `app/tests/sync-settings-locked.live.mjs` (samme flytting av profilen, samme kontraktsfakes, Tab fra Disconnect, feil token, Enter). Feltet hadde fokus (`:focus-visible` sann) og `aria-invalid="true"`. Målt med `getBoundingClientRect` og beregnet stil ([measure.json](fokusring/measure.json)):

| | Felt venstre–høyre | outline | Ringens ytterkant | `#bp-sync` venstre–høyre |
|---|---|---|---|---|
| desktop (1280), mørk og lys | 405–1051 | 2px solid, offset 2px | 401–1055 | 405–1051 |
| 390, mørk og lys | 49–341 | 2px solid, offset 2px | 45–345 | 49–341 |

- Feltet er nøyaktig like bredt som `#bp-sync`, og ringen går 4 px (offset 2 + bredde 2) utenfor på hver side.
- Ingen forelder klipper: `label.bw-sync-field`, `div.bw-set`, `form.bw-sync-unlock`, `div#bp-sync` og `section` har alle `overflow: visible`, `clip-path: none` og `contain: none`. Nærmeste klippende forelder er `div.bw-settings-body` (`overflow: auto`) med 28 px padding (innerboks 377–1079, og 21–369 ved 390), så ringen ligger godt innenfor.
- Bildeskriptet tar `locator('#bp-sync').screenshot()` (via `shootSection`). Playwright klipper til elementets boks, og den slutter akkurat der feltet slutter. Derfor mister alle fire `locked-refused-*`-bildene 4 px av ringen til venstre og høyre. `locked-focus-*` tas med samme utsnitt av samme felt, så de rammes trolig likt (ikke målt her).

Bilder: [vindu, 16 px bredere](fokusring/refused-window-dark-390.png) viser hele ringen; [elementutsnitt som i skriptet](fokusring/refused-section-dark-390.png) kutter den. Alle fire varianter ligger i [fokusring/](fokusring/).

Rettingen hører hjemme i bildeskriptet, for eksempel et `page.screenshot({clip})` på `#bp-sync`-boksen utvidet med minst 4 px, eller et utsnitt av `.bw-settings-body`. Appens CSS trenger ingen endring. Ingen kode er pushet.
