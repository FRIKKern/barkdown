#!/usr/bin/env node
// node scripts/redact-beam-paths.mjs [--dry] FILE.beam...
//
// Replaces personal home-folder names with <user> inside compiled Erlang/Elixir modules kept as evidence.
//
// Every term chunk is rewritten at the byte level of the external term format: only the string, binary and atom
// nodes that hold such a path change, together with their length prefixes; every other byte stays as it was (map key
// order included). Compressed terms (131, 80) are inflated, rewritten and deflated again at level 6. LitT literal
// tables and the file-name table of the Line chunk are rewritten the same way. The chunk set and order are kept.
// The output depends only on the input bytes and Node's zlib, so a rerun on the same input gives the same bytes.
// The tool refuses a file when a path sits in a chunk it cannot rewrite, or when any path is left afterwards.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { redactUserFolders, userFolders } from './redaction-note.mjs';

const NEUTRAL = new Set(['runner~1', 'runner~2', 'runner', 'runneradmin', 'me', 'ps', '<user>', 'public', 'default', 'all users', 'shared']);
const isNeutral = name => NEUTRAL.has(name.toLowerCase());
// A byte immediately before a home path may be a length field, even if it looks like a letter.
const hasHomeRoot = buf => /[\\/](?:Users|home)[\\/]/i.test(buf.toString('latin1'));

export function swap(buf) {
  const { value, replaced } = redactUserFolders(buf.toString('latin1'), isNeutral);
  return { buf: replaced ? Buffer.from(value, 'latin1') : buf, n: replaced };
}
const pathIn = text => {
  for (const [, , name] of userFolders(text)) {
    if (!isNeutral(name)) return true;
  }
  return false;
};
export const hasPath = buf => pathIn(buf.toString('latin1'));
// Bytes this tool does not parse have no string boundaries: the byte before a POSIX root may be a length field (an
// atom of length 65 reads as "A") or the end of the previous string in StrT, so there a root counts whatever precedes it.
const hasRawPath = buf => {
  const text = buf.toString('latin1');
  return pathIn(text) || [...text.matchAll(/\/(?:Users|home)[\\/]/gi)].some(({ index }) => pathIn(text.slice(index)));
};

class Refused extends Error {}
const u32 = n => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
const u16 = n => { if (n > 0xffff) throw new Refused('string longer than 65535 bytes'); const b = Buffer.alloc(2); b.writeUInt16BE(n); return b; };

// Walk one term at offset i; push the (possibly rewritten) bytes to out; return the offset after it.
function term(b, i, out, st) {
  const tag = b[i];
  const raw = len => { out.push(b.subarray(i, i + len)); return i + len; };
  const text = (hlen, len, enc) => {
    const body = b.subarray(i + hlen, i + hlen + len);
    const { buf, n } = swap(body);
    if (!n) return raw(hlen + len);
    st.replaced += n;
    out.push(Buffer.from([tag]), enc(buf.length), buf);
    return i + hlen + len;
  };
  switch (tag) {
    case 97: return raw(2);                                  // SMALL_INTEGER
    case 98: return raw(5);                                  // INTEGER
    case 70: return raw(9);                                  // NEW_FLOAT
    case 99: return raw(32);                                 // FLOAT (old)
    case 106: return raw(1);                                 // NIL
    case 110: return raw(3 + b[i + 1]);                      // SMALL_BIG
    case 111: return raw(6 + b.readUInt32BE(i + 1));         // LARGE_BIG
    case 107: return text(3, b.readUInt16BE(i + 1), u16);    // STRING_EXT
    case 109: return text(5, b.readUInt32BE(i + 1), u32);    // BINARY_EXT
    case 77: {                                               // BIT_BINARY_EXT
      const len = b.readUInt32BE(i + 1);
      if (hasPath(b.subarray(i + 6, i + 6 + len))) throw new Refused('path inside a bit string');
      return raw(6 + len);
    }
    case 118: case 100: return text(3, b.readUInt16BE(i + 1), u16);                       // ATOM_UTF8 / ATOM
    case 119: case 115: return text(2, b[i + 1], n => { if (n > 255) throw new Refused('atom too long'); return Buffer.from([n]); });
    case 104: case 105: {                                    // SMALL_TUPLE / LARGE_TUPLE
      const small = tag === 104, arity = small ? b[i + 1] : b.readUInt32BE(i + 1), h = small ? 2 : 5;
      out.push(b.subarray(i, i + h)); st.nodes++;
      let j = i + h;
      for (let k = 0; k < arity; k++) j = term(b, j, out, st);
      return j;
    }
    case 108: {                                              // LIST: n elements + tail
      const n = b.readUInt32BE(i + 1);
      out.push(b.subarray(i, i + 5)); st.nodes++;
      let j = i + 5;
      for (let k = 0; k <= n; k++) j = term(b, j, out, st);
      return j;
    }
    case 116: {                                              // MAP
      const n = b.readUInt32BE(i + 1);
      out.push(b.subarray(i, i + 5)); st.nodes++;
      let j = i + 5;
      for (let k = 0; k < 2 * n; k++) j = term(b, j, out, st);
      return j;
    }
    case 113: {                                              // EXPORT_EXT: module, function, arity
      out.push(b.subarray(i, i + 1)); st.nodes++;
      let j = i + 1;
      for (let k = 0; k < 3; k++) j = term(b, j, out, st);
      return j;
    }
    default: {
      // PID, PORT, REFERENCE and FUN terms carry their own sizes; they are kept whole and must not hold a path.
      throw new Refused(`term tag ${tag} at ${i} is not handled`);
    }
  }
}

// One external-format term (with its leading 131), compressed or not.
function etf(data, st) {
  if (data[0] !== 131) throw new Refused('not an external term');
  if (data[1] === 80) {
    const plain = zlib.inflateSync(data.subarray(6));
    const out = [];
    const end = term(plain, 0, out, st);
    if (end !== plain.length) throw new Refused('trailing bytes in compressed term');
    const body = Buffer.concat(out);
    if (body.equals(plain)) return data;
    return Buffer.concat([Buffer.from([131, 80]), u32(body.length), zlib.deflateSync(body, { level: 6 })]);
  }
  const out = [Buffer.from([131])];
  const end = term(data, 1, out, st);
  if (end !== data.length) throw new Refused('trailing bytes in term');
  const body = Buffer.concat(out);
  return body.equals(data) ? data : body;
}

function litt(data, st) {
  let table = data, compressed = false;
  if (data.readUInt32BE(0) !== 0) { table = zlib.inflateSync(data.subarray(4)); compressed = true; } else table = data.subarray(4);
  const n = table.readUInt32BE(0), parts = [table.subarray(0, 4)];
  let j = 4;
  for (let k = 0; k < n; k++) {
    const size = table.readUInt32BE(j), lit = table.subarray(j + 4, j + 4 + size);
    const neu = hasHomeRoot(lit) || inflatedHas(lit, hasHomeRoot) ? etf(lit, st) : lit;
    if (hasPath(neu) || inflatedHas(neu, hasPath)) throw new Refused('path left in literal table');
    parts.push(u32(neu.length), neu);
    j += 4 + size;
  }
  if (j !== table.length) throw new Refused('trailing bytes in literal table');
  const body = Buffer.concat(parts);
  if (body.equals(table)) return data;
  return compressed ? Buffer.concat([u32(body.length), zlib.deflateSync(body, { level: 6 })]) : Buffer.concat([u32(0), body]);
}

// Version 0 stores compact line numbers and optional file indexes before the file-name table.
// Find the table from the header counts. A path can appear inside a name, after its length prefix.
function line(data, st) {
  if (data.length < 20 || data.readUInt32BE(0) !== 0) throw new Refused('unrecognized Line header');
  const lines = data.readUInt32BE(12), names = data.readUInt32BE(16);
  let at = 20;
  const skip = tag => {
    const head = data[at];
    if (head === undefined || (head & 7) !== tag) throw new Refused('invalid compact value in Line chunk');
    if ((head & 0xf8) === 0xf8) throw new Refused('oversized compact value in Line chunk');
    at += !(head & 8) ? 1 : !(head & 16) ? 2 : 3 + (head >> 5);
  };
  for (let i = 0; i < lines; i++) {
    if ((data[at] & 7) === 2) skip(2); // optional file index (atom tag)
    skip(1); // line number (integer tag)
  }
  const parts = [data.subarray(0, at)];
  for (let i = 0; i < names; i++) {
    const len = data.readUInt16BE(at);
    at += 2;
    const name = data.subarray(at, at + len);
    const { buf, n } = swap(name);
    st.replaced += n;
    parts.push(u16(buf.length), buf);
    at += len;
  }
  if (at !== data.length) throw new Refused('invalid file-name table in Line chunk');
  return Buffer.concat(parts);
}

export function chunks(bin) {
  if (bin.toString('latin1', 0, 4) !== 'FOR1' || bin.toString('latin1', 8, 12) !== 'BEAM') throw new Refused('not a BEAM file');
  const list = [];
  for (let i = 12; i < bin.length;) {
    const id = bin.toString('latin1', i, i + 4), n = bin.readUInt32BE(i + 4);
    list.push([id, bin.subarray(i + 8, i + 8 + n)]);
    i += 8 + Math.ceil(n / 4) * 4;
  }
  return list;
}

export function build(list) {
  const parts = [Buffer.from('BEAM', 'latin1')];
  for (const [id, d] of list) parts.push(Buffer.from(id, 'latin1'), u32(d.length), d, Buffer.alloc((4 - d.length % 4) % 4));
  const body = Buffer.concat(parts);
  return Buffer.concat([Buffer.from('FOR1', 'latin1'), u32(body.length), body]);
}

const inflatedHas = (d, check) => {
  if (d[0] === 131 && d[1] === 80) return check(zlib.inflateSync(d.subarray(6)));
  return false;
};

export function redact(bin) {
  const list = chunks(bin);
  if (!build(list).equals(bin)) throw new Refused('container does not rebuild to the same bytes');
  const st = { nodes: 0, replaced: 0 }, log = [];
  const out = list.map(([id, d]) => {
    const before = st.replaced;
    let neu;
    if (id === 'LitT') neu = litt(d, st);
    else if (id === 'Line' && hasHomeRoot(d)) neu = line(d, st);
    else if (d[0] === 131 && (hasHomeRoot(d) || inflatedHas(d, hasHomeRoot))) neu = etf(d, st);
    else if (hasRawPath(d)) throw new Refused(`path in chunk ${id}, which this tool cannot rewrite`);
    else return [id, d];
    if (st.replaced > before) log.push(`${id} ${d.length} -> ${neu.length} bytes, ${st.replaced - before} replaced`);
    return [id, neu];
  });
  const result = build(out);
  for (const [id, d] of chunks(result)) {
    if (hasPath(d) || inflatedHas(d, hasPath))
      throw new Refused(`path left in chunk ${id}`);
  }
  return { result, log, replaced: st.replaced };
}

const real = p => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
if (process.argv[1] && real(process.argv[1]) === real(fileURLToPath(import.meta.url))) {
  const dry = process.argv.includes('--dry');
  const files = process.argv.slice(2).filter(a => a !== '--dry');
  if (!files.length) {
    console.error('node scripts/redact-beam-paths.mjs [--dry] FILE.beam...');
    process.exit(2);
  }
  let bad = 0;
  for (const file of files) {
    const name = path.basename(file);
    try {
      const { result, log, replaced } = redact(fs.readFileSync(file));
      for (const l of log) console.log(`${name}: ${l}`);
      console.log(`${name}: ${replaced} replaced`);
      if (!dry && replaced) fs.writeFileSync(file, result);
    } catch (e) {
      const reason = e instanceof Refused ? e.message : e.code || e.name;
      console.error(`REFUSED ${name}: ${reason}`);
      bad++;
    }
  }
  process.exitCode = bad ? 1 : 0;
}
