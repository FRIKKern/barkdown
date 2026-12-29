// A Notion or Obsidian .zip export, read without an unzip tool: the central directory names every entry,
// and each Markdown file, database .csv or picture is written (stored or deflate only) under a folder Barkdown owns.
// Only what an import can use is extracted; an entry named ../x or /x refuses the whole archive.
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { LIMITS, IMAGE_TYPES } = require('./markdown-import');

const failure = message => Object.assign(new Error(message), { code: 'import_zip' });
const UNSUPPORTED = 'This archive is encrypted or too large for Barkdown to read (ZIP64). Unzip it first and import the folder.';
const USEFUL = name => /\.(md|markdown|csv)$/i.test(name) || Boolean(IMAGE_TYPES[path.extname(name).toLowerCase()]);

// An entry's name as its writer meant it. Without the UTF-8 flag (bit 11) the format's default is the DOS code
// page 437, which Windows' "Compressed (zipped) folder" writes on US systems, while macOS and Notion write UTF-8,
// flagged or not. So: Info-ZIP's Unicode Path field (0x7075) when its CRC-32 matches the header's name bytes (the field is
// stale otherwise), else UTF-8 when the bytes are valid UTF-8, else CP437, which maps every byte to its own letter,
// so two names never merge into one. Read as UTF-8 alone, 'Café.md' from Windows was 'Caf\uFFFD.md', and beside
// 'Cafè.md' the second write failed and the whole archive was refused.
const CP437_HIGH = '\u00c7\u00fc\u00e9\u00e2\u00e4\u00e0\u00e5\u00e7\u00ea\u00eb\u00e8\u00ef\u00ee\u00ec\u00c4\u00c5\u00c9\u00e6\u00c6\u00f4\u00f6\u00f2\u00fb\u00f9\u00ff\u00d6\u00dc\u00a2\u00a3\u00a5\u20a7\u0192' +
  '\u00e1\u00ed\u00f3\u00fa\u00f1\u00d1\u00aa\u00ba\u00bf\u2310\u00ac\u00bd\u00bc\u00a1\u00ab\u00bb\u2591\u2592\u2593\u2502\u2524\u2561\u2562\u2556\u2555\u2563\u2551\u2557\u255d\u255c\u255b\u2510' +
  '\u2514\u2534\u252c\u251c\u2500\u253c\u255e\u255f\u255a\u2554\u2569\u2566\u2560\u2550\u256c\u2567\u2568\u2564\u2565\u2559\u2558\u2552\u2553\u256b\u256a\u2518\u250c\u2588\u2584\u258c\u2590\u2580' +
  '\u03b1\u00df\u0393\u03c0\u03a3\u03c3\u00b5\u03c4\u03a6\u0398\u03a9\u03b4\u221e\u03c6\u03b5\u2229\u2261\u00b1\u2265\u2264\u2320\u2321\u00f7\u2248\u00b0\u2219\u00b7\u221a\u207f\u00b2\u25a0\u00a0';
const utf8 = new TextDecoder('utf-8', { fatal: true });
function unicodePath(raw, extra) {
  for (let at = 0; at + 4 <= extra.length;) {
    const id = extra.readUInt16LE(at), size = extra.readUInt16LE(at + 2), body = extra.subarray(at + 4, at + 4 + size);
    if (body.length < size) return null;
    if (id === 0x7075 && size >= 5 && body[0] === 1 && body.readUInt32LE(1) === zlib.crc32(raw)) {
      try { return utf8.decode(body.subarray(5)); } catch { return null; }
    }
    at += 4 + size;
  }
  return null;
}
function entryName(raw, extra) {
  const unicode = unicodePath(raw, extra);
  if (unicode != null) return unicode;
  try { return utf8.decode(raw); } catch { return Array.from(raw, byte => byte < 0x80 ? String.fromCharCode(byte) : CP437_HIGH[byte - 0x80]).join(''); }
}

function centralDirectory(bytes) {
  const floor = Math.max(0, bytes.length - 22 - 0xffff);
  let end = -1;
  for (let at = bytes.length - 22; at >= floor; at--) if (bytes.readUInt32LE(at) === 0x06054b50) { end = at; break; }
  if (end < 0) throw failure('This file is not a .zip archive Barkdown can read.');
  if (end >= 20 && bytes.readUInt32LE(end - 20) === 0x07064b50) throw failure(UNSUPPORTED);
  const count = bytes.readUInt16LE(end + 10), offset = bytes.readUInt32LE(end + 16);
  if (count === 0xffff || offset === 0xffffffff) throw failure(UNSUPPORTED);
  return { count, offset };
}

// Every entry with its name split into safe parts. A refused name refuses the archive, not one file.
function zipEntries(bytes, limits = LIMITS) {
  const { count, offset } = centralDirectory(bytes);
  if (count > limits.entries) throw failure(`This archive holds more than ${limits.entries} files.`);
  const entries = [];
  for (let i = 0, at = offset; i < count; i++) {
    if (at + 46 > bytes.length || bytes.readUInt32LE(at) !== 0x02014b50) throw failure('This .zip archive is damaged.');
    const flags = bytes.readUInt16LE(at + 8), method = bytes.readUInt16LE(at + 10);
    const packed = bytes.readUInt32LE(at + 20), size = bytes.readUInt32LE(at + 24);
    const nameLength = bytes.readUInt16LE(at + 28), extra = bytes.readUInt16LE(at + 30), comment = bytes.readUInt16LE(at + 32);
    const local = bytes.readUInt32LE(at + 42);
    const raw = bytes.subarray(at + 46, at + 46 + nameLength), fields = bytes.subarray(at + 46 + nameLength, at + 46 + nameLength + extra);
    const name = entryName(raw, fields).replace(/\\/g, '/');
    at += 46 + nameLength + extra + comment;
    if (flags & 1) throw failure(UNSUPPORTED);
    if (packed === 0xffffffff || size === 0xffffffff || local === 0xffffffff) throw failure(UNSUPPORTED);
    const parts = name.split('/').filter(Boolean);
    if (name.startsWith('/') || /^[a-z]:/i.test(name) || parts.some(part => part === '..' || part === '.') || name.includes('\0')) throw failure(`This archive names a file outside itself (${name.slice(0, 120)}); nothing was imported.`);
    if (parts.length > limits.depth + 1) throw failure('This archive is nested too deeply.');
    if (!name.endsWith('/') && parts.length) entries.push({ name, parts, method, packed, size, local });
  }
  return entries;
}

function entryBytes(bytes, entry) {
  const at = entry.local;
  if (at + 30 > bytes.length || bytes.readUInt32LE(at) !== 0x04034b50) throw failure('This .zip archive is damaged.');
  const start = at + 30 + bytes.readUInt16LE(at + 26) + bytes.readUInt16LE(at + 28);
  const packed = bytes.subarray(start, start + entry.packed);
  if (packed.length !== entry.packed) throw failure('This .zip archive is damaged.');
  if (entry.method === 0) return packed;
  if (entry.method !== 8) throw failure(`This archive packs ${entry.name.slice(0, 120)} in a way Barkdown cannot read. Unzip it first and import the folder.`);
  let out;
  // The declared size bounds the output, so a small entry cannot inflate into a huge one.
  try { out = zlib.inflateRawSync(packed, { maxOutputLength: Math.max(1, entry.size) }); }
  catch { throw failure('This .zip archive is damaged.'); }
  if (out.length !== entry.size) throw failure('This .zip archive is damaged.');
  return out;
}

// Writes the archive's Markdown files and pictures under dest (which must not exist yet).
// A file over the import's size limits is not written and is returned as skipped.
function extractZip(zipFile, dest, limits = LIMITS) {
  const bytes = fs.readFileSync(zipFile);
  const entries = zipEntries(bytes, limits), skipped = [];
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of entries) {
    if (!USEFUL(entry.name) || entry.parts.some(part => part.startsWith('.') || part === '__MACOSX')) continue;
    const cap = /\.(md|markdown|csv)$/i.test(entry.name) ? limits.fileBytes : limits.imageBytes;
    if (entry.size > cap) { skipped.push({ path: entry.name, reason: 'larger than ' + Math.round(cap / 1048576) + ' MB' }); continue; }
    const target = path.join(dest, ...entry.parts);
    if (path.relative(dest, target).startsWith('..')) throw failure('This archive names a file outside itself; nothing was imported.');
    const data = entryBytes(bytes, entry);
    try { fs.mkdirSync(path.dirname(target), { recursive: true }); fs.writeFileSync(target, data, { flag: 'wx' }); }
    catch { throw failure(`Barkdown could not unpack ${entry.name.slice(0, 120)} (named twice, or a name this system refuses); nothing was imported.`); }
  }
  return { skipped };
}

module.exports = { zipEntries, extractZip };
