# #224 visuell sammenligning på Air, 2026-12-12

PR: [#224](https://github.com/FRIKKern/barkdown/pull/224), gren `feat/sync-reaches-open-papers`, head `6b501d2d`.
Vert: Air (darwin arm64, Electron som i baselinen; `environmentChanged: false`). Kjørt under `~/fleet-ops/visual-lock`, med `BARKDOWN_MOCK_KEYCHAIN=1` og `BARKDOWN_TEST_BP_SOURCE` = pakket Barkpark `1482fb675` (darwin-arm64).

Kommandoer: `npm run visual:capture`, så `npm run visual:compare`.
Kandidat: `docs/visual/runs/2026-12-12T13-10-23-846Z`. Baseline (darwin): `docs/visual/runs/2026-12-12T10-10-39-687Z` (fanget på `66e0b7b0b`).

**Ikke godkjent.** Baselinen er ikke godtatt; det avgjør leaden. `node scripts/visual.mjs check` stopper fortsatt med «Visual tripwire: … changed on every approved platform (darwin, win32)».

## Resultat (47 rammer)

| Flate | Steg | Utslag | Endrede piksler | Andel |
|---|---|---|---|---|
| workspace | quick-open | review-required (én varm rute 10,15: 6,3 %) | 2 009 av 814 000 | 0,247 % |
| side-chat | open | small-difference | 2 | 0,0002 % |
| øvrige 45 | | within-tolerance | 0 | 0 % |

Ingen geometriendringer.

- **workspace / quick-open** ([diff](visual-2026-12-12T13-10-23-846Z/diff/workspace-1-diff.png), [etter](visual-2026-12-12T13-10-23-846Z/frames/workspace-1-etter.png), [baseline](visual-2026-12-12T13-10-23-846Z/frames/workspace-1-baseline.png)): bare hvilken rad i hurtigåpneren som er markert. Nå er det «Interaction notes» (første rad); i baselinen var det «Website». Rammen x 337–959, y 175–520. **Ikke forventet ut fra PR-en.** #224 rører ikke hurtigåpneren (renderer-endringen er en sync-lytter i `index.js` og `sync-follow.js`). #232 gir nøyaktig samme utslag (2 009 px) med en helt annen endring. Det peker på at baselinerammen har en annen markering, trolig fra hover, og ikke på denne PR-en.
- **side-chat / open** ([diff](visual-2026-12-12T13-10-23-846Z/diff/side-chat-0-diff.png)): 2 piksler ved x 1050–1052, y 690–692. Kantutjevning; samme i #232.
- Synk inn i åpne notater (det PR-en endrer) vises ikke i fikstur-turen. Den er ikke synlig i disse 47 rammene, og bevises av `app/tests/sync-follow.test.mjs`, ikke her.

Alle 47 diff-bilder ligger i [diff/](visual-2026-12-12T13-10-23-846Z/diff/), med [comparison.json](visual-2026-12-12T13-10-23-846Z/comparison.json) og [manifest.json](visual-2026-12-12T13-10-23-846Z/manifest.json). `run-README.md` er komparatorens egen rapport; lenkene dens peker inn i repoets `docs/visual/runs/`.

## Godkjenning (ikke kjørt)

På Air, i en klon av `feat/sync-reaches-open-papers` på `6b501d2d` der `visual:capture` og `visual:compare` nettopp er kjørt (`docs/visual/pending.json` peker på kandidaten):

```sh
npm run visual:approve -- --reviewer "<navn>" --note "<hva som ble sett på, grenser, atferdstester>"
```

(det samme som `node scripts/visual.mjs approve --reviewer … --note …`). På denne verten skriver den `docs/visual/approved.darwin.json`. Klonen som ble brukt her er slettet, så kandidaten må fanges på nytt før godkjenning.
