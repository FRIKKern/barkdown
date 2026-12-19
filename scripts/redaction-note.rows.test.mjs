// Rows for redaction-note.test.mjs, each on its own small Git repository: a base commit, then a change. The note test
// runs there as it runs here, with BASE set to the fixture's base commit; it and its module are copied in untracked.
// The rows hold the twin case: a pin that names an unchanged file whose base bytes a changed file shared.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { execFileSync, spawnSync } from 'node:child_process';
import { REDACTION_NOTE, REDACTION_ORDER, redactionValue, redactUserFolders, userFolders } from './redaction-note.mjs';
import { build, chunks, hasPath, redact, swap } from './redact-beam-paths.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const NOTE = path.join(here, 'redaction-note.test.mjs');
const sha = value => crypto.createHash('sha256').update(value).digest('hex');
const F = [REDACTION_NOTE.file];
const json = value => JSON.stringify(value, null, 2) + '\n';

// files: { path: content } at the base; change: { path: content | null } after it. Returns the note test's result.
// env: extra environment for the note test (default CI, which skips the name check).
function run(files, change, examples = [], env = { CI: '1' }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'barkdown-note-rows-'));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', ...args], { cwd: root, encoding: 'utf8' });
  const write = (name, value) => { const file = path.join(root, name); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, value); };
  git('init', '-q');
  for (const [name, value] of Object.entries(files)) write(name, value);
  git('add', '-A'); git('commit', '-q', '-m', 'base');
  const base = git('rev-parse', 'HEAD').trim();
  for (const [name, value] of Object.entries(change)) value === null ? fs.rmSync(path.join(root, name)) : write(name, value);
  git('add', '-A'); git('commit', '-q', '-m', 'change');
  const script = fs.readFileSync(NOTE, 'utf8');
  const BASE_LINE = /^const BASE = '[0-9a-f]{40}';$/m;
  assert.equal(script.match(new RegExp(BASE_LINE, 'gm'))?.length, 1, 'the note test has one BASE line');
  write('scripts/redaction-note.test.mjs', script.replace(BASE_LINE, `const BASE = '${base}';`));
  fs.copyFileSync(path.join(path.dirname(NOTE), 'redaction-note.mjs'), path.join(root, 'scripts/redaction-note.mjs'));
  write('scripts/redaction-note.examples.json', JSON.stringify({ kinds: examples }));
  const result = spawnSync(process.execPath, ['scripts/redaction-note.test.mjs'], { cwd: root, encoding: 'utf8', env: Object.fromEntries(Object.entries({ ...process.env, ...env }).filter(([k, v]) => !(k === 'CI' && !env.CI) && v !== undefined)) });
  return { ok: result.status === 0, out: result.stdout + result.stderr };
}
const green = r => assert.ok(r.ok, r.out);
const red = (r, why) => { assert.ok(!r.ok, 'expected red: ' + why); assert.match(r.out, new RegExp(why.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&'))); };

// Y (run r1) is the changed copy; X (run r2) is the file the record's pin names.
const Y = 'docs/visual/runs/r1/a.png', X = 'docs/visual/runs/r2/a.png', REC = 'docs/visual/runs/r2/manifest.json';
const pinX = (value, field) => json({ ...(field ? { redaction: F } : {}), shots: [{ file: 'a.png', sha256: value }] });
test('twin: a pin naming an unchanged file, at its bytes, which a changed file shared at the base, is green', () => {
  green(run({ [Y]: 'shared', [X]: 'shared', [REC]: pinX(sha('shared')) }, { [Y]: 'shared, boxed', [REC]: pinX(sha('shared'), true) }));
});
test('twin guard: the named file changed too, so the pin no longer holds its bytes: red', () => {
  red(run({ [Y]: 'shared', [X]: 'shared', [REC]: pinX(sha('shared')) }, { [Y]: 'shared, boxed', [X]: 'shared, boxed too', [REC]: pinX(sha('shared'), true) }),
    'matched changed content at the base, not its current bytes');
});
test('twin guard: the pin is not the named file\'s bytes (it held the changed file\'s): red', () => {
  red(run({ [Y]: 'changed one', [X]: 'other bytes', [REC]: pinX(sha('changed one')) }, { [Y]: 'changed one, boxed', [REC]: pinX(sha('changed one'), true) }),
    'matched changed content at the base, not its current bytes');
});
test('twin guard: a pin that followed the changed content is judged as following it, not as a twin: green', () => {
  // Y changed to X's bytes; the pin held Y's base bytes and now holds its current bytes.
  green(run({ [Y]: 'before', [X]: 'after', [REC]: pinX(sha('before')) }, { [Y]: 'after', [REC]: pinX(sha('after'), true) }, [[REC, Y, 'picture']]));
});

// The name check, with the git user name set to an owner handle: an owner/repo reference is not a personal name, the
// same word in free text is.
const OWNER = 'plantedowner';
const named = { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'user.name', GIT_CONFIG_VALUE_0: OWNER };
const NOTE_REC = 'docs/cycles/evidence/C1/review.json';
const noted = text => [{ [NOTE_REC]: json({ source: text }) }, { [NOTE_REC]: json({ redaction: F, source: text }) }];
test('name: the owner part of an owner/repo reference is not a personal name: green', () => {
  green(run(...noted(`${OWNER}/repo LICENSE at 0123abc`), [], named));
});
test('name: the same word in free text is a personal name: red', () => {
  red(run(...noted(`${OWNER} wrote this`), [], named), 'a personal name');
});

test('the note gate detects escaped roots and full mixed-separator account names', () => {
  const [base, change] = noted('/Users/Fícture. Person-Test/work');
  change[NOTE_REC] = change[NOTE_REC].replace('/Users/', '\\u002f\\u0055sers\\u002f');
  red(run(base, change), 'a user folder that is not <user>');
  red(run(...noted(String.raw`C:\Users/Fícture. Person-Test\work`)), 'a user folder that is not <user>');
  green(run(...noted(String.raw`C:\Users/<user>\work`)));
});

test('redaction note order and wording are fixed', () => {
  assert.ok(Object.isFrozen(REDACTION_ORDER));
  assert.ok(Object.isFrozen(REDACTION_NOTE));
  redactionValue(new Set(['video', 'file'])).reverse();
  assert.deepEqual(redactionValue(new Set(['video', 'file'])), [REDACTION_NOTE.file, REDACTION_NOTE.video]);
});

test('redacts account characters that also appear as path delimiters', () => {
  const raw = String.raw`'C:\Users\O'Neil\work' '/home/O'Neil'`;
  const json = JSON.stringify(['/Users/A"da/work', '/Users/Ada"', 'C:\\Users\\O\'Neil\\work']);
  assert.deepEqual([...userFolders(raw + ' ' + json)].map(match => match[2]), ["O'Neil", "O'Neil", String.raw`A\"da`, String.raw`Ada\"`, "O'Neil"]);
  assert.equal(redactUserFolders(raw).value, String.raw`'C:\Users\<user>\work' '/home/<user>'`);
  assert.equal(redactUserFolders(json).value, JSON.stringify(['/Users/<user>/work', '/Users/<user>', 'C:\\Users\\<user>\\work']));
});

test('redacts the full account and preserves separators, surrounding bytes and neutral accounts', () => {
  const paths = [
    ['/Users/Fíctûre. A-Test/β.ex', '/Users/<user>/β.ex'],
    ['file:///Users/Fíctûre. A-Test', 'file:///Users/<user>'],
    [String.raw`C:\Users/Fïxture. B-Test\β.ex`, String.raw`C:\Users/<user>\β.ex`],
    [String.raw`c:/\UsErS\\/Public Test/work`, String.raw`c:/\UsErS\\/<user>/work`],
    [String.raw`D:/Users/All Users\work`, String.raw`D:/Users/All Users\work`],
    ['/Users/Shared/work', '/Users/Shared/work'],
    ['relative/Users/example/file', 'relative/Users/example/file'],
  ];
  const input = Buffer.from(paths.map(([value]) => `"${value}"`).join(' '));
  const expected = Buffer.from(paths.map(([, value]) => `"${value}"`).join(' '));
  assert.ok(hasPath(input));
  assert.deepEqual(swap(input), { buf: expected, n: 4 });
  assert.equal(hasPath(expected), false);
  assert.deepEqual(swap(expected), { buf: expected, n: 0 });
});

const size = (bytes, n) => {
  const header = Buffer.alloc(bytes);
  header.writeUIntBE(n, 0, bytes);
  return header;
};
const prefixed = (bytes, body) => Buffer.concat([size(bytes, body.length), body]);
const etfString = text => Buffer.concat([Buffer.from([131, 107]), prefixed(2, Buffer.from(text))]);
const compressed = term => Buffer.concat([Buffer.from([131, 80]), size(4, term.length - 1), zlib.deflateSync(term.subarray(1))]);
const lineTable = (...names) => Buffer.concat([
  // One line entry, with a file index followed by a two-byte line number.
  Buffer.alloc(12), size(4, 1), size(4, names.length), Buffer.from([0x12, 0x09, 42]),
  ...names.map(name => prefixed(2, Buffer.from(name))),
]);

test('BEAM redaction is byte-deterministic across ETF strings, literals and Line names', () => {
  const folder = '/Users/Fíctûre. A-Test/';
  // A length of 65 encodes a trailing ASCII A immediately before the POSIX root.
  const source = folder + 'x'.repeat(65 - Buffer.byteLength(folder));
  const cleaned = source.replace(folder, '/Users/<user>/');
  const literal = text => {
    const table = Buffer.concat([size(4, 1), prefixed(4, compressed(etfString(text)))]);
    return Buffer.concat([size(4, table.length), zlib.deflateSync(table)]);
  };
  const prefix = 'file://';
  const beam = text => build([
    ['Code', Buffer.from([1, 2, 3])], ['CInf', etfString(text)], ['Dbgi', compressed(etfString(text))],
    ['LitT', literal(text)], ['Line', lineTable(text, prefix + text)],
  ]);
  const original = beam(source);
  const first = redact(original);
  assert.equal(first.replaced, 5);
  assert.deepEqual(chunks(first.result).map(([id]) => id), ['Code', 'CInf', 'Dbgi', 'LitT', 'Line']);
  assert.deepEqual(first.result, beam(cleaned));
  assert.deepEqual(redact(original), first);
  assert.deepEqual(redact(first.result), { result: first.result, log: [], replaced: 0 });
});

test('an unsupported path or malformed Line table exits nonzero and leaves the original file intact', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'barkdown redact fixture-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'fixture.beam');
  const cli = fileURLToPath(new URL('./redact-beam-paths.mjs', import.meta.url));
  const account = '/Users/Fíctûre. A-Test/file.ex';
  for (const contents of [build([['Code', Buffer.from(account)]]), build([['Line', lineTable(account).subarray(0, -1)]])]) {
    fs.writeFileSync(file, contents);
    const result = spawnSync(process.execPath, [cli, file], { encoding: 'utf8' });
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /REFUSED fixture\.beam:/);
    assert.ok(!result.stderr.includes(dir) && !result.stderr.includes(account));
    assert.deepEqual(fs.readFileSync(file), contents);
  }
});

test('a path in a chunk the tool cannot rewrite is refused whatever byte precedes it', () => {
  const account = '/Users/Fíctûre. A-Test/file.ex';
  // An atom table entry whose length (65) is an ASCII A, and a string table where the previous string ends in a letter.
  const atom = Buffer.from(account + 'x'.repeat(65 - Buffer.byteLength(account)));
  for (const [id, body] of [['AtU8', Buffer.concat([size(4, 1), prefixed(1, atom)])], ['StrT', Buffer.from('name' + account)]]) {
    assert.throws(() => redact(build([[id, body]])), new RegExp(`path in chunk ${id}`));
  }
  // A path-like word that is not a home folder still passes, and so does a neutral account.
  assert.equal(redact(build([['StrT', Buffer.from('name/Users/Shared/x relative/home')]])).replaced, 0);
});
