// Reading a Notion or Obsidian .zip export into a folder, against archives built here (no Electron, no unzip tool).
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';
import { tempFolder } from './lib/temp-folder.mjs';
const require = createRequire(import.meta.url);
const { extractZip } = require('../main/zip-read.js');
const { planImport } = require('../main/markdown-import.js');

const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');
// A minimal archive: local headers, then the central directory, then its end record. CRCs are not checked.
// A name is a string (written as UTF-8) or the raw bytes; `extra` is the central entry's extra field.
function zip(files, { flags = 0 } = {}) {
  const locals = [], central = [];
  let offset = 0;
  for (const [name, body, method = 8, extra = Buffer.alloc(0)] of files) {
    const raw = Buffer.from(body), packed = method === 8 ? zlib.deflateRawSync(raw) : raw, nameBytes = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(flags, 6); local.writeUInt16LE(method, 8);
    local.writeUInt32LE(packed.length, 18); local.writeUInt32LE(raw.length, 22); local.writeUInt16LE(nameBytes.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0); entry.writeUInt16LE(flags, 8); entry.writeUInt16LE(method, 10);
    entry.writeUInt32LE(packed.length, 20); entry.writeUInt32LE(raw.length, 24); entry.writeUInt16LE(nameBytes.length, 28);
    entry.writeUInt16LE(extra.length, 30); entry.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, packed); central.push(entry, nameBytes, extra);
    offset += 30 + nameBytes.length + packed.length;
  }
  const directory = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}
// Info-ZIP's Unicode Path field (0x7075): version 1, the CRC-32 of the header's own name bytes, then the UTF-8 name.
function unicodePath(utf8, rawName, crc = zlib.crc32(rawName)) {
  const name = Buffer.from(utf8), field = Buffer.alloc(9);
  field.writeUInt16LE(0x7075, 0); field.writeUInt16LE(5 + name.length, 2); field.writeUInt8(1, 4); field.writeUInt32LE(crc >>> 0, 5);
  return Buffer.concat([field, name]);
}
function archive(files, options) {
  const base = tempFolder('bd-zip-read-'), file = path.join(base, 'Export.zip');
  fs.writeFileSync(file, zip(files, options));
  return { file, dest: path.join(base, 'out', 'Export') };
}
const tree = dir => fs.readdirSync(dir, { recursive: true }).map(p => p.split(path.sep).join('/')).sort();

test('a zip with a nested .md and an image extracts to the right tree; an entry named ../x.md is refused', () => {
  const good = archive([
    ['Home.md', '# Home\n\n![pic](Home/img/a.png)'],
    ['Home/', '', 0],
    ['Home/Child.md', '# Child\n\nStored, not deflated.', 0],
    ['Home/img/a.png', PNG],
    ['Home/report.pdf', 'not imported'],
    ['__MACOSX/Home/._Child.md', 'resource fork'],
  ]);
  assert.deepEqual(extractZip(good.file, good.dest), { skipped: [] });
  assert.deepEqual(tree(good.dest), ['Home', 'Home.md', 'Home/Child.md', 'Home/img', 'Home/img/a.png']);
  assert.equal(fs.readFileSync(path.join(good.dest, 'Home/Child.md'), 'utf8'), '# Child\n\nStored, not deflated.');
  assert.deepEqual(fs.readFileSync(path.join(good.dest, 'Home/img/a.png')), PNG);
  // The unpacked folder plans like a chosen folder: Home.md is the parent of Home/Child.md.
  const plan = planImport([good.dest]);
  assert.deepEqual(plan.notes.map(n => n.relPath), ['Export', 'Export/Home.md', 'Export/Home/Child.md']);

  for (const name of ['../x.md', 'a/../../x.md', '/etc/x.md', 'C:/x.md', 'a\\..\\..\\x.md']) {
    const bad = archive([['ok.md', '# fine'], [name, '# escape']]);
    assert.throws(() => extractZip(bad.file, bad.dest), { code: 'import_zip', message: /outside itself/ }, name);
    assert.equal(fs.existsSync(path.join(bad.dest, '..', '..', 'x.md')), false);
  }
});

test('an encrypted archive, an unknown method and a file over the limit each get one plain answer', () => {
  const locked = archive([['a.md', '# a']], { flags: 1 });
  assert.throws(() => extractZip(locked.file, locked.dest), { code: 'import_zip', message: /encrypted/ });
  const odd = archive([['a.md', '# a', 12]]);
  assert.throws(() => extractZip(odd.file, odd.dest), { code: 'import_zip', message: /Unzip it first/ });
  const big = archive([['big.md', '# big\n' + 'x'.repeat(2048)], ['small.md', '# small']]);
  const limits = { fileBytes: 1024, imageBytes: 1024, notes: 10, entries: 10, depth: 4 };
  assert.deepEqual(extractZip(big.file, big.dest, limits).skipped, [{ path: 'big.md', reason: 'larger than 0 MB' }]);
  assert.deepEqual(tree(big.dest), ['small.md']);
  const notZip = archive([]);
  fs.writeFileSync(notZip.file, 'plain text');
  assert.throws(() => extractZip(notZip.file, notZip.dest), { code: 'import_zip', message: /not a \.zip/ });
});

// Windows' built-in "Compressed (zipped) folder" writes names in the DOS code page (CP437) and does not set the
// UTF-8 flag (bit 11). Read as UTF-8, every accented letter became U+FFFD: 'Café.md' imported as 'Caf\uFFFD',
// a [[Café]] link found nothing, and 'Café.md' beside 'Cafè.md' both became 'Caf\uFFFD.md', so the second
// write failed and the whole archive was refused.
test('a name in the DOS code page (no UTF-8 flag) keeps its letters, and two such names stay two files', () => {
  const cp437 = text => Buffer.from([...text].map(c => ({ é: 0x82, è: 0x8a, ö: 0x94, å: 0x86, Å: 0x8f, '¢': 0x9b })[c] ?? c.charCodeAt(0)));
  const dos = archive([
    [cp437('Café.md'), '# Café\n\nSee [[Cafè]].'],
    [cp437('Cafè.md'), '# Cafè'],
    [cp437('Smörgås/Ål.md'), 'Cold.'],
    [cp437('Smörgås/¢.png'), PNG],
  ]);
  assert.deepEqual(extractZip(dos.file, dos.dest), { skipped: [] });
  assert.deepEqual(tree(dos.dest), ['Café.md', 'Cafè.md', 'Smörgås', 'Smörgås/Ål.md', 'Smörgås/¢.png'].sort());
  assert.equal(fs.readFileSync(path.join(dos.dest, 'Café.md'), 'utf8'), '# Café\n\nSee [[Cafè]].');
  const plan = planImport([dos.dest]);
  assert.deepEqual(plan.notes.map(n => n.title).sort(), ['Café', 'Cafè', 'Export', 'Smörgås', 'Ål'].sort());
  assert.ok(!plan.notes.some(n => n.title.includes('\uFFFD')));
});

test('a UTF-8 name is read as UTF-8 with or without the flag, and an ASCII name is unchanged', () => {
  // macOS Archive Utility and Notion write UTF-8 names; not every writer sets bit 11 for them.
  for (const flags of [0, 0x800]) {
    const mac = archive([['Æble/Grød på ørret.md', '# Grød'], ['plain-ascii.md', '# a']], { flags });
    extractZip(mac.file, mac.dest);
    assert.deepEqual(tree(mac.dest), ['plain-ascii.md', 'Æble', 'Æble/Grød på ørret.md'].sort(), 'flags ' + flags);
  }
});

test('an Info-ZIP Unicode Path field names the file when its CRC matches the header name, and never escapes', () => {
  // 0x9B is 'ø' in the Nordic code pages but '¢' in CP437: the field says which letter was meant.
  const raw = Buffer.from('Bl\x9b.md', 'latin1');
  // Info-ZIP writes its timestamp field (0x5455) first; the Unicode Path field after it is still found.
  const stamp = Buffer.from('5455050001c0ffee5e', 'hex');
  const named = archive([[raw, '# Blå', 8, Buffer.concat([stamp, unicodePath('Blø.md', raw)])]]);
  extractZip(named.file, named.dest);
  assert.deepEqual(tree(named.dest), ['Blø.md']);
  // Only version 1 of the field is known; another version is skipped.
  const v2 = unicodePath('Blø.md', raw); v2.writeUInt8(2, 4);
  const later = archive([[raw, '# Blå', 8, v2]]);
  extractZip(later.file, later.dest);
  assert.deepEqual(tree(later.dest), ['Bl¢.md']);
  // A field written for another name (the header was renamed after it) is stale: the header name is used.
  const stale = archive([[raw, '# Blå', 8, unicodePath('Blø.md', raw, zlib.crc32(Buffer.from('other')))]]);
  extractZip(stale.file, stale.dest);
  assert.deepEqual(tree(stale.dest), ['Bl¢.md']);
  // The field is a name like any other: one that leaves the archive refuses it.
  const sneaky = Buffer.from('ok\x82.md', 'latin1');
  const bad = archive([[sneaky, '# x', 8, unicodePath('../escape.md', sneaky)]]);
  assert.throws(() => extractZip(bad.file, bad.dest), { code: 'import_zip', message: /outside itself/ });
  assert.equal(fs.existsSync(path.join(bad.dest, '..', 'escape.md')), false);
  // A field cut short by the end of the extra data, or too small to hold its CRC, is ignored, not read past.
  for (const field of [unicodePath('Blø.md', raw).subarray(0, 7), Buffer.from('7570020001ff', 'hex')]) {
    const short = archive([[raw, '# Blå', 8, field]]);
    extractZip(short.file, short.dest);
    assert.deepEqual(tree(short.dest), ['Bl¢.md'], field.toString('hex'));
  }
});
