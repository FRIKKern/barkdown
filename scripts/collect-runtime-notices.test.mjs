import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { collectRuntimeNotices } from './collect-runtime-notices.mjs';

function fixture(t) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'barkdown-runtime-notices-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const runtime = path.join(root, 'runtime'), checkout = path.join(root, 'checkout'), output = path.join(root, 'notices');
  const stamp = { upstream: 'a'.repeat(40), platform: 'darwin', arch: 'arm64' };
  const writeStamp = extra => fs.writeFileSync(path.join(runtime, 'barkdown-release.json'), JSON.stringify({ ...stamp, ...extra }));
  const dep = path.join(checkout, 'api/deps/example');
  fs.mkdirSync(path.join(runtime, 'lib/example-1.2.3-beta.1'), { recursive: true });
  fs.mkdirSync(path.join(dep, 'COPYING-examples'), { recursive: true });
  fs.mkdirSync(output);
  writeStamp();
  fs.writeFileSync(path.join(runtime, 'lib/spurious-1.0'), 'file, not an application directory');
  fs.writeFileSync(path.join(dep, 'hex_metadata.config'), '{<<"licenses">>,[<<"MIT">>]}.\n');
  const original = Buffer.from('Example licence\r\nOriginal bytes\r\n');
  fs.writeFileSync(path.join(dep, 'LICENSE'), original);
  fs.writeFileSync(path.join(output, 'NOTICES.md'), 'previous notices');
  return { root, runtime, checkout, output, original, writeStamp };
}

test('collection preserves licence bytes and includes prerelease directories only', t => {
  const { runtime, checkout, output, original } = fixture(t);
  assert.deepEqual(collectRuntimeNotices(runtime, checkout, output), { components: 1, missing: 0 });
  assert.deepEqual(fs.readFileSync(path.join(output, 'licenses/example.txt')), original);
  assert.match(fs.readFileSync(path.join(output, 'NOTICES.md'), 'utf8'), /\| example \| 1\.2\.3-beta\.1 \| MIT \|/);
});

test('late collection or publication failures retain the previous notice set', t => {
  const { root, runtime, checkout, output } = fixture(t);
  const saved = path.join(output, 'NOTICES.md');
  const duplicate = path.join(runtime, 'lib/example-1.3.0');
  fs.mkdirSync(duplicate);
  assert.throws(() => collectRuntimeNotices(runtime, checkout, output), /Duplicate carried application/);
  assert.equal(fs.readFileSync(saved, 'utf8'), 'previous notices');
  fs.rmdirSync(duplicate);

  const rename = fs.renameSync;
  const mock = t.mock.method(fs, 'renameSync', (from, to) => {
    if (path.basename(from) === 'next' && to === output) throw Error('fixture publication failure');
    return rename(from, to);
  });
  assert.throws(() => collectRuntimeNotices(runtime, checkout, output), /fixture publication failure/);
  assert.equal(fs.readFileSync(saved, 'utf8'), 'previous notices');
  assert.ok(fs.readdirSync(root).every(name => !name.startsWith('.runtime-notices-')));
  mock.mock.restore();
  assert.equal(collectRuntimeNotices(runtime, checkout, output).components, 1);
});

test('a failed PostgreSQL download cleans staging and keeps earlier output', { skip: process.platform === 'win32' }, t => {
  const { root, runtime, checkout, output, writeStamp } = fixture(t);
  const bin = path.join(root, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'curl'), '#!/bin/sh\nprintf partial > "$5"\nexit 17\n', { mode: 0o700 });
  const oldPath = process.env.PATH;
  process.env.PATH = bin;
  t.after(() => { process.env.PATH = oldPath; });
  writeStamp({ postgres: { postgres: '15.4', sourceSha256: 'f'.repeat(64), openssl: '3.4.5' } });
  assert.throws(() => collectRuntimeNotices(runtime, checkout, output), error => error.status === 17);
  assert.equal(fs.readFileSync(path.join(output, 'NOTICES.md'), 'utf8'), 'previous notices');
  assert.ok(fs.readdirSync(root).every(name => !name.startsWith('.runtime-notices-')));
  assert.equal(fs.existsSync(path.join(runtime, 'postgres/COPYRIGHT')), false);
});
