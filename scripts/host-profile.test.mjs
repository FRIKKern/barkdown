import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const checker = fileURLToPath(new URL('../host-profile/check.mjs', import.meta.url));
const run = (...args) => spawnSync(process.execPath, [checker, ...args], { encoding: 'utf8', timeout: 5000 });

function fixture(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'barkdown-host-check-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, 'source root');
  mkdirSync(root);
  writeFileSync(path.join(root, 'host.js'), 'canvas.focusSelection();\n');
  const profile = { host: 'Fixture', root: 'source root', minContract: '1.2.3', fleet: false,
    sources: ['host.js'], uses: { canvas: { member: ['focusSelection'] } } };
  const surface = { build: 'fixture', contract: '1.2.3', declared: profile.uses,
    internal: { members: { canvas: [], editor: [] }, classes: [], attributes: [], events: [] } };
  const profilePath = path.join(dir, 'host profile.json');
  const surfacePath = path.join(dir, 'surface.json');
  const write = (host = profile, contract = surface) => {
    writeFileSync(profilePath, JSON.stringify(host));
    writeFileSync(surfacePath, JSON.stringify(contract));
  };
  write();
  return { dir, root, profile, surface, profilePath, surfacePath, write, check: () => run(profilePath, surfacePath) };
}

test('host-profile CLI rejects surplus arguments and unreadable JSON inputs with exit 2', t => {
  const f = fixture(t);
  assert.equal(f.check().status, 0);
  const extra = run(f.profilePath, f.surfacePath, 'unexpected');
  assert.equal(extra.status, 2, extra.stdout + extra.stderr);
  assert.match(extra.stderr, /usage:/);
  assert.equal(run(f.profilePath, path.join(f.dir, 'absent.json')).status, 2);
  writeFileSync(f.surfacePath, '{broken');
  const malformed = f.check();
  assert.equal(malformed.status, 2);
  assert.match(malformed.stderr, /cannot read .*surface\.json/);
});

test('host-profile CLI runs when its entry point is reached through a directory alias', t => {
  const f = fixture(t);
  const alias = path.join(f.dir, 'checker alias');
  symlinkSync(path.dirname(checker), alias, 'junction');
  const result = spawnSync(process.execPath, [path.join(alias, path.basename(checker))], { encoding: 'utf8', timeout: 5000 });
  assert.equal(result.status, 2, result.stdout + result.stderr);
  assert.match(result.stderr, /usage:/);
});

test('host-profile CLI reports malformed profile and surface records as validation failures', t => {
  const f = fixture(t);
  for (const [profile, surface, message] of [
    [null, f.surface, /profile must be an object/],
    [{ ...f.profile, sources: null }, f.surface, /profile sources/],
    [{ ...f.profile, uses: { canvas: { member: [null] } } }, f.surface, /profile uses/],
    [{ ...f.profile, internals: [null] }, f.surface, /profile internals/],
    [{ ...f.profile, minContract: '1..3' }, f.surface, /minContract .* is not major\.minor\.patch/],
    [f.profile, null, /surface must be an object/],
    [f.profile, { ...f.surface, declared: { canvas: null } }, /surface declared/],
    [f.profile, { ...f.surface, internal: { members: null } }, /surface internal/],
    [f.profile, { ...f.surface, contract: '1.x.3' }, /surface contract/],
  ]) {
    f.write(profile, surface);
    const result = f.check();
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stdout, message);
    assert.equal(result.stderr, '');
  }
});

test('host-profile source scanning refuses escapes and directory cycles and reports missing sources', t => {
  const f = fixture(t);
  const outside = path.join(f.dir, 'outside');
  mkdirSync(outside);
  writeFileSync(path.join(outside, 'host.js'), 'canvas.focusSelection();\n');
  symlinkSync(outside, path.join(f.root, 'alias'), 'junction');
  const cyclic = path.join(f.root, 'cyclic');
  mkdirSync(cyclic);
  symlinkSync(cyclic, path.join(cyclic, 'loop'), 'junction');
  for (const [sources, message] of [
    [['../outside/host.js'], /source escapes root/],
    [['alias/host.js'], /source escapes root/],
    [['cyclic'], /source directory cycle/],
    [['host.js/child.js'], /source.*host\.js\/child\.js/],
    [['missing.js'], /no such source: missing\.js/],
  ]) {
    f.write({ ...f.profile, sources });
    const result = f.check();
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stdout, message);
    assert.equal(result.stderr, '');
  }
  mkdirSync(path.join(f.root, 'nested'));
  writeFileSync(path.join(f.root, 'nested', 'host.js'), 'canvas.focusSelection();\n');
  symlinkSync(path.join(f.root, 'nested'), path.join(f.root, 'owned-alias'), 'junction');
  f.write({ ...f.profile, sources: ['owned-alias'] });
  assert.equal(f.check().status, 0);
});

test('host-profile dataset matching treats contract names as literal text', t => {
  const f = fixture(t);
  const declared = { canvas: { attribute: ['data-note.type'] } };
  f.write({ ...f.profile, uses: declared }, { ...f.surface, declared });
  writeFileSync(path.join(f.root, 'host.js'), 'canvas.dataset.noteXtype;\n');
  const result = f.check();
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /listed but no source uses it: canvas attribute data-note\.type/);
  writeFileSync(path.join(f.root, 'host.js'), 'canvas.getAttribute("data-note.type");\n');
  assert.equal(f.check().status, 0);
});

test('the Barkdown profile describes the checked-in editor usage', () => {
  const profile = fileURLToPath(new URL('../host-profile/barkdown.json', import.meta.url));
  const result = run(profile);
  assert.equal(result.status, 0, result.stdout + result.stderr);
});
