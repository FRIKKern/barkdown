// Reading a Notion or Obsidian .zip export into a folder, against archives built here (no Electron, no unzip tool).
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { extractZip } = require('../main/zip-read.js');
const { planImport } = require('../main/markdown-import.js');

const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');
// A minimal archive: local headers, then the central directory, then its end record. CRCs are not checked.
function zip(files, { flags = 0 } = {}) {
  const locals = [], central = [];
  let offset = 0;
  for (const [name, body, method = 8] of files) {
    const raw = Buffer.from(body), packed = method === 8 ? zlib.deflateRawSync(raw) : raw, nameBytes = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(flags, 6); local.writeUInt16LE(method, 8);
    local.writeUInt32LE(packed.length, 18); local.writeUInt32LE(raw.length, 22); local.writeUInt16LE(nameBytes.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0); entry.writeUInt16LE(flags, 8); entry.writeUInt16LE(method, 10);
    entry.writeUInt32LE(packed.length, 20); entry.writeUInt32LE(raw.length, 24); entry.writeUInt16LE(nameBytes.length, 28); entry.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, packed); central.push(entry, nameBytes);
    offset += 30 + nameBytes.length + packed.length;
  }
  const directory = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}
function archive(files, options) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'bd-zip-read-')), file = path.join(base, 'Export.zip');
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
