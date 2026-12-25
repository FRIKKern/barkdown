// Every field of a Barkpark block that can hold text, read from Barkpark's own list of block fields:
//   node app/tests/fixtures/paper-text-fields.mjs <barkpark>/api/lib/barkpark/portable_doc/spec/fields.ex > app/tests/fixtures/paper-text-fields.json
// `text` holds the fields with a known shape, as `type.field` with `[]` for a list; `open` the ones whose contents the list does not describe.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const TOKEN = /\s+|#[^\n]*|~r\{[^\n]*?\}(?=\n)|~r\/[^\n]*\/|~w\(([^)]*)\)|"((?:[^"\\]|\\.)*)"|(=>|%\{|[{}[\](),|])|:([a-z_]\w*)|@([a-z_]\w*)|([A-Za-z_][\w.]*:?)|(-?[\d_]+)/y;
function read(source) {
  const list = []; let at = 0;
  while (at < source.length) {
    TOKEN.lastIndex = at; const m = TOKEN.exec(source);
    if (!m) throw new Error('unreadable at: ' + source.slice(at, at + 40));
    at = TOKEN.lastIndex;
    if (/^\s|^#/.test(m[0])) continue;
    list.push(m[0].startsWith('~r') ? { atom: 'string' } : m[1] != null ? { words: m[1] } : m[2] != null ? { string: m[2] } : m[3] ? { sign: m[3] } : m[4] ? { atom: m[4] } : m[5] ? { ref: m[5] } : m[6] ? { name: m[6] } : { number: m[7] });
  }
  return list;
}
export function textFields(source) {
  const known = {}, clean = source.replace(/"""[\s\S]*?"""/g, '""');
  const value = text => {
    const list = read(text); let at = 0;
    const sign = s => list[at]?.sign === s, take = s => { if (!sign(s)) throw new Error('expected ' + s + ' got ' + JSON.stringify(list[at])); at++; };
    const until = (end, one) => { const out = []; while (!sign(end)) { out.push(one()); if (sign(',')) at++; } take(end); return out; };
    const pair = () => { const key = one(); take('=>'); return [key, one()]; };
    function one() {
      const t = list[at++];
      if (t.ref) { if (!known[t.ref]) throw new Error('unknown @' + t.ref); return known[t.ref]; }
      if (t.name === 'Map.put') { take('('); const map = one(); take(','); const key = one(); take(','); const v = one(); take(')'); return { map: { ...map.map, [key]: v } }; }
      if (t.sign === '%{') { const from = list[at]?.ref && list[at + 1]?.sign === '|' ? (at += 2, known[list[at - 2].ref].map) : {}; return { map: { ...from, ...Object.fromEntries(until('}', pair)) } }; }
      if (t.sign === '{') return until('}', one);
      if (t.sign === '[') return { list: until(']', one) };
      if (t.atom) return ':' + t.atom;
      return t.string ?? t.words ?? t.number;
    }
    const out = one(); if (at < list.length) throw new Error('more than one value'); return out;
  };
  const text = [], open = [];
  const walk = (shape, path) => {
    const [kind, inner, , last] = Array.isArray(shape) ? shape : [shape];
    if ([':string', ':scalar', ':inline', ':identifier', ':json_pointer', ':binding_path'].includes(kind)) text.push(path);
    else if ([':object', ':array', ':any'].includes(kind) && !inner) open.push(path);
    else if (kind === ':array') walk(inner, path + '[]');
    else if (kind === ':object') for (const [key, field] of Object.entries(inner.map)) walk(field, path + '.' + key);
    else if (kind === ':any_of') for (const field of inner.list) walk(field, path);
    else if (kind === ':if_const') walk(shape[3], path);
    else if (![':integer', ':number', ':boolean', ':enum', ':block', ':blocks', ':typeless'].includes(kind)) throw new Error('unknown shape ' + JSON.stringify(shape) + ' in ' + path);
  };
  // Attributes in the order they are written; the ones that are not a shape are not needed here.
  for (const m of clean.matchAll(/^  @(\w+) ([\s\S]*?)(?=\n\n|\n  (?:@|def |#))/gm)) if (!['moduledoc', 'doc', 'segment', 'binding_path', 'fields', 'aliases'].includes(m[1])) known[m[1]] = value(m[2]);
  const part = re => { const m = re.exec(clean); if (!m) throw new Error('not found: ' + re); return value(m[1]).map; };
  const all = { ...part(/^  @fields ([\s\S]*?^  \})/m), '(every block)': part(/def common,\s*do: ([\s\S]*?^    \})/m), '(text)': part(/def inline, do: ([^\n]*)/) };
  for (const [type, fields] of Object.entries(all)) for (const [key, shape] of Object.entries(fields.map ?? fields)) walk(shape, type + '.' + key);
  return { text: [...new Set(text)].sort(), open: [...new Set(open)].sort() };
}
if (process.argv[1] === fileURLToPath(import.meta.url)) process.stdout.write(JSON.stringify(textFields(fs.readFileSync(process.argv[2], 'utf8')), null, 1) + '\n');
