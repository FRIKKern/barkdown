// Owner rule 2026-12-11: no browser, screenshot, Playwright, simulator or window tests on a machine
// marked no-browser (Studio and Mini). Enforced here instead of a line in every brief. The machine-wide
// marker comes first so CI runners that set their own HOME are covered too.
import { isDemoEntry, requireDemo } from './demo-guard.mjs';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const NO_BROWSER_MARKERS = Object.freeze([
  '/Users/Shared/fleet/no-browser',
  join(homedir(), '.config', 'fleet', 'no-browser'),
]);
export const NO_BROWSER_MARKER = NO_BROWSER_MARKERS[1];

export function noBrowserMessage(marker) {
  return (
    `Nettleseren startes ikke her: maskinen er merket med ${marker} (eierens arbeidsmaskin). ` +
    'Vanlige nettlesertester er forbudt på Studio og Mac mini. ' +
    'Barkdown- og skjermdemoer krever demo-route kun på Mac mini under /tmp/fleet-visual.lock. Vent ved opptatt Mini. Ingen reservevert.'
  );
}
export const NO_BROWSER_MESSAGE = noBrowserMessage('~/.config/fleet/no-browser');

// The shared client imports this module before starting anything and calls the
// guard again for each launch. An ordinary browser never inherits demo permission.
const demo = isDemoEntry();
if (demo) assertBrowserAllowed();

// markerPath: one path or a list; tests pass a temp path. Default: both markers, machine-wide first.
export function assertBrowserAllowed(markerPath = NO_BROWSER_MARKERS) {
  if (demo && requireDemo()) return;  // only verified Mini descendants skip the markers
  const markers = Array.isArray(markerPath) ? markerPath : [markerPath];
  const hit = markers.find((m) => existsSync(m));
  if (hit) {
    const err = new Error(noBrowserMessage(hit === NO_BROWSER_MARKER ? '~/.config/fleet/no-browser' : hit));
    err.code = 'FLEET_NO_BROWSER';
    err.marker = hit;
    throw err;
  }
}
