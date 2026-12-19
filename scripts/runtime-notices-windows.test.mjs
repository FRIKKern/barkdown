import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { auditWindowsNotices } from './audit-runtime-notices-windows.mjs';
import { parseDependents, peArchitecture, classifyImports, auditWindowsImports } from './audit-windows-imports.mjs';

// macOS commonly aliases /var to /private/var. Use the real temp parent so the
// deliberate junction refusal tests the fixture link, not the host's temp spelling.
const fixture = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'barkdown-notices-Chø-'));
const runtime = path.join(fixture, 'runtime'), checkout = path.join(fixture, 'checkout'), provenance = path.join(fixture, 'texts');
const write = (p, bytes) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, bytes); };
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
write(path.join(checkout, 'api/mix.lock'), 'fixture lock\n');
write(path.join(checkout, 'LICENSE'), 'Original upstream copyright\r\nLicense fixture\r\n');
write(path.join(checkout, 'api/deps/example/hex_metadata.config'), '{<<"name">>,<<"example">>}.\n{<<"version">>,<<"1.0.0">>}.\n{<<"GitHub">>,<<"https://github.com/fixture/example">>}.\n');
execFileSync('git', ['init'], { cwd: checkout, stdio: 'ignore' });
execFileSync('git', ['add', '.'], { cwd: checkout, stdio: 'ignore' });
execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-m', 'fixture'], { cwd: checkout, stdio: 'ignore' });
const upstream = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: checkout, encoding: 'utf8' }).trim();
const release = { platform: 'win32', arch: 'x64', upstream, mixLockSha256: sha(fs.readFileSync(path.join(checkout, 'api/mix.lock'))), postgres: { licenses: ['license.txt'], sourceUrl: 'https://example.invalid/pinned.zip', sourceSha256: 'f'.repeat(64) } };
write(path.join(runtime, 'barkdown-release.json'), JSON.stringify(release));
write(path.join(runtime, 'lib/example-1.0.0/ebin/example.beam'), 'fixture beam');
write(path.join(runtime, 'lib/barkpark-0.1.0/ebin/barkpark.beam'), 'fixture private beam');
write(path.join(runtime, 'postgres/license.txt'), 'Original vendor copyright\r\nTerms\r\n');
write(path.join(runtime, 'postgres/bin/postgres.exe'), Buffer.from([0, 1, 2, 3]));
const original = Buffer.from('Original package authors\r\nUnchanged license declaration\r\n');
write(path.join(provenance, 'example-README.md'), original);
const source = { name: 'example', version: '1.0.0', repo: 'fixture/example', commit: 'a'.repeat(40), tag: 'v1.0.0', files: [{ path: 'example-README.md', sha256: sha(original), bytes: original.length, url: 'https://raw.githubusercontent.com/fixture/example/' + 'a'.repeat(40) + '/README.md' }] };
const saveSource = row => write(path.join(provenance, 'result.json'), JSON.stringify({ results: [row] }));
saveSource(source);
const options = output => ({ runtime, checkout, provenance, output: path.join(fixture, output) });
if (process.platform === 'win32') {
  // Windows casing must not permit a notice audit to write into its own payload.
  const nested = path.join(runtime.toUpperCase(), 'case-notice-output');
  assert.throws(() => auditWindowsNotices({ ...options('case-notice'), output: nested }), /Output overlaps/);
  assert.equal(fs.existsSync(path.join(runtime, 'case-notice-output')), false);
}
const streamSource = { ...source, files: [{ ...source.files[0], path: 'example-README.md:extra' }] };
write(path.join(provenance, 'example-README.md:extra'), original);
saveSource(streamSource);
assert.throws(() => auditWindowsNotices(options('notice-stream')), /Unsafe relative input/);
assert.equal(fs.existsSync(options('notice-stream').output), false);
saveSource(source);
for (const unsafe of ['NUL.txt', 'example-README.md.', 'example-README.md ']) {
  saveSource({ ...source, files: [{ ...source.files[0], path: unsafe }] });
  assert.throws(() => auditWindowsNotices(options('notice-alias-' + unsafe.length)), /Unsafe relative input/);
}
// Windows also opens a device for a reserved name with spaces before an extension.
for (const [i, unsafe] of ['NUL .txt', 'com1  .txt', 'LPT³ .md', 'nested/aux .txt'].entries()) {
  saveSource({ ...source, files: [{ ...source.files[0], path: unsafe }] });
  assert.throws(() => auditWindowsNotices(options('notice-device-space-' + i)), /Unsafe relative input/, unsafe);
  assert.equal(fs.existsSync(options('notice-device-space-' + i).output), false, unsafe);
}
saveSource(source);
const report = auditWindowsNotices(options('audit'));
assert.equal(report.distributionReady, false);
assert.equal(report.status, 'incomplete-preparation');
assert.equal(report.native.length, 1);
assert.equal(report.applications.length, 2);
assert.ok(report.gaps.some(g => g.component === 'native/static code'));
assert.deepEqual(fs.readFileSync(path.join(fixture, 'audit/licenses/retained/example-README.md')), original);
assert.deepEqual(fs.readFileSync(path.join(provenance, 'example-README.md')), original);
assert.throws(() => auditWindowsNotices(options('audit')), /already exists/);
assert.equal(JSON.parse(fs.readFileSync(path.join(fixture, 'audit/audit.json'), 'utf8')).distributionReady, false);
saveSource({ ...source, tag: 'main' });
assert.throws(() => auditWindowsNotices(options('branch')), /exact version tag/);
assert.equal(fs.existsSync(path.join(fixture, 'branch')), false);
saveSource({ ...source, files: [{ ...source.files[0], url: 'https://raw.githubusercontent.com/fixture/example/main/README.md' }] });
assert.throws(() => auditWindowsNotices(options('mutable')), /immutable commit/);
saveSource(source);
write(path.join(provenance, 'example-README.md'), 'changed text');
assert.throws(() => auditWindowsNotices(options('tampered')), /Changed retained/);
write(path.join(provenance, 'example-README.md'), original);
saveSource({ ...source, files: [{ ...source.files[0], path: '../outside.txt' }] });
assert.throws(() => auditWindowsNotices(options('escape')), /Unsafe relative/);
saveSource({ ...source, repo: 'other/example', files: [{ ...source.files[0], url: 'https://raw.githubusercontent.com/other/example/' + source.commit + '/README.md' }] });
assert.throws(() => auditWindowsNotices(options('wrong-repo')), /package repository/);
saveSource(source);
write(path.join(runtime, 'barkdown-release.json'), JSON.stringify({ ...release, mixLockSha256: 'b'.repeat(64) }));
assert.throws(() => auditWindowsNotices(options('wrong-lock')), /Lock does not match/);
write(path.join(runtime, 'barkdown-release.json'), JSON.stringify(release));
fs.symlinkSync(runtime, path.join(fixture, 'linked-runtime'), process.platform === 'win32' ? 'junction' : 'dir');
assert.throws(() => auditWindowsNotices({ ...options('linked'), runtime: path.join(fixture, 'linked-runtime') }), /Linked input/);
saveSource({ ...source, files: [] });
const missing = auditWindowsNotices(options('missing'));
assert.equal(missing.distributionReady, false);
assert.ok(missing.gaps.some(g => g.component === 'example'));
console.log('Windows notice preparation: exact tags/commits, original bytes, missing provenance, lock/repository/tamper/escape/link refusals and existing output preservation passed.');

// The previous DLL-only regex dropped real postgres.exe, WINSPOOL.DRV and
// bthprops.cpl imports. Preserve both loader stages, including non-DLL names.
const dump = `Dump of file fixture.exe

File Type: EXECUTABLE IMAGE

  Image has the following dependencies:

    postgres.exe
    VCRUNTIME140.dll

  Image has the following delay load dependencies:

    WINSPOOL.DRV
    bthprops.cpl
    VCRUNTIME140.dll

  Summary

        1000 .data
`;
assert.deepEqual(parseDependents(dump.replaceAll('\n', '\r\n')), {
  direct: ['VCRUNTIME140.dll', 'postgres.exe'], delayed: ['VCRUNTIME140.dll', 'WINSPOOL.DRV', 'bthprops.cpl']
});
assert.throws(() => parseDependents('unknown tool output'), /Unrecognized/);
assert.throws(() => parseDependents(dump.replace('  Summary', '  Incomplete')), /incomplete/);
assert.throws(() => parseDependents(dump.replace('postgres.exe', '../postgres.exe')), /Unrecognized import/);
assert.throws(() => parseDependents(dump.replace('    postgres.exe', 'unexpected import format')), /Unrecognized import/);
assert.throws(() => parseDependents(dump.replace('  Image has the following dependencies:', '  Unknown dependency heading:')), /Unrecognized dependency heading/);
assert.deepEqual(parseDependents('File Type: DLL\n\n  Summary\n'), { direct: [], delayed: [] });
const image = Buffer.alloc(512);
image.write('MZ'); image.writeUInt32LE(64, 0x3c); image.writeUInt32LE(0x4550, 64); image.writeUInt16LE(0x8664, 68);
image.writeUInt16LE(1, 70); image.writeUInt16LE(240, 84); image.writeUInt16LE(0x20b, 88);
assert.equal(peArchitecture(image), 'x64');
image.writeUInt16LE(0xaa64, 68); assert.equal(peArchitecture(image), 'arm64');
image.writeUInt16LE(0x14c, 68); image.writeUInt16LE(0x10b, 88); assert.equal(peArchitecture(image), 'x86');
image.writeUInt16LE(0xffff, 68); assert.throws(() => peArchitecture(image), /Unsupported PE machine/);
image.writeUInt32LE(500, 0x3c); assert.throws(() => peArchitecture(image), /Invalid PE header/);
assert.throws(() => peArchitecture(Buffer.from('MZ')), /complete DOS header/);
const incomplete = Buffer.alloc(128);
incomplete.write('MZ'); incomplete.writeUInt32LE(64, 0x3c); incomplete.writeUInt32LE(0x4550, 64); incomplete.writeUInt16LE(0x8664, 68);
assert.throws(() => peArchitecture(incomplete), /Incomplete PE image headers/);
image.writeUInt32LE(64, 0x3c); image.writeUInt16LE(0x14c, 68); image.writeUInt32LE(400, 344); image.writeUInt32LE(400, 348);
assert.throws(() => peArchitecture(image), /Truncated PE section/);
const classified = classifyImports([
  { path: 'runtime/lib/probe.dll', arch: 'x64', sha256: 'a'.repeat(64), imports: { direct: ['POSTGRES.EXE', 'VCRUNTIME140.dll', 'KERNEL32.dll', 'api-ms-win-crt-heap-l1-1-0.dll'], delayed: ['ucrtbased.dll', 'MSVCRTD.dll', 'winpty.dll'] } },
  { path: 'runtime/bin/postgres.exe', arch: 'x64', sha256: 'b'.repeat(64), imports: { direct: [], delayed: [] } },
  { path: 'other-arch/winpty.dll', arch: 'arm64', sha256: 'c'.repeat(64), imports: { direct: [], delayed: [] } }
]);
const dependency = name => classified.find(row => row.name === name);
assert.equal(dependency('postgres.exe').category, 'packaged-candidate');
assert.equal(dependency('postgres.exe').lackingSameArchitectureCandidate.length, 0);
assert.equal(dependency('winpty.dll').lackingSameArchitectureCandidate.length, 1);
assert.equal(dependency('vcruntime140.dll').category, 'visual-c-runtime');
assert.equal(dependency('ucrtbased.dll').category, 'forbidden-debug-crt');
assert.equal(dependency('msvcrtd.dll').category, 'forbidden-debug-crt');
// The debug STL satellites and the debug app (UWP) CRT put the d after the version, before a suffix
// (microsoft/STL stl/CMakeLists.txt: msvcp140${D_SUFFIX}_atomic_wait${VCLIBS_SUFFIX}); their release twins stay ordinary.
{
  const debug = ['msvcp140d_atomic_wait.dll', 'MSVCP140D_CODECVT_IDS.dll', 'msvcp140d_app.dll', 'vcruntime140d_app.dll', 'vcruntime140_1d_app.dll', 'msvcp140d_atomic_wait_app.dll', 'concrt140d_app.dll'];
  const release = ['msvcp140_atomic_wait.dll', 'msvcp140_codecvt_ids.dll', 'msvcp140_app.dll', 'vcruntime140_1_app.dll'];
  const rows = classifyImports([{ path: 'runtime/bin/probe.exe', arch: 'x64', sha256: 'd'.repeat(64), imports: { direct: [...debug, ...release], delayed: [] } }]);
  const category = name => rows.find(row => row.name === name.toLowerCase()).category;
  for (const name of debug) assert.equal(category(name), 'forbidden-debug-crt', name);
  for (const name of release) assert.equal(category(name), 'visual-c-runtime', name);
}
assert.equal(dependency('kernel32.dll').category, 'external-unclassified');
assert.equal(dependency('api-ms-win-crt-heap-l1-1-0.dll').category, 'windows-api-set');
assert.equal(dependency('winpty.dll').importers[0].kind, 'delayed');
assert.throws(() => auditWindowsImports({ bundle: runtime, dumpbin: 'missing-tool', output: options('audit').output }), /Output already exists/);
assert.throws(() => auditWindowsImports({ bundle: path.join(fixture, 'linked-runtime'), dumpbin: 'missing-tool', output: path.join(fixture, 'pe-link-refusal') }), /Linked audit input/);
assert.equal(fs.existsSync(path.join(fixture, 'pe-link-refusal')), false);
assert.throws(() => auditWindowsImports({ bundle: runtime, dumpbin: 'missing-tool', output: path.join(runtime, 'nested-audit') }), /Output overlaps/);
assert.equal(fs.existsSync(path.join(runtime, 'nested-audit')), false);
if (process.platform === 'win32') {
  assert.throws(() => auditWindowsImports({ bundle: runtime, dumpbin: 'missing-tool', output: path.join(runtime.toUpperCase(), 'case-audit') }), /Output overlaps/);
  assert.equal(fs.existsSync(path.join(runtime, 'case-audit')), false);
}
assert.deepEqual(fs.readFileSync(path.join(options('audit').output, 'licenses/retained/example-README.md')), original);
console.log('Windows PE prerequisites: ordinary/delayed non-DLL imports, architecture and malformed-output refusals, candidate-only classification, Debug CRT, linked inputs and output preservation passed.');

test('runtime evidence rejects linked provenance before reading its receipts', { skip: process.platform === 'win32' }, () => {
  const linked = path.join(fixture, 'linked-provenance-file');
  fs.mkdirSync(linked);
  fs.symlinkSync(path.join(provenance, 'result.json'), path.join(linked, 'result.json'));
  const args = { ...options('linked-result-output'), provenance: linked };
  assert.throws(() => auditWindowsNotices(args), /Linked input\/output path/);
  assert.equal(fs.existsSync(args.output), false);
});

test('the notice report includes native addons and refuses empty or overlapping rosters', () => {
  saveSource(source);
  const addon = path.join(runtime, 'lib/barkpark-0.1.0/priv/addon.node');
  write(addon, 'test native addon bytes');
  const result = auditWindowsNotices(options('with-node-addon'));
  assert.ok(result.native.some(file => file.path.endsWith('/addon.node') && file.sha256 === sha('test native addon bytes')));

  const stamp = path.join(runtime, 'barkdown-release.json');
  write(stamp, JSON.stringify({ ...release, postgres: { ...release.postgres, licenses: [] } }));
  const empty = options('no-postgres-notices');
  try {
    assert.throws(() => auditWindowsNotices(empty), /Carried PostgreSQL notices missing/);
    assert.equal(fs.existsSync(empty.output), false);
  } finally { write(stamp, JSON.stringify(release)); }

  const other = 'EXAMPLE-README.md';
  if (!fs.existsSync(path.join(provenance, other))) write(path.join(provenance, other), original);
  saveSource({ ...source, files: [...source.files, { ...source.files[0], path: other }] });
  const duplicate = options('duplicate-notice-target');
  try {
    assert.throws(() => auditWindowsNotices(duplicate), /Duplicate notice target/);
    assert.equal(fs.existsSync(duplicate.output), false);
  } finally { saveSource(source); }
});

test('dumpbin parsing rejects out-of-order output and folds case aliases per import kind', () => {
  assert.throws(() => parseDependents('  Summary\nFile Type: DLL\n'), /Unrecognized dumpbin image order/);
  assert.throws(() => parseDependents(dump + '\n  Image has the following dependencies:\n    hidden.dll\n'), /Unrecognized dumpbin dependency order/);
  const imports = parseDependents(dump.replace('    postgres.exe', '    postgres.exe\n    POSTGRES.EXE'));
  assert.equal(imports.direct.filter(name => name.toLowerCase() === 'postgres.exe').length, 1);
  assert.equal(imports.delayed.filter(name => name.toLowerCase() === 'vcruntime140.dll').length, 1);
});

test('audit CLI retains failed tool status and raw streams', () => {
  const valid = Buffer.from(image);
  valid.writeUInt16LE(0x8664, 68);
  valid.writeUInt16LE(0x20b, 88);
  valid.writeUInt32LE(0, 344);
  const bundle = path.join(fixture, 'pe-bundle'), tool = path.join(fixture, 'dumpbin.exe');
  const output = path.join(fixture, 'failed-tool');
  write(path.join(bundle, 'image.exe'), valid);
  write(tool, valid);
  if (process.platform !== 'win32') fs.chmodSync(tool, 0o600);
  const script = new URL('./audit-windows-imports.mjs', import.meta.url);
  const result = spawnSync(process.execPath, [fileURLToPath(script), bundle, tool, output], { encoding: 'utf8' });
  assert.equal(result.status, 1, result.stderr);
  const report = JSON.parse(fs.readFileSync(path.join(output, 'imports.json')));
  assert.equal(report.status, 'failed');
  assert.equal(report.candidateCount, 1);
  assert.equal(report.files.length, 0);
  assert.ok(report.failure.code || report.failure.exitCode || report.failure.signal);
  const raw = JSON.parse(fs.readFileSync(path.join(output, 'dumpbin-output.json')));
  assert.deepEqual(raw.map(file => file.stream), ['stdout', 'stderr']);
  for (const file of raw) assert.equal(sha(fs.readFileSync(path.join(output, file.output))), file.sha256);
});

// One package gives one imports report, whatever language the machine is set to. A Czech host sorts "ch" after "h",
// so an order taken from the host's language lists chrome_elf.dll after hal.dll there and before it elsewhere, and a
// reviewed report (its skipped files, its dependency rows and the raw/<n> numbering) no longer matches another machine's.
test('the imports audit lists files and dependencies in one order whatever the host language', () => {
  const names = ['icuuc77.dll', 'hal.dll', 'chrome_elf.dll'], order = ['chrome_elf.dll', 'hal.dll', 'icuuc77.dll'];
  const bundle = path.join(fixture, 'pe-language-bundle'), tool = path.join(fixture, 'pe-language-tool', 'dumpbin.exe');
  const valid = Buffer.from(image); valid.writeUInt16LE(0x8664, 68); valid.writeUInt16LE(0x20b, 88); valid.writeUInt32LE(0, 344);
  write(path.join(bundle, 'image.exe'), valid);
  for (const name of names) write(path.join(bundle, name), 'not a PE image');
  write(tool, valid);
  if (process.platform !== 'win32') fs.chmodSync(tool, 0o600);
  const script = fileURLToPath(new URL('./audit-windows-imports.mjs', import.meta.url));
  const runIn = locale => {
    const env = { ...process.env, LC_ALL: locale, LC_COLLATE: locale, LANG: locale }, output = path.join(fixture, 'pe-language-' + locale);
    spawnSync(process.execPath, [script, bundle, tool, output], { encoding: 'utf8', env });
    const rows = execFileSync(process.execPath, ['--input-type=module', '-e',
      `import { classifyImports } from ${JSON.stringify(new URL('./audit-windows-imports.mjs', import.meta.url).href)};
       console.log(JSON.stringify({ locale: Intl.Collator().resolvedOptions().locale,
         names: classifyImports([{ path: 'bin/probe.exe', arch: 'x64', sha256: 'e'.repeat(64), imports: { direct: ${JSON.stringify(names)}, delayed: [] } }]).map(row => row.name) }));`],
      { encoding: 'utf8', env });
    return { ...JSON.parse(rows), skipped: JSON.parse(fs.readFileSync(path.join(output, 'imports.json'))).skipped.map(row => row.path) };
  };
  const english = runIn('en_US.UTF-8');
  assert.deepEqual(english.names, order);
  assert.deepEqual(english.skipped, order);
  const czech = runIn('cs_CZ.UTF-8');
  // Windows takes its language from the system, not the environment; there the host's own run above is the check.
  if (czech.locale.startsWith('cs')) {
    assert.deepEqual(czech.names, order, 'a Czech-language host lists the same dependencies in the same order');
    assert.deepEqual(czech.skipped, order, 'a Czech-language host walks the package in the same order');
  }
});

// One runtime gives one notice audit, whatever language the machine is set to. A Czech host sorts "ch" after "h", so an
// order taken from the host's language lists chacha20 after hpax there and before it elsewhere, and a reviewed audit.json
// (its applications, payload inventory and notice list) no longer matches another machine's.
test('the notice audit lists applications, payload and notices in one order whatever the host language', () => {
  const order = ['chacha20', 'hpax'], base = path.join(fixture, 'notice-language');
  const languageRuntime = path.join(base, 'runtime'), languageTexts = path.join(base, 'texts');
  write(path.join(languageRuntime, 'barkdown-release.json'), JSON.stringify(release));
  write(path.join(languageRuntime, 'postgres/license.txt'), 'Original vendor copyright\r\nTerms\r\n');
  for (const name of ['hpax', 'chacha20']) write(path.join(languageRuntime, `lib/${name}-1.0.0/ebin/${name}.beam`), 'fixture beam');
  const rows = order.map(name => ({ name, version: '1.0.0', repo: 'fixture/' + name, commit: 'b'.repeat(40), tag: 'v1.0.0',
    files: [{ path: name + '-LICENSE', sha256: sha(original), bytes: original.length, url: `https://raw.githubusercontent.com/fixture/${name}/${'b'.repeat(40)}/LICENSE` }] }));
  for (const row of rows) write(path.join(languageTexts, row.files[0].path), original);
  write(path.join(languageTexts, 'result.json'), JSON.stringify({ results: rows }));
  // A Hex package with no text of its own takes the retained original, so the notice list follows the application order.
  for (const name of order) write(path.join(checkout, `api/deps/${name}/hex_metadata.config`),
    `{<<"name">>,<<"${name}">>}.\n{<<"version">>,<<"1.0.0">>}.\n{<<"GitHub">>,<<"https://github.com/fixture/${name}">>}.\n`);
  const runIn = locale => {
    const env = { ...process.env, LC_ALL: locale, LC_COLLATE: locale, LANG: locale };
    return JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e',
      `import { auditWindowsNotices } from ${JSON.stringify(new URL('./audit-runtime-notices-windows.mjs', import.meta.url).href)};
       const report = auditWindowsNotices(${JSON.stringify({ runtime: languageRuntime, checkout, provenance: languageTexts, output: path.join(base, 'audit-' + locale) })});
       console.log(JSON.stringify({ locale: Intl.Collator().resolvedOptions().locale, applications: report.applications.map(app => app.name),
         payload: report.payload.map(file => file.path), notices: report.notices.map(file => file.path) }));`], { encoding: 'utf8', env }));
  };
  const payload = ['barkdown-release.json', ...order.map(name => `lib/${name}-1.0.0/ebin/${name}.beam`), 'postgres/license.txt'];
  const notices = [...order.map(name => `licenses/retained/${name}-LICENSE`), 'licenses/postgres/license.txt'];
  const english = runIn('en_US.UTF-8');
  assert.deepEqual(english.applications, order);
  assert.deepEqual(english.payload, payload);
  assert.deepEqual(english.notices, notices);
  const czech = runIn('cs_CZ.UTF-8');
  // Windows takes its language from the system, not the environment; there the host's own run above is the check.
  if (czech.locale.startsWith('cs')) {
    assert.deepEqual(czech.applications, order, 'a Czech-language host lists the same applications in the same order');
    assert.deepEqual(czech.payload, payload, 'a Czech-language host inventories the payload in the same order');
    assert.deepEqual(czech.notices, notices, 'a Czech-language host lists the same notices in the same order');
  }
});
