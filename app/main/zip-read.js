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
    const name = bytes.subarray(at + 46, at + 46 + nameLength).toString('utf8').replace(/\\/g, '/');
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
