// Owner rule 2026-12-11: on a machine marked with ~/.config/fleet/no-browser (the owner's Studio) no browser,
// Electron window, screenshot or Playwright run starts. tests/lib/no-browser.mjs holds the check; the Playwright
// helper (tests/lib/playwright.mjs), which every script must load (tests/capture-hook.test.mjs), asks it before each
// launch. These rows use a marker of their own, through a temp home, and start no browser: the executable is a
// stand-in that only leaves a stamp, or a path that does not exist.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { NO_BROWSER_MARKER, NO_BROWSER_MESSAGE, assertBrowserAllowed } from './lib/no-browser.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const helperUrl = pathToFileURL(path.join(here, 'lib/playwright.mjs')).href;
const fixtureUrl = pathToFileURL(path.join(here, 'lib/fixture-folder.mjs')).href;
const scratch = () => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'no-browser-test-')));

test('the marker is ~/.config/fleet/no-browser, and the message names the Mac mini and mac-run.sh', () => {
  assert.equal(NO_BROWSER_MARKER, path.join(os.homedir(), '.config', 'fleet', 'no-browser'));
  assert.match(NO_BROWSER_MESSAGE, /^Nettleseren startes ikke her: /);
  assert.match(NO_BROWSER_MESSAGE, /zsh ~\/rex-tailscale-setup\/scripts\/mac-run\.sh mac-mini '<kommando>'/);
});

test('with the marker the check refuses with FLEET_NO_BROWSER; without it the check returns', () => {
  const dir = scratch();
  try {
    const marker = path.join(dir, 'no-browser');
    assert.equal(assertBrowserAllowed(marker), undefined, 'no marker: nothing to refuse');
    fs.writeFileSync(marker, '');
    assert.throws(() => assertBrowserAllowed(marker), { code: 'FLEET_NO_BROWSER', message: NO_BROWSER_MESSAGE });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// Runs Chromium's and Electron's launch through the helper in a child whose home is `home`, with `exe` as the
// executable. Returns each launch's outcome: the error code and message, or 'launched'.
function launchIn(home, exe) {
  const script = `
    const { chromium, _electron } = await import(${JSON.stringify(helperUrl)});
    const { fixtureFolder } = await import(${JSON.stringify(fixtureUrl)});
    const out = {};
    // Playwright can report a launch that failed to spawn (Windows) as an uncaught error as well: it counts as the
    // outcome of the launch under way, and the child still prints what it found.
    let current;
    const record = error => { if (current && !out[current]) out[current] = { code: error?.code ?? null, message: String(error?.message ?? error) }; };
    process.on('uncaughtException', record);
    process.on('unhandledRejection', record);
    process.on('exit', () => console.log(JSON.stringify(out)));
    const tries = {
      chromium: () => chromium.launch({ executablePath: ${JSON.stringify(exe)}, timeout: 10000 }),
      electron: () => _electron.launch({ executablePath: ${JSON.stringify(exe)}, args: ['--user-data=' + fixtureFolder('bd-no-browser-')], timeout: 10000 }),
    };
    for (const [name, launch] of Object.entries(tries)) {
      current = name;
      try { const app = await launch(); await app.close(); out[name] = 'launched'; }
      catch (error) { record(error); }
      await new Promise(resolve => setTimeout(resolve, 200));
    }
    current = undefined;`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', timeout: 60000, env: { ...process.env, HOME: home, USERPROFILE: home } });
  assert.ok(r.stdout.trim(), r.stderr);
  return JSON.parse(r.stdout.trim().split('\n').at(-1));
}

test('on a marked machine the helper refuses every launch before anything starts', () => {
  const home = scratch();
  try {
    fs.mkdirSync(path.join(home, '.config', 'fleet'), { recursive: true });
    fs.writeFileSync(path.join(home, '.config', 'fleet', 'no-browser'), '');
    // A stand-in executable that leaves a stamp when anything runs it; on Windows a path that does not exist.
    const stamp = path.join(home, 'started');
    let exe = path.join(home, 'no-such-browser.exe');
    if (process.platform !== 'win32') {
      exe = path.join(home, 'stand-in');
      fs.writeFileSync(exe, `#!/bin/sh\necho started > ${JSON.stringify(stamp)}\n`, { mode: 0o755 });
    }
    const out = launchIn(home, exe);
    for (const name of ['chromium', 'electron']) {
      assert.equal(out[name].code, 'FLEET_NO_BROWSER', `${name}: ${JSON.stringify(out[name])}`);
      assert.ok(out[name].message.includes(NO_BROWSER_MESSAGE), `${name} names the Mac mini: ${out[name].message}`);
      assert.match(out[name].message, /mac-run\.sh/);
    }
    assert.equal(fs.existsSync(stamp), false, 'nothing was started');
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('without the marker the helper lets the launch through to Playwright, as before', () => {
  const home = scratch();
  try {
    // A path that does not exist: Playwright itself refuses it, so no browser starts, but the guard let it pass.
    const out = launchIn(home, path.join(home, 'no-such-browser'));
    for (const name of ['chromium', 'electron']) {
      assert.notEqual(out[name], 'launched', name);
      assert.notEqual(out[name].code, 'FLEET_NO_BROWSER', `${name}: ${out[name].message}`);
      assert.ok(!out[name].message.includes('Nettleseren'), `${name}: ${out[name].message}`);
    }
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});
