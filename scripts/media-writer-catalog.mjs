#!/usr/bin/env node
// Media writer catalog for Barkpark source (issue #204).
//
//   node scripts/media-writer-catalog.mjs generate --barkpark <checkout> [--elixir <bin>] [--out <dir>]
//   node scripts/media-writer-catalog.mjs check [<dir>]
//
// `generate` lists the checkout's api/lib and cloud/lib Elixir sources with Git, parses
// them as data with scripts/media-writer-catalog/extract.exs (never compiled or
// evaluated) and resolves the raw syntax here. `check` needs no Elixir or Barkpark
// checkout: it re-validates the committed catalog's internal consistency and that it
// was produced by the current extractor and resolver. See
// docs/cycles/evidence/media-writer-catalog-01/README.md for method and limits.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repositoryRoot = path.resolve(here, '..');
export const EXTRACTOR = path.join(here, 'media-writer-catalog', 'extract.exs');
export const DEFAULT_OUT = path.join(repositoryRoot, 'docs', 'cycles', 'evidence', 'media-writer-catalog-01');
export const SOURCE_GLOBS = ['api/lib/*.ex', 'api/lib/*.exs', 'cloud/lib/*.ex', 'cloud/lib/*.exs'];
export const SCHEMA = 'barkdown.media-writer-catalog.v1';

// The five coverage categories #81 left unresolved, plus macro-injected code, which
// this catalog names separately instead of folding into "aliases".
export const CATEGORIES = ['pipeline-arity', 'field-access', 'aliases', 'dynamic-dispatch', 'native-effects', 'macro-injected'];

// ---------------------------------------------------------------------------
// Sink table: the external APIs that can physically change bytes. Anything not
// listed here is assumed not to write; that assumption is stated in the limits.

const FILE_WRITE = new Set(['write', 'write!', 'cp', 'cp!', 'cp_r', 'cp_r!', 'rename', 'rename!', 'rm', 'rm!', 'rm_rf', 'rm_rf!',
  'rmdir', 'rmdir!', 'mkdir', 'mkdir!', 'mkdir_p', 'mkdir_p!', 'touch', 'touch!', 'ln', 'ln!', 'ln_s', 'ln_s!', 'chmod', 'chmod!',
  'chown', 'chown!', 'chgrp', 'chgrp!', 'copy', 'copy!', 'write_stat', 'write_stat!']);
const FILE_MODE = new Set(['open', 'open!', 'stream!']);
const ERL_FILE_WRITE = new Set(['write_file', 'write', 'rename', 'delete', 'del_dir', 'del_dir_r', 'make_dir', 'make_link',
  'make_symlink', 'copy', 'write_file_info', 'change_mode', 'change_owner', 'truncate', 'pwrite', 'sync', 'datasync']);
const ERL_FILE_MODE = new Set(['open']);
const HTTP = new Set(['request', 'request!', 'put', 'put!', 'delete', 'delete!', 'post', 'post!', 'patch', 'patch!', 'run', 'run!']);

const WRITE_MODES = ['write', 'append', 'exclusive', 'read_write'];
const STD_DEVICES = ['stdio', 'standard_io', 'stderr', 'standard_error'];
// Writer values that make a media-scoped sink a writer. Only `in-memory` sinks
// (a literal in-memory destination at the call site) are listed without seeding
// writers. A sink is suppressed entirely only when the call site proves it safe:
// a literal read mode, a stream consumed as a source, or a literal standard device.
export const WRITER_VALUES = new Set(['yes', 'native-unknown', 'method-dependent', 'destination-dependent', 'device-dependent', 'mode-dependent']);

const ZIP_WRITE = { create: 2, zip: 2, extract: 1, unzip: 1 }; // name -> options position (absent = disk)
const TAR_WRITE = new Set(['create', 'add', 'close', 'init']);

// Effective arguments: a piped value becomes argument 0 and is never a literal.
// A capture (&Mod.fun/n) has n arguments that are all unknown, never absent.
export function effectiveArgs(site) {
  if (site.k === 'capture') return Array.from({ length: site.a ?? 0 }, () => ({ t: 'unknown' }));
  const explicit = site.as ?? [];
  return site.p ? [{ t: 'piped' }, ...explicit] : explicit;
}
const isLiteralList = shape => shape?.t === 'list' && !shape.dyn;
const literalMemory = shape => isLiteralList(shape) && shape.atoms.includes('memory') && !shape.keys.includes('cwd');

// Mode argument: absent or a literal list/atom without write modes is a read.
function modeOf(shape) {
  if (shape === undefined) return 'read';
  if (isLiteralList(shape)) return WRITE_MODES.some(m => shape.atoms.includes(m)) ? 'yes' : 'read';
  if (shape.t === 'atom') return WRITE_MODES.includes(shape.v) ? 'yes' : 'read';
  return 'mode-dependent';
}

export function sinkOf(module, name, arity, site = {}) {
  const args = effectiveArgs(site);
  const file = writer => (writer === 'read' ? null : { category: 'filesystem', writer });
  if (module === 'File') {
    if (FILE_WRITE.has(name)) return file('yes');
    if (name === 'stream!') {
      // File.stream!(path, line_or_bytes, modes) or the older (path, modes, line_or_bytes).
      const rest = args.slice(1);
      if (site.wt || rest.some(a => isLiteralList(a) && WRITE_MODES.some(m => a.atoms.includes(m)))) return file('yes');
      const literalOnly = rest.every(a => isLiteralList(a) || ['number', 'atom', 'string'].includes(a.t));
      return file(site.rd && literalOnly ? 'read' : 'mode-dependent');
    }
    if (FILE_MODE.has(name)) return file(modeOf(args[1]));
    return null;
  }
  if (module === ':zip') {
    if (name in ZIP_WRITE) {
      const options = args[ZIP_WRITE[name]];
      return file(options === undefined ? 'yes' : literalMemory(options) ? 'in-memory' : isLiteralList(options) ? 'yes' : 'destination-dependent');
    }
    if (name === 'zip_get') return file('destination-dependent'); // disk unless the handle was opened with :memory
    return null;
  }
  if (module === ':erl_tar') {
    if (TAR_WRITE.has(name)) return file('yes');
    if (name === 'extract') {
      const options = args[1];
      return file(options === undefined ? 'yes' : literalMemory(options) ? 'in-memory' : isLiteralList(options) ? 'yes' : 'destination-dependent');
    }
    if (name === 'open') return file(modeOf(args[1]));
    return null;
  }
  if (module === ':dets') {
    return ['open_file', 'insert', 'insert_new', 'delete', 'delete_object', 'delete_all_objects', 'match_delete', 'select_delete',
      'update_counter', 'update_element', 'init_table', 'from_ets', 'sync', 'close'].includes(name) ? file('yes') : null;
  }
  if (module === ':file' || module === ':prim_file') {
    if (ERL_FILE_WRITE.has(name)) return file('yes');
    if (ERL_FILE_MODE.has(name)) return file(modeOf(args[1]));
    return null;
  }
  if (module === 'IO' && ['binwrite', 'write'].includes(name)) {
    if (args.length < 2) return null; // IO.write/1 writes to standard output
    const device = args[0];
    if (device?.t === 'atom' && STD_DEVICES.includes(device.v)) return null;
    return file('device-dependent');
  }
  if ((module === 'System' && ['cmd', 'shell'].includes(name)) || (module === 'Port' && name === 'open')
    || (module === ':os' && name === 'cmd') || (module === ':erlang' && name === 'open_port')
    || module === 'MuonTrap' || module === 'Exile' || module === 'ExPTY' || module.startsWith('ExPTY.')) {
    return { category: 'process', writer: 'native-unknown' };
  }
  if (module.startsWith('Vix.') || module === 'Image' || module.startsWith('Image.')) {
    if (name === 'write_to_file' || (/save$/.test(name) && !/buffer|stream/.test(name))) return { category: 'nif', writer: 'yes' };
    if ((module === 'Image' && ['write', 'write!'].includes(name))) {
      const target = effectiveArgs(site)[1];
      return { category: 'nif', writer: target?.t === 'atom' && target.v === 'memory' ? 'in-memory' : 'destination-dependent' };
    }
    return { category: 'nif', writer: 'in-memory' };
  }
  if (module === 'Req' && HTTP.has(name)) return { category: 'network', writer: 'method-dependent' };
  if ((module === ':httpc' && name === 'request') || (/^Mint\.HTTP[12]?$/.test(module) && name === 'request')) return { category: 'network', writer: 'method-dependent' };
  return null;
}

// Media scope is a rule over module names and source paths, not a judgement per site.
export function isMediaModule(module, file) {
  if (/(^|\/)media(\/|_|\.ex$)|\/media_/.test(file ?? '')) return true;
  return /(^|\.)(Media\w*|Renditions?|Blobstore|ImageBackend)(\.|$)/.test(module ?? '');
}

// ---------------------------------------------------------------------------

const PUBLIC = new Set(['def', 'defmacro', 'defdelegate', 'defguard']);
const MESSAGE_SERVERS = { GenServer: { call: 'handle_call/3', cast: 'handle_cast/2' } };

function byPosition(a, b) {
  return a.file < b.file ? -1 : a.file > b.file ? 1 : (a.line - b.line) || ((a.col ?? 0) - (b.col ?? 0));
}

function formText(form) {
  if (!form) return '<none>';
  switch (form.t) {
    case 'alias': return (form.base ? [form.base, ...form.segs] : form.segs).join('.');
    case 'atom': return ':' + form.v;
    case 'attr': return '@' + form.name;
    case 'var': return form.name;
    case 'call': return `${form.name}(…${form.argc})`;
    case 'rcall': return `${formText(form.recv)}.${form.name}(…${form.argc})`;
    default: return form.src ?? '<expr>';
  }
}

export function resolveCatalog(raw, source = {}) {
  const kernel = new Set([...(raw.kernel_functions ?? []), ...(raw.special_forms ?? [])]);
  const files = [...raw.files].sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));

  // ---- indexes -------------------------------------------------------------
  const modules = new Map(); // name -> {file, scope, line}
  const defs = new Map(); // module -> [def]
  const fileCtx = new Map(); // file -> {scopes, aliasesByScope, importsByScope, attrs}
  for (const f of files) {
    if (f.parse !== 'ok') continue;
    const ctx = { file: f.file, scopes: new Map(), aliasesByScope: new Map(), importsByScope: new Map(), attrs: f.attrs ?? [] };
    for (const s of f.scopes) ctx.scopes.set(s.id, s);
    for (const a of f.aliases) (ctx.aliasesByScope.get(a.scope) ?? ctx.aliasesByScope.set(a.scope, []).get(a.scope)).push(a);
    for (const i of f.imports) (ctx.importsByScope.get(i.scope) ?? ctx.importsByScope.set(i.scope, []).get(i.scope)).push(i);
    fileCtx.set(f.file, ctx);
    for (const m of f.modules) if (!modules.has(m.name)) modules.set(m.name, { file: f.file, scope: m.scope, line: m.line, kind: m.kind });
    for (const d of f.defs) {
      if (!d.module) continue;
      (defs.get(d.module) ?? defs.set(d.module, []).get(d.module)).push({ ...d, file: f.file });
    }
  }

  const chain = (ctx, scopeId) => {
    const out = [];
    for (let id = scopeId; id; id = ctx.scopes.get(id)?.parent) out.push(id);
    out.push(null);
    return out;
  };
  const scopeModule = (ctx, scopeId) => (scopeId ? ctx.scopes.get(scopeId)?.module ?? null : null);

  // Aliases injected by `use` (filled below) behave like declarations at the use line.
  const injectedAliases = new Map(); // file|scope -> [{as, module, line}]
  const injectedImports = new Map(); // file|scope -> [{module, only, line}]

  function resolveForm(ctx, scopeId, line, form, depth = 0) {
    if (!form || depth > 20) return { module: null, via: 'unresolved', reason: 'alias resolution depth' };
    if (form.t === 'atom') return { module: ':' + form.v, via: 'erlang-atom' };
    if (form.t !== 'alias') return { module: null, via: 'dynamic' };
    if (form.absolute) return { module: form.segs.join('.'), via: 'literal' };
    if (form.base === '__MODULE__') {
      const current = scopeModule(ctx, scopeId);
      if (!current) return { module: null, via: 'unresolved', reason: '__MODULE__ outside a module' };
      return { module: [current, ...form.segs].join('.'), via: '__MODULE__' };
    }
    const [first, ...rest] = form.segs;
    for (const id of chain(ctx, scopeId)) {
      const injected = (injectedAliases.get(ctx.file + '|' + id) ?? []).filter(a => a.as === first && a.line <= line);
      const declared = (ctx.aliasesByScope.get(id) ?? []).filter(a => a.as === first && !a.q && a.line <= line);
      const candidates = [...declared.map(a => ({ a, line: a.line })), ...injected.map(a => ({ injected: a, line: a.line }))]
        .sort((x, y) => y.line - x.line);
      if (!candidates.length) continue;
      const hit = candidates[0];
      if (hit.injected) return { module: [hit.injected.module, ...rest].join('.'), via: 'use-injected-alias' };
      const target = hit.a.implicit
        ? { module: hit.a.target.segs.join('.'), via: 'literal' }
        : resolveForm(ctx, hit.a.scope, hit.a.line - 0.5, hit.a.target, depth + 1);
      if (!target.module) return { module: null, via: 'unresolved', reason: 'alias target is not a literal module' };
      return { module: [target.module, ...rest].join('.'), via: hit.a.implicit ? 'implicit-nested' : 'alias' };
    }
    return { module: form.segs.join('.'), via: 'literal' };
  }

  function findDef(module, name, arity, publicOnly) {
    for (const d of defs.get(module) ?? []) {
      if (d.name === name && d.min <= arity && arity <= d.max && (!publicOnly || PUBLIC.has(d.kind))) return d;
    }
    return null;
  }
  const defKey = d => `${d.module}.${d.name}/${d.max}`;

  // ---- `use` injection, behaviours, attributes ------------------------------
  const behaviours = new Map(); // behaviour module -> Set(implementor)
  const callbacks = new Map(); // behaviour module -> Set(name/arity)
  const usesOf = new Map(); // module -> Set(used module)
  const attrValues = new Map(); // module -> [{name, line, module}]
  let useTotal = 0; let useInjected = 0; let useExternal = 0; const useUnresolved = [];

  for (const f of files) {
    const ctx = fileCtx.get(f.file);
    if (!ctx) continue;
    for (const a of f.attrs ?? []) {
      if (!a.module) continue;
      const scope = modules.get(a.module)?.scope ?? null;
      if (a.name === 'callback' && a.callback) {
        (callbacks.get(a.module) ?? callbacks.set(a.module, new Set()).get(a.module)).add(a.callback);
      } else if (a.value) {
        const resolved = resolveForm(ctx, scope, a.line, a.value);
        if (a.name === 'behaviour' && resolved.module) {
          (behaviours.get(resolved.module) ?? behaviours.set(resolved.module, new Set()).get(resolved.module)).add(a.module);
        }
        if (resolved.module) (attrValues.get(a.module) ?? attrValues.set(a.module, []).get(a.module)).push({ name: a.name, line: a.line, module: resolved.module });
      }
    }
  }

  // Quoted imports/aliases a project module hands to `use` callers: the selected
  // def's quote plus 0-arity local helpers it unquotes, a few levels deep.
  function quotedInjection(module, entryName, entryArity, seen = new Set(), depth = 0) {
    const out = { imports: [], aliases: [] };
    const d = findDef(module, entryName, entryArity, false);
    if (!d || depth > 4 || seen.has(defKey(d))) return out;
    seen.add(defKey(d));
    const ctx = fileCtx.get(d.file);
    const fileRaw = files.find(x => x.file === d.file);
    for (const i of fileRaw.imports) {
      if (i.scope !== d.scope || !i.q || i.kind === 'use') continue;
      const r = resolveForm(ctx, d.scope, i.line, i.target);
      if (r.module && i.kind === 'import') out.imports.push({ module: r.module, only: i.only });
    }
    for (const a of fileRaw.aliases) {
      if (a.scope !== d.scope || !a.q || !a.as) continue;
      const r = resolveForm(ctx, d.scope, a.line - 0.5, a.target);
      if (r.module) out.aliases.push({ as: a.as, module: r.module });
    }
    for (const s of fileRaw.sites) {
      if (s.s !== d.scope || s.k !== 'local' || s.a !== 0) continue;
      const nested = quotedInjection(module, s.n, 0, seen, depth + 1);
      out.imports.push(...nested.imports); out.aliases.push(...nested.aliases);
    }
    return out;
  }

  for (const f of files) {
    const ctx = fileCtx.get(f.file);
    if (!ctx) continue;
    for (const i of f.imports) {
      if (i.kind !== 'use' || i.q) continue;
      useTotal += 1;
      const user = scopeModule(ctx, i.scope);
      const r = resolveForm(ctx, i.scope, i.line, i.target);
      if (!r.module) { useUnresolved.push({ file: f.file, line: i.line, module: user, form: formText(i.target), reason: 'use target is not a literal module' }); continue; }
      if (user) (usesOf.get(user) ?? usesOf.set(user, new Set()).get(user)).add(r.module);
      if (!modules.has(r.module)) { useExternal += 1; continue; }
      const injection = i.arg ? quotedInjection(r.module, i.arg, 0) : quotedInjection(r.module, '__using__', 1);
      if (!injection.imports.length && !injection.aliases.length) {
        useUnresolved.push({ file: f.file, line: i.line, module: user, form: formText(i.target) + (i.arg ? ', :' + i.arg : ''),
          reason: 'project __using__ injects no literal import/alias this resolver can follow' });
        continue;
      }
      useInjected += 1;
      const key = f.file + '|' + i.scope;
      for (const a of injection.aliases) (injectedAliases.get(key) ?? injectedAliases.set(key, []).get(key)).push({ ...a, line: i.line });
      for (const m of injection.imports) (injectedImports.get(key) ?? injectedImports.set(key, []).get(key)).push({ ...m, line: i.line });
    }
  }

  // Ecto.Repo modules write database rows, not media bytes; their functions are macro-generated.
  const ectoRepos = new Set([...usesOf].filter(([, used]) => used.has('Ecto.Repo')).map(([m]) => m));
  const obanWorkers = new Set([...usesOf].filter(([, used]) => used.has('Oban.Worker')).map(([m]) => m));

  // ---- alias declaration coverage ------------------------------------------
  const aliasCoverage = { declarations: 0, implicitNested: 0, resolved: 0, quoted: 0, unresolved: [] };
  for (const f of files) {
    const ctx = fileCtx.get(f.file);
    if (!ctx) continue;
    for (const a of f.aliases) {
      if (a.implicit) { aliasCoverage.implicitNested += 1; continue; }
      aliasCoverage.declarations += 1;
      if (a.q) { aliasCoverage.quoted += 1; continue; }
      const r = resolveForm(ctx, a.scope, a.line - 0.5, a.target);
      if (r.module && a.as) aliasCoverage.resolved += 1;
      else aliasCoverage.unresolved.push({ file: f.file, line: a.line, module: scopeModule(ctx, a.scope), form: formText(a.target), reason: r.reason ?? 'alias target or name is not literal' });
    }
  }

  // ---- site resolution -------------------------------------------------------
  const edges = []; // {from, to, site}
  const sinks = [];
  const pending = []; // unresolved sites, finalised once writers are known
  const counts = {
    syntaxSites: 0, remote: 0, local: 0, captures: 0, funCalls: 0,
    piped: 0, pipedArityAdjusted: 0, pipedChangedMatch: 0,
    noParens: 0, noParensAliasCalls: 0, fieldAccess: 0,
    aliasReceivers: { literal: 0, alias: 0, '__MODULE__': 0, 'implicit-nested': 0, 'use-injected-alias': 0, 'erlang-atom': 0 },
    dynamicResolved: { 'module-attribute': 0, 'literal-apply': 0, 'message-to-literal-server': 0, 'oban-job': 0 },
    localResolved: { 'same-module': 0, import: 0, 'use-injected-import': 0, kernel: 0 },
    projectRemote: 0, projectRemoteUnmatched: 0, externalRemote: 0, ectoRepoCalls: 0,
  };
  const macroUnmatched = []; // project-module remote calls with no source def (macro-generated)
  const localUnresolved = [];

  const callerOf = (site, file) => (site.m ? `${site.m}.${site.f ?? '<module-body>'}` : `${file}:<top-level>`);

  for (const f of files) {
    const ctx = fileCtx.get(f.file);
    if (!ctx) continue;
    for (const s of f.sites) {
      counts.syntaxSites += 1;
      const arity = s.a + (s.p ? 1 : 0);
      const where = { file: f.file, line: s.l, col: s.c, module: s.m, function: s.f, quoted: s.q || undefined };
      const from = callerOf(s, f.file);
      if (s.p) { counts.piped += 1; if (s.k !== 'pipe-target') counts.pipedArityAdjusted += 1; }

      const linkTo = (module, name, ar, via, publicOnly = true) => {
        const target = findDef(module, name, ar, publicOnly);
        if (target) {
          if (s.p) {
            const explicit = findDef(module, name, s.a, publicOnly);
            if (!explicit || defKey(explicit) !== defKey(target)) counts.pipedChangedMatch += 1;
          }
          edges.push({ from, to: defKey(target), site: { ...where, target: `${module}.${name}/${ar}`, via } });
        }
        return target;
      };

      const remoteTo = (module, via) => {
        const sink = sinkOf(module, s.n, arity, s);
        if (sink) {
          sinks.push({ ...where, target: `${module}.${s.n}/${arity}`, ...sink, argCalls: s.ac ?? [] });
          return;
        }
        if (modules.has(module)) {
          counts.projectRemote += 1;
          if (ectoRepos.has(module)) { counts.ectoRepoCalls += 1; return; }
          if (linkTo(module, s.n, arity, via)) return;
          if (obanWorkers.has(module) && s.n === 'new') {
            counts.dynamicResolved['oban-job'] += 1;
            linkTo(module, 'perform', 1, 'oban-job', true);
            return;
          }
          counts.projectRemoteUnmatched += 1;
          macroUnmatched.push({ ...where, category: 'macro-injected', kind: 'project-remote', form: `${module}.${s.n}/${arity}`, name: s.n, arity,
            reason: 'project module has no source definition with this name/arity (macro-generated, e.g. by use/defstruct/schema)' });
          return;
        }
        counts.externalRemote += 1;
        const server = MESSAGE_SERVERS[module]?.[s.n];
        if (server && s.a0) {
          const target = resolveForm(ctx, s.s, s.l, s.a0);
          if (target.module && modules.has(target.module)) {
            counts.dynamicResolved['message-to-literal-server'] += 1;
            const [hn, ha] = server.split('/');
            linkTo(target.module, hn, Number(ha), 'message', false);
          } else {
            pending.push({ ...where, category: 'dynamic-dispatch', kind: 'message', form: `${module}.${s.n}(${formText(s.a0)}, …)`,
              name: server.split('/')[0], arity: Number(server.split('/')[1]), reason: 'message sent to a server that is not a literal module' });
          }
        }
        if ((module === 'Kernel' || module === ':erlang') && s.n === 'apply') applySite(s, where, ctx, from);
      };

      const applySite = (site, w, c) => {
        const ap = site.apply;
        if (ap?.m && ap.f && ap.n != null) {
          const target = resolveForm(c, site.s, site.l, ap.m);
          if (target.module) {
            counts.dynamicResolved['literal-apply'] += 1;
            if (modules.has(target.module)) linkTo(target.module, ap.f, ap.n, 'literal-apply');
            return;
          }
        }
        pending.push({ ...w, category: 'dynamic-dispatch', kind: 'apply', form: `apply(${ap?.m ? formText(ap.m) : ap?.fun ? formText(ap.fun) : '…'}, ${ap?.f ? ':' + ap.f : '…'}, …)`,
          name: ap?.f ?? null, arity: ap?.n ?? null, reason: 'apply with a non-literal module, function or argument list' });
      };

      if (s.k === 'remote' || s.k === 'capture') {
        counts[s.k === 'remote' ? 'remote' : 'captures'] += 1;
        const r = s.r;
        if (s.np) counts.noParens += 1;
        if (r.t === 'alias' || r.t === 'atom') {
          const res = resolveForm(ctx, s.s, s.l, r);
          if (!res.module) {
            pending.push({ ...where, category: 'aliases', kind: 'receiver', form: `${formText(r)}.${s.n}`, name: s.n, arity, reason: res.reason ?? 'receiver alias not resolvable' });
            continue;
          }
          counts.aliasReceivers[res.via] = (counts.aliasReceivers[res.via] ?? 0) + 1;
          if (s.np) counts.noParensAliasCalls += 1;
          remoteTo(res.module, res.via);
          continue;
        }
        if (s.np && s.a === 0 && !s.p) {
          counts.fieldAccess += 1;
          pending.push({ ...where, category: 'field-access', kind: 'field', form: `${formText(r)}.${s.n}`, name: s.n, arity: 0,
            reason: 'no-parens access on a runtime value: a map field unless the value is a module' , onlyIfWriterName: true });
          continue;
        }
        if (r.t === 'attr' && s.m) {
          const values = (attrValues.get(s.m) ?? []).filter(v => v.name === r.name).sort((a, b) => b.line - a.line);
          const value = values.find(v => v.line <= s.l) ?? values[0];
          if (value) {
            counts.dynamicResolved['module-attribute'] += 1;
            remoteTo(value.module, 'module-attribute');
            continue;
          }
        }
        pending.push({ ...where, from, category: 'dynamic-dispatch', kind: 'receiver', form: `${formText(r)}.${s.n}(…${arity})`, name: s.n, arity,
          reason: r.t === 'attr' ? 'module attribute is not bound to a literal module' : `receiver is a runtime ${r.t === 'var' ? 'variable' : 'expression'}` });
        continue;
      }

      if (s.k === 'local' || s.k === 'local-capture') {
        counts[s.k === 'local' ? 'local' : 'captures'] += 1;
        const name = s.n;
        if (s.m && linkTo(s.m, name, arity, 'same-module', false)) { counts.localResolved['same-module'] += 1; continue; }
        let done = false;
        for (const id of chain(ctx, s.s)) {
          const declared = (ctx.importsByScope.get(id) ?? []).filter(i => i.kind === 'import' && !i.q && i.line <= s.l)
            .map(i => ({ module: resolveForm(ctx, i.scope, i.line, i.target).module, only: i.only, via: 'import' }));
          const injected = (injectedImports.get(f.file + '|' + id) ?? []).filter(i => i.line <= s.l).map(i => ({ ...i, via: 'use-injected-import' }));
          for (const imp of [...declared, ...injected]) {
            if (!imp.module || !modules.has(imp.module)) continue;
            if (Array.isArray(imp.only) && !imp.only.includes(`${name}/${arity}`)) continue;
            if (linkTo(imp.module, name, arity, imp.via)) { counts.localResolved[imp.via] += 1; done = true; break; }
          }
          if (done) break;
        }
        if (done) continue;
        if (name === 'apply' && s.apply) { applySite(s, where, ctx); continue; }
        if (name === 'send' && arity === 2) {
          pending.push({ ...where, category: 'dynamic-dispatch', kind: 'message', form: `send(${formText(s.a0)}, …)`, name: 'handle_info', arity: 2, reason: 'raw message send; receiver process not static' });
          continue;
        }
        if (kernel.has(`${name}/${arity}`)) { counts.localResolved.kernel += 1; continue; }
        localUnresolved.push({ ...where, category: 'macro-injected', kind: 'local', form: `${name}/${arity}`, name, arity,
          reason: 'local call with no definition in its module, its literal imports or followed use injections (external import or macro)' });
        continue;
      }

      if (s.k === 'fun-call') {
        counts.funCalls += 1;
        pending.push({ ...where, category: 'dynamic-dispatch', kind: 'anonymous-function', form: `${formText(s.r)}.(…${arity})`, name: null, arity,
          reason: 'anonymous function value called with .()' });
        continue;
      }
      if (s.k === 'pipe-target') {
        pending.push({ ...where, category: 'pipeline-arity', kind: 'pipe-target', form: formText(s.r), name: null, arity: null,
          reason: 'right-hand side of |> is not a call this resolver can count' });
      }
    }
  }

  // ---- defdelegate edges ------------------------------------------------------
  for (const [module, list] of defs) {
    for (const d of list) {
      if (d.kind !== 'defdelegate' || !d.to) continue;
      const ctx = fileCtx.get(d.file);
      const target = resolveForm(ctx, d.scope, d.line, d.to);
      const callee = target.module && findDef(target.module, d.as ?? d.name, d.max, true);
      if (callee) edges.push({ from: defKey(d), to: defKey(callee), site: { file: d.file, line: d.line, col: 0, module, function: `${d.name}/${d.max}`, target: `${target.module}.${d.as ?? d.name}/${d.max}`, via: 'defdelegate' } });
    }
  }

  // ---- writer reachability ---------------------------------------------------
  const mediaPathHelpers = new Set();
  for (const [module, list] of defs) {
    if (!isMediaModule(module, modules.get(module)?.file)) continue;
    for (const d of list) if (PUBLIC.has(d.kind) && /(path|dir|root)\??$/.test(d.name)) mediaPathHelpers.add(`${module}.${d.name}`);
  }
  const helperShort = new Set([...mediaPathHelpers].map(k => k.split('.').slice(-2).join('.')));
  const callsPathHelper = new Set(edges.filter(e => mediaPathHelpers.has(e.to.slice(0, e.to.lastIndexOf('/')))).map(e => e.from));

  const sinkKey = sink => (sink.module ? `${sink.module}.${sink.function ?? '<module-body>'}` : `${sink.file}:<top-level>`);
  for (const sink of sinks) {
    const viaArgs = (sink.argCalls ?? []).some(c => c.recv && helperShort.has(`${formText(c.recv).split('.').pop()}.${c.name}`));
    sink.mediaScope = isMediaModule(sink.module, sink.file) ? 'media-module'
      : viaArgs ? 'media-path-argument' : callsPathHelper.has(sinkKey(sink)) ? 'media-path-in-function' : 'outside';
    sink.mediaWriter = sink.mediaScope !== 'outside' && WRITER_VALUES.has(sink.writer);
    delete sink.argCalls;
  }

  const implementors = (name, arity) => {
    const out = [];
    for (const [behaviour, cbs] of callbacks) {
      if (!cbs.has(`${name}/${arity}`)) continue;
      for (const impl of behaviours.get(behaviour) ?? []) {
        const d = findDef(impl, name, arity, true);
        if (d) out.push(defKey(d));
      }
    }
    return [...new Set(out)].sort();
  };

  // Behaviour-candidate edges: a runtime receiver calling name/arity that a
  // @callback declares may reach any implementor. Kept separate from resolved edges.
  const candidateEdges = [];
  for (const p of pending) {
    if (p.kind !== 'receiver' || !p.from) continue;
    for (const to of implementors(p.name, p.arity)) {
      candidateEdges.push({ from: p.from, to, site: { file: p.file, line: p.line, col: p.col, module: p.module, function: p.function, target: p.form, via: 'behaviour-candidate' } });
    }
  }

  const reach = edgeList => {
    const found = new Map();
    const reverse = new Map();
    for (const e of edgeList) (reverse.get(e.to) ?? reverse.set(e.to, []).get(e.to)).push(e);
    const queue = [];
    for (const sink of sinks) {
      if (!sink.mediaWriter) continue;
      const key = sinkKey(sink);
      if (!found.has(key)) { found.set(key, { hops: 0, via: `${sink.target} at ${sink.file}:${sink.line}` }); queue.push(key); }
    }
    for (let i = 0; i < queue.length; i += 1) {
      const key = queue[i];
      const { hops } = found.get(key);
      for (const e of reverse.get(key) ?? []) {
        if (found.has(e.from)) continue;
        found.set(e.from, { hops: hops + 1, via: `${e.to} (${e.site.via}) at ${e.site.file}:${e.site.line}` });
        queue.push(e.from);
      }
    }
    return found;
  };
  const resolvedWriters = reach(edges);
  const writers = reach([...edges, ...candidateEdges]);

  const fnOf = k => k.slice(k.lastIndexOf('.', k.lastIndexOf('/')) + 1);
  const writerNames = new Set([...writers.keys()].map(fnOf));
  const writerNameOnly = new Set([...writerNames].map(k => k.split('/')[0]));

  const unresolved = Object.fromEntries(CATEGORIES.map(c => [c, []]));
  const notListed = { 'field-access': 0, 'macro-injected': 0 };
  const finalise = entry => {
    const candidates = entry.name && entry.kind !== 'project-remote' ? implementors(entry.name, entry.arity) : [];
    const candidateWriters = candidates.filter(k => writers.has(k));
    const nameMatch = entry.name != null && (entry.arity == null ? writerNameOnly.has(entry.name) : writerNames.has(`${entry.name}/${entry.arity}`));
    const possiblyWriter = entry.name == null ? 'unknown' : candidateWriters.length ? 'candidate-writer' : nameMatch ? 'name-matches-writer' : 'no-known-writer-match';
    const { onlyIfWriterName, from, ...rest } = entry;
    if ((onlyIfWriterName || entry.category === 'macro-injected') && possiblyWriter === 'no-known-writer-match') {
      notListed[entry.category] += 1;
      return;
    }
    unresolved[entry.category].push({ ...rest, possiblyWriter, ...(candidates.length ? { candidates, candidateWriters } : {}) });
  };
  for (const entry of pending) finalise(entry);
  for (const entry of [...macroUnmatched, ...localUnresolved]) finalise(entry);
  for (const u of aliasCoverage.unresolved) unresolved.aliases.push({ ...u, category: 'aliases', kind: 'declaration', name: null, arity: null, possiblyWriter: 'unknown' });
  for (const u of useUnresolved) unresolved['macro-injected'].push({ ...u, category: 'macro-injected', kind: 'use', name: null, arity: null, possiblyWriter: 'unknown' });
  for (const sink of sinks) {
    if (sink.category === 'filesystem' && sink.writer === 'yes') continue;
    unresolved['native-effects'].push({ file: sink.file, line: sink.line, col: sink.col, module: sink.module, function: sink.function,
      category: 'native-effects', kind: sink.category, form: sink.target, name: null, arity: null,
      possiblyWriter: sink.writer === 'in-memory' ? 'no-known-writer-match' : 'candidate-writer', mediaScope: sink.mediaScope,
      reason: {
        process: 'external process: written paths and completion are decided outside the BEAM',
        nif: sink.writer === 'yes' ? 'native image library writes outside the BEAM; settlement not observable here' : 'native image library call (in-memory by name); effects not inspected',
        network: 'HTTP request: method and remote object-store effect are runtime values; settlement is remote',
        filesystem: {
          'mode-dependent': 'open/stream mode or use is a runtime value at the call site; treated as a writer candidate',
          'destination-dependent': 'archive destination or options are runtime values (or a zip_get handle); treated as a writer candidate',
          'device-dependent': 'IO device is not a literal standard device; treated as a writer candidate',
          'in-memory': 'literal :memory option and no :cwd at the call site; result stays in memory',
        }[sink.writer],
      }[sink.category] });
  }
  for (const c of CATEGORIES) unresolved[c].sort(byPosition);

  // ---- assemble ----------------------------------------------------------------
  const writerCallSites = [...edges, ...candidateEdges].filter(e => writers.has(e.to)).map(e => ({
    ...e.site, caller: e.from, callee: e.to, calleeHops: writers.get(e.to).hops,
    edge: e.site.via === 'behaviour-candidate' ? 'behaviour-candidate' : 'resolved',
    calleeTier: resolvedWriters.has(e.to) ? 'resolved' : 'behaviour-candidate',
    callerMedia: isMediaModule(e.site.module, e.site.file),
  })).sort(byPosition);
  const writerDefinitions = [...writers].map(([key, w]) => {
    const module = key.slice(0, key.lastIndexOf('.', key.lastIndexOf('/')));
    const fn = fnOf(key);
    const d = (defs.get(module) ?? []).find(x => `${x.name}/${x.max}` === fn);
    const tier = resolvedWriters.has(key) ? 'resolved' : 'behaviour-candidate';
    const via = tier === 'resolved' ? resolvedWriters.get(key).via : w.via;
    const hops = tier === 'resolved' ? resolvedWriters.get(key).hops : w.hops;
    return { key, module, function: fn, file: d?.file ?? modules.get(module)?.file ?? null, line: d?.line ?? null, kind: d?.kind ?? null, tier, hops, via };
  }).sort((a, b) => a.hops - b.hops || (a.key < b.key ? -1 : 1));
  sinks.sort(byPosition);

  const parsed = files.filter(f => f.parse === 'ok');
  const totals = {
    files: files.length,
    parseErrors: files.length - parsed.length,
    modules: modules.size,
    definitions: parsed.reduce((n, f) => n + f.defs.length, 0),
    aliasDeclarations: aliasCoverage.declarations,
    syntaxSites: counts.syntaxSites,
    sinks: sinks.length,
    mediaSinks: sinks.filter(x => x.mediaWriter).length,
    writerDefinitions: writerDefinitions.length,
    resolvedTierWriterDefinitions: writerDefinitions.filter(w => w.tier === 'resolved').length,
    behaviourCandidateEdges: candidateEdges.length,
    directWriterDefinitions: writerDefinitions.filter(w => w.hops === 0).length,
    writerCallSites: writerCallSites.length,
    resolvedTierWriterCallSites: writerCallSites.filter(w => w.edge === 'resolved' && w.calleeTier === 'resolved').length,
    resolvedEdges: edges.length,
  };
  const coverage = {
    'pipeline-arity': {
      method: 'Effective arity is the explicit source argument count plus one when the call is the right-hand side of |>.',
      piped: counts.piped, resolved: counts.pipedArityAdjusted, changedDefinitionMatch: counts.pipedChangedMatch,
      unresolved: unresolved['pipeline-arity'].length,
    },
    'field-access': {
      method: 'No-parens dot syntax on an alias is a zero-arity remote call; on a runtime value it is treated as map field access and listed only when its name/0 matches a writer definition.',
      noParens: counts.noParens, aliasZeroArityCalls: counts.noParensAliasCalls, runtimeValueFieldAccess: counts.fieldAccess,
      unresolved: unresolved['field-access'].length, notListedNoWriterMatch: notListed['field-access'],
    },
    aliases: {
      method: 'Lexical alias, alias as:, multi-alias, __MODULE__, implicit nested-module aliases and aliases injected by project use/__using__ quotes are expanded per scope and line.',
      declarations: aliasCoverage.declarations, resolvedDeclarations: aliasCoverage.resolved, quotedDeclarations: aliasCoverage.quoted,
      implicitNested: aliasCoverage.implicitNested, receiverResolution: counts.aliasReceivers,
      unresolved: unresolved.aliases.length,
    },
    'dynamic-dispatch': {
      method: 'Module attributes bound to a literal module, apply/3 with literal module/function/argument list, GenServer.call/cast to a literal module and Oban Worker.new are resolved; every other runtime receiver, apply, anonymous-function call and message send is listed with behaviour candidates where a @callback matches.',
      resolved: counts.dynamicResolved, unresolved: unresolved['dynamic-dispatch'].length,
    },
    'native-effects': {
      method: 'Process, NIF, HTTP and mode/device-dependent file APIs from the sink table are listed; plain File/:file write calls are treated as resolved local filesystem writes.',
      unresolved: unresolved['native-effects'].length,
    },
    'macro-injected': {
      method: 'use of project modules is followed into literal quoted imports/aliases; remote calls to project modules without a source definition and unresolved local calls are listed when their name/arity matches a writer.',
      useDeclarations: useTotal, useInjectionFollowed: useInjected, useExternal: useExternal,
      projectRemoteUnmatched: counts.projectRemoteUnmatched, ectoRepoCallsExcluded: counts.ectoRepoCalls, localResolved: counts.localResolved,
      unresolved: unresolved['macro-injected'].length, notListedNoWriterMatch: notListed['macro-injected'],
    },
  };

  return {
    schema: SCHEMA,
    source,
    fileSet: { rule: 'git ls-files ' + SOURCE_GLOBS.join(' '), files: files.map(f => ({ path: f.file, sha256: f.sha256, bytes: f.bytes, parse: f.parse })) },
    totals,
    coverage,
    limits: LIMITS,
    sinks,
    writerDefinitions,
    writerCallSites,
    unresolved,
  };
}

export const SINK_TABLE = 'File writes; File.open, :file.open and :erl_tar.open unless the mode is a literal read mode; '
  + 'File.stream! unless consumed as a source by Enum/Stream/for with only literal options; :file/:prim_file writes; '
  + ':zip create/zip/extract/unzip/zip_get and :erl_tar create/add/close/init/extract (in memory only with a literal :memory option and no :cwd); '
  + ':dets writes, mutators and close; IO.binwrite/IO.write unless the device is a literal standard device; '
  + 'System.cmd/System.shell/Port.open/:os.cmd/:erlang.open_port/MuonTrap/Exile/ExPTY processes; Vix/Image NIFs; '
  + 'and HTTP via Req (request/put/delete/post/patch/run and bang forms), :httpc.request and Mint.HTTP.request';

export const LIMITS = [
  'Static syntax only: no Barkpark code was compiled, evaluated or run, so nothing here proves a call executes, in what order, or that a write settles.',
  'File set is api/lib and cloud/lib at the pinned commit. Tests, priv (migrations, seeds), config, mix tasks outside lib, scripts, Go/JS code and dependencies are not inspected.',
  `Dependency functions are assumed not to write unless they are in the sink table: ${SINK_TABLE}.`,
  'Media scope is a module-name/path rule plus direct use of a media path helper in a sink argument. A sink outside that rule is listed but not treated as a media writer, even if a runtime path points into the media tree.',
  'Alias scopes are tracked per module and per def; aliases declared inside nested blocks (if/case/fn) are treated as def-wide.',
  'Writer reachability follows resolved edges plus behaviour-candidate edges (runtime receivers whose name/arity matches a @callback; tier behaviour-candidate). Other unresolved sites marked candidate-writer or name-matches-writer can add callers that are not in writerDefinitions.',
  'Calls into Ecto.Repo modules are database row writes and are counted, not cataloged: media row state is outside this file-writer catalog.',
  'Macro-generated functions, behaviour callbacks invoked by frameworks (Phoenix, Plug, Oban, GenServer), and code injected by external use/import are not expanded.',
  'Not listed is not the same as not a writer: field-access and macro-injected sites are counted and listed only when their name/arity matches a known writer; all dynamic-dispatch, alias and native-effect gaps are listed in full.',
];

// ---------------------------------------------------------------------------
// Consistency check for the committed artefact (cheap, no Elixir).

export function toolFingerprint() {
  const hash = createHash('sha256');
  for (const file of [EXTRACTOR, path.join(here, 'media-writer-catalog', 'selftest.ex'), fileURLToPath(import.meta.url)]) hash.update(fs.readFileSync(file).toString('utf8').replace(/\r\n/g, '\n'));
  return hash.digest('hex');
}

// Hash over every catalog entry (not only counts). Stored in summary.json and the
// README; a partial hand edit of catalog.json no longer passes `check`.
export function contentHash(catalog) {
  return createHash('sha256').update(serialise(JSON.parse(JSON.stringify(catalog)))).digest('hex');
}

// Consistency of the committed artefacts. This is NOT proof the catalog is a
// correct reading of Barkpark: only regenerating at the pinned SHA proves that.
export function checkArtefacts(dir = DEFAULT_OUT, options = {}) {
  const catalog = JSON.parse(fs.readFileSync(path.join(dir, 'catalog.json'), 'utf8'));
  const summary = JSON.parse(fs.readFileSync(path.join(dir, 'summary.json'), 'utf8'));
  const readme = fs.readFileSync(path.join(dir, 'README.md'), 'utf8');
  checkCatalog(catalog, options);
  const fail = message => { throw new Error('Media writer catalog: ' + message); };
  if (JSON.stringify(summary.totals) !== JSON.stringify(catalog.totals) || JSON.stringify(summary.coverage) !== JSON.stringify(catalog.coverage)) {
    fail('summary.json does not match catalog.json');
  }
  const hash = contentHash(catalog);
  if (summary.contentHash !== hash) fail('catalog.json entries do not match the content hash in summary.json; regenerate instead of editing');
  if (!readme.includes(hash)) fail('README.md does not name the catalog content hash ' + hash);
  if (!readme.includes(catalog.source.barkparkSha)) fail('README.md does not name the pinned Barkpark SHA');
  return { catalog, summary, hash };
}

export function checkCatalog(catalog, { fingerprint = toolFingerprint() } = {}) {
  const fail = message => { throw new Error('Media writer catalog: ' + message); };
  if (catalog.schema !== SCHEMA) fail('unknown schema');
  const s = catalog.source ?? {};
  if (!/^[0-9a-f]{40}$/.test(s.barkparkSha ?? '')) fail('missing pinned Barkpark SHA');
  if (s.tool !== fingerprint) fail('generated by a different extractor/resolver; regenerate with the pinned Barkpark SHA');
  const t = catalog.totals;
  if (t.files !== catalog.fileSet.files.length) fail('file count mismatch');
  if (t.parseErrors !== catalog.fileSet.files.filter(f => f.parse !== 'ok').length) fail('parse error count mismatch');
  if (t.sinks !== catalog.sinks.length) fail('sink count mismatch');
  if (t.mediaSinks !== catalog.sinks.filter(x => x.mediaWriter).length) fail('media sink count mismatch');
  if (t.writerDefinitions !== catalog.writerDefinitions.length) fail('writer definition count mismatch');
  if (t.directWriterDefinitions !== catalog.writerDefinitions.filter(w => w.hops === 0).length) fail('direct writer count mismatch');
  if (t.writerCallSites !== catalog.writerCallSites.length) fail('writer call site count mismatch');
  for (const c of CATEGORIES) {
    const list = catalog.unresolved[c];
    if (!Array.isArray(list)) fail('missing unresolved category ' + c);
    if (catalog.coverage[c]?.unresolved !== list.length) fail('unresolved count mismatch for ' + c);
    for (const u of list) {
      if (!u.file || !Number.isInteger(u.line) || !u.reason || u.category !== c || !u.possiblyWriter) fail(`incomplete unresolved entry in ${c}: ${JSON.stringify(u).slice(0, 160)}`);
    }
  }
  for (const w of catalog.writerCallSites) if (!w.file || !Number.isInteger(w.line) || !w.callee) fail('incomplete writer call site');
  const keys = new Set(catalog.writerDefinitions.map(w => w.key));
  for (const w of catalog.writerCallSites) if (!keys.has(w.callee)) fail('writer call site to a non-writer ' + w.callee);
  if (!catalog.limits?.length) fail('missing stated limits');
  return true;
}

// ---------------------------------------------------------------------------

function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).trim();
}

// Runs the extractor on a small checked-in source before every generation and
// asserts the resolved facts, so a parser or walker regression stops the run.
export function extractorSelfTest(elixir, work) {
  const listFile = path.join(work, 'selftest.txt');
  const rawFile = path.join(work, 'selftest.json');
  fs.writeFileSync(listFile, 'selftest.ex\n');
  execFileSync(elixir, [EXTRACTOR, path.dirname(EXTRACTOR), listFile, rawFile], { stdio: ['ignore', 'inherit', 'inherit'] });
  const raw = JSON.parse(fs.readFileSync(rawFile, 'utf8'));
  const c = resolveCatalog(raw, {});
  const edge = fn => c.writerCallSites.filter(s => s.function === fn).map(s => s.callee);
  const expect = (ok, message) => { if (!ok) throw new Error('Extractor self-test: ' + message); };
  expect(raw.files[0].parse === 'ok', 'fixture did not parse');
  expect(c.totals.modules === 4, 'nested and sibling modules not found');
  expect(edge('finish/1').includes('SelfTest.Media.Renditions.promote/3'), 'multi-alias + pipe arity did not resolve');
  expect(edge('pinned/1').includes('SelfTest.Media.Blobstore.Local.put/1'), 'module attribute dispatch did not resolve');
  expect(edge('literal/1').includes('SelfTest.Media.Renditions.promote/3'), 'literal apply/3 did not resolve');
  expect(edge('explicit/1').includes('SelfTest.Media.Renditions.promote/3'), 'Elixir.-prefixed alias did not resolve');
  expect(edge('go/1').includes('SelfTest.Media.Renditions.promote/3'), 'alias did not reach the nested module');
  expect(c.unresolved['dynamic-dispatch'].some(u => u.function === 'dynamic/2' && u.name === 'put'), 'runtime receiver not listed');
  expect(c.coverage['field-access'].runtimeValueFieldAccess === 1, 'field access not separated from calls');
  expect(c.coverage['field-access'].notListedNoWriterMatch === 1, 'field access with no writer/0 match was listed');
  expect(c.sinks.some(s => s.function === 'journal/1' && s.writer === 'yes'), 'File.open :append not a write');
  expect(c.sinks.some(s => s.function === 'capture/0' && s.target === 'File.rm/1'), 'remote capture not a sink');
  expect(c.sinks.some(s => s.function === 'collect/2' && s.target === 'File.stream!/1' && s.writer === 'yes'), 'File.stream! as an into target not a write');
  expect(c.sinks.some(s => s.function === 'tarball/2' && s.target === ':erl_tar.create/3' && s.writer === 'yes'), ':erl_tar.create not a write');
  expect(c.sinks.some(s => s.function === 'wide/1' && s.writer === 'yes'), 'write mode lost from a long option list');
  const sinkFor = fn => c.sinks.filter(s => s.function === fn);
  const writerFor = fn => sinkFor(fn).map(s => s.writer).join(',');
  expect(writerFor('unzip_maybe/3') === 'destination-dependent', 'conditional :memory option suppressed a :zip.extract write');
  expect(writerFor('unzip_memory/1') === 'in-memory', 'literal [:memory] :zip.extract not in memory');
  expect(writerFor('unzip_get/1') === 'destination-dependent', ':zip.zip_get not a writer candidate');
  expect(writerFor('log_stdio/1') === 'device-dependent', 'piped IO.write device taken from the data argument');
  expect(sinkFor('say/1').length === 0, 'IO.write to literal :stdio listed as a write');
  expect(writerFor('bump/1') === 'yes' && writerFor('shut/1') === 'yes', ':dets mutator or close not a write');
  expect(sinkFor('checksum/1').length === 0 && sinkFor('lines/1').length === 0, 'File.stream! consumed as a source listed as a write');
  expect(writerFor('lazy/1') === 'mode-dependent', 'unconsumed File.stream! not a writer candidate');
  expect(sinkFor('read_open/1').length === 0, 'literal read-mode File.open listed as a write');
  expect(writerFor('var_open/2') === 'mode-dependent', 'runtime-mode File.open not a writer candidate');
  expect(writerFor('cap_binwrite/0') === 'device-dependent', '&IO.binwrite/2 capture not a device write');
  expect(writerFor('cap_write/0') === 'device-dependent', '&IO.write/2 capture not a device write');
  expect(writerFor('cap_open/0') === 'mode-dependent', '&File.open/2 capture read as a literal read mode');
  expect(sinkFor('cap_stdout/0').length === 0, '&IO.write/1 capture listed as a device write');
  return { status: 'passed', modules: c.totals.modules, sites: c.totals.syntaxSites };
}

// One entry per line: reviewable diffs without a multi-megabyte pretty print.
export function serialise(value, indent = '') {
  if (Array.isArray(value)) {
    if (!value.length) return '[]';
    if (value.every(v => v === null || typeof v !== 'object')) return JSON.stringify(value);
    return '[\n' + value.map(v => indent + ' ' + JSON.stringify(v)).join(',\n') + '\n' + indent + ']';
  }
  if (value && typeof value === 'object') {
    const keys = Object.keys(value);
    if (!keys.length) return '{}';
    return '{\n' + keys.map(k => `${indent} ${JSON.stringify(k)}: ${serialise(value[k], indent + ' ')}`).join(',\n') + '\n' + indent + '}';
  }
  return JSON.stringify(value);
}

export function generate({ barkpark, elixir = 'elixir', out = DEFAULT_OUT }) {
  const sha = git(barkpark, ['rev-parse', 'HEAD']);
  if (git(barkpark, ['status', '--porcelain', '--', 'api/lib', 'cloud/lib'])) throw new Error('Barkpark checkout has local changes under api/lib or cloud/lib');
  const list = git(barkpark, ['ls-files', '--', ...SOURCE_GLOBS]).split('\n').filter(Boolean).sort();
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'media-writer-catalog-'));
  try {
    const selfTest = extractorSelfTest(elixir, work);
    const listFile = path.join(work, 'files.txt');
    const rawFile = path.join(work, 'raw.json');
    fs.writeFileSync(listFile, list.join('\n') + '\n');
    const started = Date.now();
    execFileSync(elixir, [EXTRACTOR, barkpark, listFile, rawFile], { stdio: ['ignore', 'inherit', 'inherit'] });
    const extractMs = Date.now() - started;
    const raw = JSON.parse(fs.readFileSync(rawFile, 'utf8'));
    const source = {
      barkparkRepository: 'https://github.com/FRIKKern/barkpark',
      barkparkSha: sha,
      barkparkCommitDate: git(barkpark, ['show', '-s', '--format=%cI', 'HEAD']),
      elixir: raw.elixir, otp: raw.otp,
      tool: toolFingerprint(),
      extractorSelfTest: selfTest.status,
    };
    const catalog = resolveCatalog(raw, source);
    checkCatalog(catalog);
    fs.mkdirSync(out, { recursive: true });
    fs.writeFileSync(path.join(out, 'catalog.json'), serialise(catalog) + '\n');
    const summary = { contentHash: contentHash(catalog), source, totals: catalog.totals, coverage: catalog.coverage, limits: catalog.limits };
    fs.writeFileSync(path.join(out, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
    return { catalog, extractMs };
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

function argValue(args, name) {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command, ...args] = process.argv.slice(2);
  try {
    if (command === 'generate') {
      const barkpark = argValue(args, '--barkpark');
      if (!barkpark) throw new Error('generate needs --barkpark <checkout>');
      const { catalog, extractMs } = generate({ barkpark: path.resolve(barkpark), elixir: argValue(args, '--elixir'), out: argValue(args, '--out') ?? DEFAULT_OUT });
      console.log(JSON.stringify({ barkparkSha: catalog.source.barkparkSha, extractMs, totals: catalog.totals }, null, 2));
    } else if (command === 'check') {
      const { catalog, hash } = checkArtefacts(args[0] ?? DEFAULT_OUT);
      console.log(`Media writer catalog artefacts are internally consistent (content hash ${hash.slice(0, 12)}): Barkpark ${catalog.source.barkparkSha.slice(0, 12)}, `
        + `${catalog.totals.writerCallSites} writer call sites, ` + CATEGORIES.map(c => `${c} ${catalog.unresolved[c].length}`).join(', ') + ' unresolved listed. '
        + 'This is a consistency check, not proof of correctness: regenerate at the pinned SHA to prove the catalog.');
    } else {
      console.error('usage: media-writer-catalog.mjs generate --barkpark <checkout> [--elixir <bin>] [--out <dir>] | check [<dir>]');
      process.exitCode = 2;
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
