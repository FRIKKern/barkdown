import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { fixtureFolder } from './lib/fixture-folder.mjs';
import { refuseSetupPrompts, signedInBoot, NO_CREDENTIALS } from './signed-in-capture.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const page = (...texts) => ({ evaluate: async () => texts });

test('a page that says the app is not set up is refused; a set-up one passes', async () => {
  for (const text of ['No assistant is set up yet. Barkdown works with Claude Code, Codex or a Claude API key. Set up an assistant',
    'Set up an assistant', 'Claude Code · not signed in', 'Codex · not signed in', 'Not signed in']) {
    await assert.rejects(refuseSetupPrompts(page('Barkdown', `before\n${text}\nafter`)), /Refusing to capture: the page says "/, text);
  }
  await refuseSetupPrompts(page('Barkdown', 'Claude Code model · High', 'No approvals', 'Signed in', 'This sample transcript describes the note.'));
});

test('the refused words are the ones the app writes', () => {
  const read = file => fs.readFileSync(path.join(here, '../renderer/src', file), 'utf8');
  assert.match(read('index.js'), /No assistant is set up yet\./);
  assert.match(read('index.js'), /label: 'Set up an assistant'/);
  assert.match(read('composer.js'), / · not signed in`/);
});

test('the start file runs the real sign-in service: Claude Code answers signed in, Codex signed out, a login is refused', () => {
  const dir = fixtureFolder('signed-in-capture-');
  try {
    const appDir = path.join(dir, 'app'), put = (file, text) => { fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true }); fs.writeFileSync(path.join(dir, file), text); };
    put('node_modules/electron/index.js', "const calls = {}; exports.app = new Proxy({}, { get: (_, name) => name === 'calls' ? calls : value => { calls[name] = value; } });");
    put('app/package.json', '{"name":"barkdown-desktop","version":"1.2.3"}');
    put('app/main/provider-login.js', `module.exports = require(${JSON.stringify(path.join(here, '../main/provider-login.js'))});`);
    put('app/main/main.js', `(async () => {
      const service = require('./provider-login').createProviderLogin({ storeDir: ${JSON.stringify(dir)} });
      const claude = (await service.check('claude')).state, codex = (await service.check('codex')).state;
      await service.start('claude', 'login');
      while (service.hasSessions()) await new Promise(resolve => setTimeout(resolve, 5));
      console.log(JSON.stringify({ claude, codex, login: service.status('claude').state, calls: require('electron').app.calls }));
    })();`);
    const run = spawnSync(process.execPath, [signedInBoot(dir, appDir)], { encoding: 'utf8', timeout: 30000, env: { ...process.env, ...NO_CREDENTIALS } });
    assert.equal(run.status, 0, run.stderr);
    assert.deepEqual(JSON.parse(run.stdout), { claude: 'signed-in', codex: 'signed-out', login: 'failed', calls: { setAppPath: appDir, setName: 'barkdown-desktop', setVersion: '1.2.3' } });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// A picture that already shows the box must not pass because the box came up between the look and the picture,
// so both places that take one look before and after it.
test('every status picture is checked before and after it is taken', () => {
  const lines = fs.readFileSync(path.join(here, 'status-shots.mjs'), 'utf8').split(/\r?\n/).filter(line => line.includes('page.screenshot('));
  assert.equal(lines.length, 2);
  for (const line of lines) assert.match(line, /await refuseSetupPrompts\(page\);.*page\.screenshot\(.*await refuseSetupPrompts\(page\);/);
});
