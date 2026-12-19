import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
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

// One runtime gives one NOTICES.md, whatever language the machine is set to. A Czech host sorts "ch" after "h", so an
// order taken from the host's language lists chacha20 after hpax there and before it elsewhere, and regenerating the
// committed notices on such a machine reorders every row without any component changing.
test('notice rows keep one order whatever language the host is set to', t => {
  const { root, runtime, checkout } = fixture(t);
  fs.rmSync(path.join(runtime, 'lib/example-1.2.3-beta.1'), { recursive: true });
  for (const [name, version] of [['hpax', '1.0.3'], ['chacha20', '1.0.4']]) {
    fs.mkdirSync(path.join(runtime, 'lib', `${name}-${version}`));
    const dep = path.join(checkout, 'api/deps', name);
    fs.mkdirSync(dep, { recursive: true });
    fs.writeFileSync(path.join(dep, 'hex_metadata.config'), '{<<"licenses">>,[<<"Apache-2.0">>]}.\n');
    fs.writeFileSync(path.join(dep, 'LICENSE'), name + ' licence\n');
  }
  const rowsOf = output => fs.readFileSync(path.join(output, 'NOTICES.md'), 'utf8').split('\n')
    .filter(line => /^\| [a-z]/.test(line)).map(line => line.split(' | ')[0].slice(2));
  const rowsIn = locale => {
    const output = path.join(root, 'notices-' + locale);
    const reply = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e',
      `import { collectRuntimeNotices } from ${JSON.stringify(new URL('./collect-runtime-notices.mjs', import.meta.url).href)};
       collectRuntimeNotices(${JSON.stringify(runtime)}, ${JSON.stringify(checkout)}, ${JSON.stringify(output)});
       console.log(JSON.stringify({ locale: Intl.Collator().resolvedOptions().locale }));`],
      { encoding: 'utf8', env: { ...process.env, LC_ALL: locale, LC_COLLATE: locale, LANG: locale } }));
    return { locale: reply.locale, rows: rowsOf(output) };
  };
  const order = ['chacha20', 'hpax'];
  collectRuntimeNotices(runtime, checkout, path.join(root, 'notices'));
  assert.deepEqual(rowsOf(path.join(root, 'notices')), order);
  const czech = rowsIn('cs_CZ.UTF-8');
  // Windows takes its language from the system, not the environment; there the host's own run above is the check.
  if (czech.locale.startsWith('cs')) {
    assert.deepEqual(czech.rows, order, 'a Czech-language host lists the same components in the same order');
    assert.deepEqual(czech.rows, rowsIn('en_US.UTF-8').rows);
  }
});

// A package that ships no licence text of its own gets the standard text of its declared licence, copied from another
// package in the same deps folder. Which one must not depend on the order the disk lists the folder in (APFS and ext4
// list by hash, not name), or the same checkout writes a different licenses/standard/MIT.txt on another machine.
test('the standard licence text comes from the same package whatever order the disk lists deps in', t => {
  const { root, runtime, checkout } = fixture(t);
  fs.rmSync(path.join(runtime, 'lib/example-1.2.3-beta.1'), { recursive: true });
  const deps = path.join(checkout, 'api/deps');
  fs.rmSync(path.join(deps, 'example'), { recursive: true });
  const texts = { alpha: 'The MIT License (MIT)\n\nCopyright (c) Alpha\n\nPermission is hereby granted, alpha wording.\n',
    beta: 'MIT License\n\nCopyright (c) Beta\n\nPermission is hereby granted, beta wording.\n' };
  for (const [name, text] of Object.entries(texts)) {
    fs.mkdirSync(path.join(deps, name), { recursive: true });
    fs.writeFileSync(path.join(deps, name, 'LICENSE'), text);
  }
  fs.mkdirSync(path.join(runtime, 'lib/gamma-1.0.0'));
  fs.mkdirSync(path.join(deps, 'gamma'));
  fs.writeFileSync(path.join(deps, 'gamma', 'hex_metadata.config'), '{<<"licenses">>,[<<"MIT">>]}.\n');
  const standardWith = (output, reorder) => {
    const readdir = fs.readdirSync;
    const mock = t.mock.method(fs, 'readdirSync', (dir, options) => {
      const entries = readdir(dir, options);
      return dir === deps && options === undefined ? reorder(entries) : entries;
    });
    try { collectRuntimeNotices(runtime, checkout, path.join(root, output)); }
    finally { mock.mock.restore(); }
    return fs.readFileSync(path.join(root, output, 'licenses/standard/MIT.txt'), 'utf8');
  };
  const listed = standardWith('notices-listed', entries => entries);
  const reversed = standardWith('notices-reversed', entries => entries.reverse());
  assert.equal(reversed, listed, 'one deps folder gives one standard MIT text');
  assert.equal(listed, texts.alpha.replace('Copyright (c) Alpha', 'Copyright (c) the package authors'));
});
