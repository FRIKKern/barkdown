// Resolver and artefact checks for the media writer catalog (#204). Uses
// hand-built raw syntax facts, so it needs neither Elixir nor a Barkpark checkout.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { CATEGORIES, DEFAULT_OUT, checkArtefacts, checkCatalog, contentHash, resolveCatalog, serialise, sinkOf, isMediaModule } from './media-writer-catalog.mjs';

const alias = (...segs) => ({ t: 'alias', segs });
const atom = v => ({ t: 'atom', v });
const list = (atoms, keys = [], dyn = false) => ({ t: 'list', atoms, keys, dyn });
const v = name => ({ t: 'var', name });

// One module per file. `defs` entries: { name, arity, min?, kind?, sites: [...] }.
function source(file, module, { aliases = [], attrs = [], imports = [], defs = [] } = {}) {
  const scopes = [{ id: 'm1', kind: 'module', module, parent: null, line: 1 }];
  const out = { file, sha256: '0'.repeat(64), bytes: 1, parse: 'ok', scopes, modules: [{ name: module, kind: 'defmodule', scope: 'm1', parent: null, line: 1 }],
    aliases: aliases.map(a => ({ scope: 'm1', line: 2, implicit: false, q: false, ...a })),
    imports: imports.map(i => ({ scope: 'm1', line: 2, only: null, arg: null, q: false, ...i })),
    attrs: attrs.map(a => ({ module, line: 3, ...a })), defs: [], sites: [] };
  defs.forEach((d, i) => {
    const scope = 'd' + (i + 2);
    const line = 10 + i * 10;
    scopes.push({ id: scope, kind: 'def', module, parent: 'm1', line });
    out.defs.push({ module, name: d.name, kind: d.kind ?? 'def', min: d.min ?? d.arity, max: d.arity, line, scope, q: false, ...(d.to ? { to: d.to, as: d.as ?? null } : {}) });
    (d.sites ?? []).forEach((s, j) => out.sites.push({ l: line + 1 + j, c: 5, s: scope, m: module, f: `${d.name}/${d.arity}`, q: false, p: false, np: false, ...s }));
  });
  return out;
}
const remote = (r, n, a, extra = {}) => ({ k: 'remote', r, n, a, ...extra });
const local = (n, a, extra = {}) => ({ k: 'local', n, a, ...extra });
const raw = files => ({ kernel_functions: ['is_nil/1', 'send/2'], special_forms: [], files });

function fixture() {
  return raw([
    source('api/lib/barkpark/media/blobstore.ex', 'Barkpark.Media.Blobstore', {
      aliases: [{ as: 'Local', target: alias('Barkpark', 'Media', 'Blobstore', 'Local') }],
      attrs: [{ name: 'callback', callback: 'put_file/3' }, { name: 'backend', value: alias('Local') }],
      defs: [
        { name: 'put_file', arity: 3, sites: [remote({ t: 'call', name: 'impl', argc: 0 }, 'put_file', 3)] },
        { name: 'put_pinned', arity: 3, sites: [remote({ t: 'attr', name: 'backend' }, 'put_file', 3)] },
        { name: 'impl', arity: 0 },
      ],
    }),
    source('api/lib/barkpark/media/blobstore/local.ex', 'Barkpark.Media.Blobstore.Local', {
      attrs: [{ name: 'behaviour', value: alias('Barkpark', 'Media', 'Blobstore') }],
      defs: [{ name: 'put_file', arity: 3, sites: [remote(alias('File'), 'cp', 2)] }],
    }),
    source('api/lib/barkpark/media/renditions.ex', 'Barkpark.Media.Renditions', {
      aliases: [{ as: 'Media', target: alias('Barkpark', 'Media') }],
      defs: [
        { name: 'promote', arity: 3, sites: [remote(alias('File'), 'rename', 2)] },
        { name: 'render', arity: 2, sites: [remote(alias('System'), 'cmd', 3)] },
        { name: 'checksum', arity: 1, sites: [remote(alias('File'), 'stream!', 2, { rd: true, as: [{ t: 'var', name: 'p' }, { t: 'number' }] })] },
        { name: 'journal', arity: 1, sites: [remote(alias('File'), 'open', 2, { as: [{ t: 'var', name: 'p' }, list(['append', 'binary'])] })] },
        { name: 'peek', arity: 1, sites: [remote(alias('File'), 'stream!', 2, { as: [{ t: 'var', name: 'p' }, { t: 'number' }] })] },
        { name: 'root', arity: 0, sites: [remote(alias('Media'), 'upload_dir', 0)] },
      ],
    }),
    source('api/lib/barkpark/media.ex', 'Barkpark.Media', {
      aliases: [{ as: 'Renditions', target: alias('Barkpark', 'Media', 'Renditions') }, { as: 'Blobstore', target: alias('Barkpark', 'Media', 'Blobstore') }],
      defs: [
        { name: 'upload_dir', arity: 0 },
        { name: 'file_path', arity: 1 },
        { name: 'finish', arity: 1, sites: [remote(alias('Renditions'), 'promote', 2, { p: true })] },
        { name: 'store', arity: 1, sites: [remote(alias('Blobstore'), 'put_file', 3)] },
        { name: 'reflect', arity: 1, sites: [remote({ t: 'var', name: 'ctx' }, 'promote', 0, { np: true })] },
        { name: 'via_apply', arity: 1, sites: [local('apply', 3, { apply: { m: alias('Renditions'), f: 'promote', n: 3 } })] },
        { name: 'via_fun', arity: 1, sites: [{ k: 'fun-call', r: { t: 'var', name: 'writer' }, n: null, a: 1 }] },
        { name: 'move', arity: 3, kind: 'defdelegate', to: alias('Renditions'), as: 'promote' },
      ],
    }),
    source('api/lib/barkpark/exports.ex', 'Barkpark.Exports', {
      aliases: [{ as: 'Media', target: alias('Barkpark', 'Media') }],
      defs: [
        { name: 'dump', arity: 1, sites: [remote(alias('File'), 'write!', 2)] },
        { name: 'restore', arity: 1, sites: [remote(alias('Media'), 'file_path', 1), remote(alias('File'), 'cp!', 2)] },
        { name: 'tidy', arity: 0, sites: [local('promote', 3)] },
      ],
    }),
  ]);
}

const catalog = resolveCatalog(fixture(), { barkparkSha: 'a'.repeat(40), tool: 'fixture' });
const writer = key => catalog.writerDefinitions.find(w => w.key === key);
const sitesFrom = caller => catalog.writerCallSites.filter(s => s.caller === caller);

test('lexical aliases resolve receivers before writer matching', () => {
  assert.equal(writer('Barkpark.Media.store/1')?.tier, 'behaviour-candidate');
  assert.equal(catalog.coverage.aliases.unresolved, 0);
  assert.ok(catalog.coverage.aliases.receiverResolution.alias >= 4);
});

test('a piped call counts the |> argument and can change which definition matches', () => {
  const [site] = sitesFrom('Barkpark.Media.finish/1');
  assert.equal(site.callee, 'Barkpark.Media.Renditions.promote/3');
  assert.equal(site.target, 'Barkpark.Media.Renditions.promote/3');
  assert.equal(catalog.coverage['pipeline-arity'].changedDefinitionMatch, 1);
});

test('no-parens access on a runtime value is field access, listed only when it names a writer/0', () => {
  assert.equal(catalog.coverage['field-access'].runtimeValueFieldAccess, 1);
  assert.equal(catalog.unresolved['field-access'].length, 0);
  assert.equal(catalog.coverage['field-access'].notListedNoWriterMatch, 1);
});

test('dynamic dispatch lists behaviour candidates and keeps them out of the resolved tier', () => {
  const facade = catalog.unresolved['dynamic-dispatch'].find(u => u.function === 'put_file/3');
  assert.deepEqual(facade.candidates, ['Barkpark.Media.Blobstore.Local.put_file/3']);
  assert.equal(facade.possiblyWriter, 'candidate-writer');
  assert.equal(writer('Barkpark.Media.Blobstore.put_file/3').tier, 'behaviour-candidate');
  assert.equal(writer('Barkpark.Media.Blobstore.put_pinned/3').tier, 'resolved', 'module attribute bound to a literal module resolves');
  assert.equal(catalog.coverage['dynamic-dispatch'].resolved['module-attribute'], 1);
  assert.equal(writer('Barkpark.Media.via_apply/1').tier, 'resolved', 'literal apply/3 resolves');
  const fun = catalog.unresolved['dynamic-dispatch'].find(u => u.kind === 'anonymous-function');
  assert.equal(fun.possiblyWriter, 'unknown');
  assert.match(fun.reason, /anonymous function/);
});

test('defdelegate links the delegate to its target', () => {
  assert.equal(writer('Barkpark.Media.move/3').tier, 'resolved');
});

test('native effects are listed with media scope; mode-dependent file opens do not seed writers', () => {
  const kinds = catalog.unresolved['native-effects'].map(u => `${u.kind}:${u.form}`);
  assert.ok(kinds.includes('process:System.cmd/3'));
  assert.ok(kinds.includes('filesystem:File.stream!/2'), 'unconsumed File.stream! is listed');
  assert.ok(writer('Barkpark.Media.Renditions.peek/1'), 'unconsumed File.stream! is a writer candidate');
  assert.ok(writer('Barkpark.Media.Renditions.render/2'));
  assert.ok(writer('Barkpark.Media.Renditions.journal/1'), 'File.open with :append is a write');
  assert.equal(writer('Barkpark.Media.Renditions.checksum/1'), undefined, 'File.stream! consumed as a source is a read');
});

test('sinks outside media scope are listed but are not writers unless the function uses a media path helper', () => {
  const dump = catalog.sinks.find(s => s.function === 'dump/1');
  assert.equal(dump.mediaScope, 'outside');
  assert.equal(dump.mediaWriter, false);
  const restore = catalog.sinks.find(s => s.function === 'restore/1');
  assert.equal(restore.mediaScope, 'media-path-in-function');
  assert.equal(restore.mediaWriter, true);
});

test('unresolved local calls are listed when their name/arity matches a writer', () => {
  const tidy = catalog.unresolved['macro-injected'].find(u => u.function === 'tidy/0');
  assert.equal(tidy.possiblyWriter, 'name-matches-writer');
});

test('sink table and media scope rule', () => {
  assert.equal(sinkOf('Image', 'write', 3, { as: [v('img'), atom('memory'), list([])] }).writer, 'in-memory');
  assert.equal(sinkOf('Image', 'write', 3, { as: [v('img'), v('dest'), list([])] }).writer, 'destination-dependent');
  assert.equal(sinkOf('Image', 'write', 3, { p: true, as: [atom('memory'), list([])] }).writer, 'in-memory', 'img |> Image.write(:memory, opts): the piped image is argument 0');
  assert.equal(sinkOf('Image', 'write', 2, { p: true, as: [v('dest')] }).writer, 'destination-dependent');
  assert.equal(sinkOf('Vix.Vips.Image', 'write_to_file', 3).writer, 'yes');
  assert.equal(sinkOf('Vix.Vips.Image', 'write_to_buffer', 2).writer, 'in-memory');
  assert.equal(sinkOf('Req', 'request', 1).writer, 'method-dependent');
  assert.equal(sinkOf('Enum', 'map', 2), null);
  assert.ok(isMediaModule('BarkparkWeb.V1.MediaController', 'api/lib/barkpark_web/controllers/v1/x.ex'));
  assert.ok(!isMediaModule('Barkpark.Exports', 'api/lib/barkpark/exports.ex'));
});

test('consistency check accepts the fixture and refuses drift', () => {
  assert.ok(checkCatalog(catalog, { fingerprint: 'fixture' }));
  assert.throws(() => checkCatalog({ ...catalog, source: { ...catalog.source, tool: 'other' } }, { fingerprint: 'fixture' }), /different extractor/);
  assert.throws(() => checkCatalog({ ...catalog, totals: { ...catalog.totals, writerCallSites: 0 } }, { fingerprint: 'fixture' }), /writer call site count/);
  const missingReason = structuredClone(catalog);
  missingReason.unresolved['dynamic-dispatch'][0].reason = '';
  assert.throws(() => checkCatalog(missingReason, { fingerprint: 'fixture' }), /incomplete unresolved entry/);
});

test('committed catalog is consistent with the current extractor and resolver', () => {
  const { catalog: committed, summary } = checkArtefacts(DEFAULT_OUT);
  for (const c of CATEGORIES) assert.ok(Array.isArray(committed.unresolved[c]));
  assert.deepEqual(summary.totals, committed.totals);
  assert.deepEqual(summary.coverage, committed.coverage);
});

test('a hand edit that removes a writer and fixes every count is refused by the content hash', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'media-writer-catalog-tamper-'));
  try {
    for (const file of ['catalog.json', 'summary.json', 'README.md']) fs.copyFileSync(path.join(DEFAULT_OUT, file), path.join(dir, file));
    const edited = JSON.parse(fs.readFileSync(path.join(dir, 'catalog.json'), 'utf8'));
    const gone = 'Barkpark.Media.Blobstore.Local.put_file/3';
    const removedSinks = edited.sinks.filter(s => `${s.module}.${s.function}` === gone);
    assert.ok(removedSinks.length, 'fixture writer exists in the committed catalog');
    edited.sinks = edited.sinks.filter(s => !removedSinks.includes(s));
    edited.writerDefinitions = edited.writerDefinitions.filter(w => w.key !== gone);
    edited.writerCallSites = edited.writerCallSites.filter(w => w.callee !== gone && w.caller !== gone);
    Object.assign(edited.totals, {
      sinks: edited.sinks.length, mediaSinks: edited.sinks.filter(x => x.mediaWriter).length,
      writerDefinitions: edited.writerDefinitions.length, directWriterDefinitions: edited.writerDefinitions.filter(w => w.hops === 0).length,
      resolvedTierWriterDefinitions: edited.writerDefinitions.filter(w => w.tier === 'resolved').length,
      writerCallSites: edited.writerCallSites.length,
      resolvedTierWriterCallSites: edited.writerCallSites.filter(w => w.edge === 'resolved' && w.calleeTier === 'resolved').length,
    });
    assert.ok(checkCatalog(edited), 'counts alone accept the edit');
    fs.writeFileSync(path.join(dir, 'catalog.json'), serialise(edited) + '\n');
    const summary = JSON.parse(fs.readFileSync(path.join(dir, 'summary.json'), 'utf8'));
    summary.totals = edited.totals;
    fs.writeFileSync(path.join(dir, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
    assert.throws(() => checkArtefacts(dir), /content hash/);
    summary.contentHash = contentHash(edited);
    fs.writeFileSync(path.join(dir, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
    assert.throws(() => checkArtefacts(dir), /README.md does not name the catalog content hash/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('IO writes, archive, dets and HTTP clients are sinks; only literal safe destinations are suppressed', () => {
  assert.equal(sinkOf('IO', 'binwrite', 2, { as: [v('device'), v('data')] }).writer, 'device-dependent');
  assert.equal(sinkOf('IO', 'binwrite', 2, { as: [atom('stdio'), v('data')] }), null);
  assert.equal(sinkOf('IO', 'write', 2, { p: true, as: [atom('stdio')] }).writer, 'device-dependent', 'device |> IO.write(:stdio) writes "stdio" to device');
  assert.equal(sinkOf('IO', 'write', 1, { p: true, as: [] }), null, 'IO.write/1 is standard output');
  assert.equal(sinkOf('IO', 'binwrite', 2, { k: 'capture', a: 2 }).writer, 'device-dependent', '&IO.binwrite/2: arguments unknown, not absent');
  assert.equal(sinkOf('IO', 'write', 1, { k: 'capture', a: 1 }), null, '&IO.write/1 is standard output');
  assert.equal(sinkOf('File', 'open', 2, { k: 'capture', a: 2 }).writer, 'mode-dependent');
  assert.equal(sinkOf(':erl_tar', 'open', 2, { k: 'capture', a: 2 }).writer, 'mode-dependent');
  assert.equal(sinkOf(':zip', 'extract', 2, { k: 'capture', a: 2 }).writer, 'destination-dependent');
  assert.equal(sinkOf('File', 'stream!', 1, { k: 'capture', a: 1 }).writer, 'mode-dependent');
  assert.equal(sinkOf('File', 'open', 2, { as: [v('p'), list(['binary', 'read_write'])] }).writer, 'yes');
  assert.equal(sinkOf('File', 'open', 2, { as: [v('p'), list(['read', 'binary'])] }), null);
  assert.equal(sinkOf('File', 'open', 2, { as: [v('p'), v('modes')] }).writer, 'mode-dependent');
  assert.equal(sinkOf('File', 'open', 1, { as: [v('p')] }), null);
  assert.equal(sinkOf('File', 'stream!', 1, { wt: true, as: [v('p')] }).writer, 'yes');
  assert.equal(sinkOf('File', 'stream!', 2, { rd: true, as: [v('p'), v('size')] }).writer, 'mode-dependent', 'a runtime argument may be modes');
  assert.equal(sinkOf(':erl_tar', 'add', 4).writer, 'yes');
  assert.equal(sinkOf(':erl_tar', 'table', 1), null);
  assert.equal(sinkOf(':erl_tar', 'extract', 2, { as: [v('t'), list(['memory'])] }).writer, 'in-memory');
  assert.equal(sinkOf(':erl_tar', 'extract', 2, { as: [v('t'), list(['memory'], ['cwd'])] }).writer, 'yes');
  assert.equal(sinkOf(':zip', 'extract', 2, { as: [v('z'), list(['memory'])] }).writer, 'in-memory');
  assert.equal(sinkOf(':zip', 'extract', 2, { as: [v('z'), { t: 'call', name: 'if', argc: 2 }] }).writer, 'destination-dependent', 'conditional options are runtime');
  assert.equal(sinkOf(':zip', 'extract', 2, { as: [v('z'), list(['memory'], [], true)] }).writer, 'destination-dependent', 'a list with runtime elements is runtime');
  assert.equal(sinkOf(':zip', 'extract', 1, { as: [v('z')] }).writer, 'yes');
  assert.equal(sinkOf(':zip', 'zip_get', 1, { as: [v('h')] }).writer, 'destination-dependent');
  for (const name of ['insert', 'update_counter', 'delete', 'delete_object', 'match_delete', 'insert_new', 'delete_all_objects', 'close']) {
    assert.equal(sinkOf(':dets', name, 2).writer, 'yes', ':dets.' + name);
  }
  assert.equal(sinkOf(':httpc', 'request', 4).category, 'network');
  assert.equal(sinkOf('Mint.HTTP', 'request', 5).category, 'network');
});
