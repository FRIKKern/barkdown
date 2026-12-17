import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { demoDecision, isDemoEntry } from '../app/tests/lib/demo-guard.mjs';
import { assertBrowserAllowed } from '../app/tests/lib/no-browser.mjs';

const mini = 'db98299b-fcf7-4b9c-919c-94c34c583881';
const parity = '/private/tmp/o2i7parity/barkdown/app/tests/editor-images.live.mjs';
const url = new URL('../app/tests/lib/no-browser.mjs', import.meta.url).href;

function fixture(t, id) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'demo-route-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  fs.mkdirSync(path.join(home, '.t3/userdata'), { recursive: true });
  fs.writeFileSync(path.join(home, '.t3/userdata/environment-id'), id);
  const lock = path.join(home, 'fleet-visual.lock');
  fs.mkdirSync(lock);
  return { home, lock, platform: 'darwin' };
}

for (const [host, id] of [['Air', 'e38ca825-bbd8-425e-b189-c3fb0f3d0e69'], ['Studio', 'studio']]) {
  test(host + ' refuses node parity before the live body and Electron even without markers', t => {
    const { home } = fixture(t, id);
    // Exercise the real module with the incident argv. Only the account lookup is a fixture.
    // No actual live suite or GUI library is imported, even if a guard regresses.
    const code = `
      import os from 'node:os';
      import { syncBuiltinESMExports } from 'node:module';
      os.userInfo = () => ({ homedir: ${JSON.stringify(home)} });
      syncBuiltinESMExports();
      const guard = await import(${JSON.stringify(url)});
      console.log('body');
      guard.assertBrowserAllowed([]);
      console.log('started');
    `;
    const renamed = path.join(home, 'parity.mjs');
    fs.writeFileSync(renamed, 'await electron' + '.launch({});');
    for (const file of [parity, 'other.live.mjs', renamed]) {
      const result = spawnSync(process.execPath, ['--input-type=module', '-e', code, file], { encoding: 'utf8' });
      assert.equal(result.status, 1, result.stderr);
      assert.match(result.stderr, /REFUSED: Mac mini only/);
      assert.equal(result.stdout.trim(), '');
    }
  });
}

test('only mac-mini with verified demo ancestry can run while ordinary browsers stay blocked', t => {
  const config = fixture(t, mini);
  const marker = path.join(config.home, 'no-browser');
  fs.writeFileSync(marker, '');
  fs.writeFileSync(path.join(config.lock, 'info'), 'owner=desktop-demo\npid=123\n');
  const verify = (file, args) => {
    assert.equal(file, path.join(config.home, 'fleet-ops/demo-route'));
    assert.deepEqual(args, ['--check']);
    return { status: 0 };
  };
  assert.deepEqual(demoDecision({ ...config, verify }), { status: 0, host: 'mac-mini' });
  assert.throws(() => assertBrowserAllowed(marker), { code: 'FLEET_NO_BROWSER' });
  assert.equal(fs.existsSync(marker), true);
});

test('busy, missing or unrelated Mini lock and locked or unavailable session wait without fallback', t => {
  const config = fixture(t, mini);
  const info = path.join(config.lock, 'info');
  for (const holder of [null, 'owner=other\npid=2\n', 'owner=desktop-demo\npid=123\n']) {
    if (holder) fs.writeFileSync(info, holder);
    for (const status of [75, null, 1]) {
      const result = demoDecision({ ...config, verify: () => ({ status }) });
      assert.equal(result.status, 75);
      assert.match(result.message, /WAIT: Mac mini only/);
      assert.equal(result.host, undefined);
    }
    if (holder) assert.equal(fs.readFileSync(info, 'utf8'), holder);
  }
});

test('live and direct capture entry points guard startup, ordinary site smoke keeps its browser route', () => {
  assert.ok(isDemoEntry(parity));
  assert.equal(isDemoEntry('/scripts/site-smoke.mjs'), false);
  const source = file => fs.readFileSync(new URL('../' + file, import.meta.url), 'utf8');
  for (const file of ['scripts/site-social', 'scripts/site-capture', 'scripts/app-icon',
    'app/tests/ui-shot', 'app/tests/paper-shot', 'app/tests/status-shots', 'app/tests/status-shots-isolated',
    'app/tests/visual-capture', 'app/tests/editor-images.live']) {
    assert.ok(isDemoEntry('/' + file + '.mjs'), file);
    if (!/status-shots|visual-capture/.test(file)) {
      assert.match(source(file + '.mjs'), /^import '[^']*lib\/demo-entry\.mjs';/, file);
    }
  }
  assert.match(source('app/tests/lib/playwright.mjs'), /if \(LAUNCHES\.test\(method\)\) assertBrowserAllowed\(\)/);
});
