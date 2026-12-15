# The Paper edit in the README

The scope ends at a draft for independent review, with a 45-minute planning budget. The starting point is `1a3657288`. The [closed custody record](C108-cycle.json) and its follow-ups stay separate. There is no runtime, dependency, migration estimate or acceptance change.

## What to review

The [illustration](../images/hero.svg) follows the [workspace layout](../DESIGN-DECISIONS.md) with Pages on the left, chat in the center and a Paper tab on the right. The [desktop recording](../visual/agent-notes/README.md#readme-demo) shows actual Paper with scripted responses. The app’s [provider choices](../../app/README.md#providers), its [release guide](../RELEASE.md) and the [roadmap](../ROADMAP.md) govern the claims. The illustration adds no agent integration. No desktop visual input changed.

## Second review

- The first review caught reversed panes at `9355d8413`. The generator and descriptions now follow the default split with 390 px for chat and 260 px for Q4 Launch Notes. BarkBot looks right while reading. The completed edit and Undo hold for 3.2 seconds.
- After regeneration, `node scripts/generate-hero.mjs --check`, all 13 `npm run check:readme` tests, the five repository scans and `npm run check:cycle` passed. The timeline keeps the summary text with its background throughout the 20.6–20.88 s reset.
- The Air proof again needed CommonJS `require` at launch. Both contact sheets and both 390 px stills show clear text, a 1 px light reply outline and white eye highlights. Each 830 px reduced-motion image held byte-for-byte for three seconds. No errors or external requests were reported.

## Initial Air checks

- Both locked installs, Electron, Chromium and `npm run doctor` passed with Node 22.23.5. The first launch inherited `ELECTRON_RUN_AS_NODE`. With it unset, a disposable profile opened a window, reported its local library ready and quit cleanly.
- `npm run check:readme` passed all 13 tests. Altering each of the three generated files in turn failed `--check` in a disposable copy. The CLI scan first interpreted three byte sequences in compressed fonts as commands. The unchanged fonts and license now live with the artwork. All five repository-wide scans passed.
- Air Chromium review covered both themes at 0.5, 4, 8.5, 13, 17.5 and 21 seconds, plus the entrances, edit, reply and reset between them. The first review caught escaped caret markup and a reply that blended into the light background. The final captures show readable text and separate bubbles. With reduced motion the result held byte-for-byte for three seconds at 830 px. The automatic file matched its fixed variants at 830 and 390 px. The proof harness needed CommonJS `require` supplied at launch. It reported no errors or external requests.
- The first `npm run verify` passed the repository checks with five Windows-only skips. The host-profile subprocess then exceeded its five-second test limit. The same checker took 8.78 seconds directly and passed. With the scans finished, the complete `npm run verify` rerun passed in 7 minutes with the original timeouts, including all six host-profile tests and all six concept suites. The existing macOS desktop evidence is current. The Windows gallery remains stale.

## Handoff

Keep [PR #277](https://github.com/FRIKKern/barkdown/pull/277) in draft for another review and CI. Air has 17 worktrees and 14 local branches including this temporary documentation lane. The remote has 161 heads. The repository owner should check tips, open PRs and local work before retiring lanes after review.
