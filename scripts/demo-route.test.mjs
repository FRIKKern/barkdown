import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { demoDecision, isDemoEntry, isGitHubHosted } from '../app/tests/lib/demo-guard.mjs';
import { assertBrowserAllowed } from '../app/tests/lib/no-browser.mjs';

const mini = 'db98299b-fcf7-4b9c-919c-94c34c583881';
const parity = '/private/tmp/o2i7parity/barkdown/app/tests/editor-images.live.mjs';
const shots = 'app/tests/status-shots.mjs';
const url = new URL('../app/tests/lib/no-browser.mjs', import.meta.url).href;

function fixture(t, id) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'demo-route-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  fs.mkdirSync(path.join(home, '.t3/userdata'), { recursive: true });
  if (id !== undefined) fs.writeFileSync(path.join(home, '.t3/userdata/environment-id'), id);
  const lock = path.join(home, 'fleet-visual.lock');
  fs.mkdirSync(lock);
  return { home, lock, platform: 'darwin' };
}

// Pass the incident argv to the real startup guard, never to a live suite. Isolate
// both markers, the account and the lock so a developer's machine cannot affect CI.
const runnerOs = { darwin: 'macOS', linux: 'Linux', win32: 'Windows' }[process.platform];
const hosted = { GITHUB_ACTIONS: 'true', RUNNER_ENVIRONMENT: 'github-hosted', RUNNER_OS: runnerOs, GITHUB_RUN_ID: '42' };
function probe({ home, lock }, file, runner = hosted) {
  const code = `
    import fs from 'node:fs';
    import os from 'node:os';
    import path from 'node:path';
    import { syncBuiltinESMExports } from 'node:module';
    const home = ${JSON.stringify(home)};
    os.userInfo = () => ({ homedir: home });
    os.homedir = () => home;
    const exists = fs.existsSync, read = fs.readFileSync;
    fs.existsSync = path => path === '/Users/Shared/fleet/no-browser' ? false : exists(path);
    fs.readFileSync = (file, ...options) => read(file === path.join('/tmp/fleet-visual.lock', 'info')
      ? ${JSON.stringify(path.join(lock, 'info'))} : file, ...options);
    syncBuiltinESMExports();
    const guard = await import(${JSON.stringify(url)});
    guard.assertBrowserAllowed();
    console.log('allowed');
  `;
  return spawnSync(process.execPath, ['--input-type=module', '-e', code, file], {
    encoding: 'utf8', env: { ...process.env, ...runner },
  });
}

for (const [host, id] of [['Air', 'e38ca825-bbd8-425e-b189-c3fb0f3d0e69'], ['Studio', 'studio']]) {
  test(host + ' refuses node parity and Electron even with GITHUB_ACTIONS=true', t => {
    const config = fixture(t, id);
    const renamed = path.join(config.home, 'parity.mjs');
    fs.writeFileSync(renamed, 'await electron' + '.launch({});');
    for (const file of [parity, shots, 'other.live.mjs', renamed]) {
      const result = probe(config, file);
      assert.equal(result.status, 1, result.stderr);
      assert.match(result.stderr, /REFUSED: Mac mini only/);
      assert.equal(result.stdout.trim(), '');
    }
  });
}

test('hosted CI without a fleet identity runs live and visual tests through the browser markers', t => {
  const config = fixture(t);
  const desktop = path.join(config.home, 'run.mjs');
  fs.writeFileSync(desktop, 'await electron' + '.launch({});');
  for (const file of ['x.live.mjs', parity, desktop, 'app/tests/visual-capture.mjs']) {
    const result = probe(config, file);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), 'allowed');
  }
  const marker = path.join(config.home, '.config/fleet/no-browser');
  fs.mkdirSync(path.dirname(marker), { recursive: true });
  fs.writeFileSync(marker, '');
  const marked = probe(config, 'x.live.mjs');
  assert.equal(marked.status, 1);
  assert.match(marked.stderr, /FLEET_NO_BROWSER/);
  assert.equal(marked.stdout, '');
});

test('hosted status-shots and other capture scripts reach the ordinary marker check', t => {
  const config = fixture(t);
  const marker = path.join(config.home, '.config/fleet/no-browser');
  fs.mkdirSync(path.dirname(marker), { recursive: true });
  for (const file of [shots, 'scripts/site-capture.mjs']) {
    const result = probe(config, file);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), 'allowed');
    fs.writeFileSync(marker, '');
    const marked = probe(config, file);
    assert.equal(marked.status, 1, marked.stderr);
    assert.match(marked.stderr, /FLEET_NO_BROWSER/);
    assert.equal(marked.stdout, '');
    fs.unlinkSync(marker);
  }
});

test('a missing identity outside Actions still waits', t => {
  const config = fixture(t);
  assert.equal(probe(config, 'x.live.mjs', { GITHUB_ACTIONS: 'false' }).status, 75);
  assert.equal(probe(config, shots, { GITHUB_ACTIONS: 'false' }).status, 75);
  // GitHub's other signs do not help when the runner program did not start the job.
  assert.equal(probe(config, shots, { ...hosted, GITHUB_ACTIONS: 'false' }).status, 75);
});

test('our own Actions runner without a fleet identity refuses before any launch', t => {
  const config = fixture(t);
  for (const file of [shots, 'app/tests/status-shots-isolated.mjs', 'x.live.mjs']) {
    const result = probe(config, file, { ...hosted, RUNNER_ENVIRONMENT: 'self-hosted' });
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /REFUSED: Mac mini only/);
    assert.equal(result.stdout, '');
  }
});

test('only the exact signs of a GitHub-owned Mac open the marker route', t => {
  const config = fixture(t);
  const mac = { GITHUB_ACTIONS: 'true', RUNNER_ENVIRONMENT: 'github-hosted', RUNNER_OS: 'macOS', GITHUB_RUN_ID: '42' };
  const refuse = { status: 1, message: 'REFUSED: Mac mini only. Never Air or Studio.' };
  assert.deepEqual(demoDecision({ ...config, env: mac }), { status: 0, route: 'markers' });
  for (const value of [undefined, '', 'self-hosted', 'GitHub-hosted', 'github-hosted ', 'github-hosted,self-hosted', 'true', '1']) {
    const env = { ...mac, RUNNER_ENVIRONMENT: value };
    if (value === undefined) delete env.RUNNER_ENVIRONMENT;
    assert.deepEqual(demoDecision({ ...config, env }), refuse, String(value));
  }
  for (const [name, values] of Object.entries({ RUNNER_OS: [undefined, '', 'macos', 'Linux'], GITHUB_RUN_ID: [undefined, '', '0', 'abc'] })) {
    for (const value of values) {
      const env = { ...mac, [name]: value };
      if (value === undefined) delete env[name];
      assert.deepEqual(demoDecision({ ...config, env }), refuse, name + '=' + value);
    }
  }
  assert.equal(isGitHubHosted(mac, 'freebsd'), false);
});

test('Studio, Air and Mini refuse or wait even with every sign of a GitHub-owned Mac', t => {
  const env = { GITHUB_ACTIONS: 'true', RUNNER_ENVIRONMENT: 'github-hosted', RUNNER_OS: 'macOS', GITHUB_RUN_ID: '42' };
  for (const id of ['studio', 'e38ca825-bbd8-425e-b189-c3fb0f3d0e69']) assert.equal(demoDecision({ ...fixture(t, id), env }).status, 1, id);
  assert.equal(demoDecision({ ...fixture(t, mini), env, verify: () => ({ status: 75 }) }).status, 75);
  // An identity that is there but cannot be read is not an absent one.
  const unreadable = fixture(t);
  fs.mkdirSync(path.join(unreadable.home, '.t3/userdata/environment-id'));
  assert.equal(demoDecision({ ...unreadable, env }).status, 75);
});

test('Actions cannot turn a missing, busy or unverified Mini lock into marker-only access', t => {
  const config = fixture(t, mini);
  for (const info of [null, 'owner=other\npid=42\n', 'owner=desktop-demo\npid=42\n']) {
    if (info) fs.writeFileSync(path.join(config.lock, 'info'), info);
    for (const file of [parity, shots]) {
      const result = probe(config, file);
      // A Mini identity on a non-Mac is invalid. On macOS even a demo lock needs the verifier.
      assert.equal(result.status, process.platform === 'darwin' ? 75 : 1, result.stderr);
      assert.equal(result.stdout, '');
    }
  }
});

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
