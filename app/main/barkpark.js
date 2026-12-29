// Barkpark HTTP adapter. Reads Papers, search, backlinks, related and history from a Barkpark server.
// Writes are fenced through the bulldocs ops endpoint with an if-rev guard and are off unless enabled in settings.
// Endpoint shapes come from the Barkpark OpenAPI document (docs/openapi.json in the sibling repository).
const { execFile, spawn } = require('child_process');
const { cliSpawn } = require('./cli-spawn');
const docChannel = require('./doc-channel');
const paperView = require('./paper-view');
const portabledoc = require('../shared/portabledoc');
const { readCatalog } = require('./paper-catalog');

function normalise(config) {
  const server = String(config?.server || '').replace(/\/+$/, '');
  return { server, workspace: config?.workspace, project: config?.project, token: config?.token || '', dataset: config?.dataset || 'production', writes: Boolean(config?.writes) };
}

async function request(config, method, route, body, { maxBytes, viewHeaders = false, requireJson = false, onHeaders } = {}) {
  const { server, token } = normalise(config);
  if (!server) throw new Error('No Barkpark server configured');
  const response = await fetch(server + route, {
    method,
    ...(viewHeaders || (requireJson && onHeaders) ? { redirect: 'error', cache: 'no-store' } : {}),
    headers: { accept: viewHeaders ? '*/*' : 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(viewHeaders ? 4000 : 20000),
  });
  if (response.ok && !response.redirected) onHeaders?.(response.headers);
  if (viewHeaders && response.ok) {
    await response.body?.cancel();
    return response.headers;
  }
  if (requireJson && response.ok && !paperView.jsonResponse(response)) {
    await response.body?.cancel();
    throw paperView.unconfirmed();
  }
  let text;
  if (maxBytes && response.body) {
    const reader = response.body.getReader(), chunks = []; let size = 0;
    try {
      while (true) {
        const { done, value } = await reader.read(); if (done) break;
        size += value.byteLength;
        if (size > maxBytes) { await reader.cancel(); throw new Error('Paper library response exceeded the page size budget; no partial catalog was loaded.'); }
        chunks.push(Buffer.from(value));
      }
      text = Buffer.concat(chunks).toString('utf8');
    } finally { reader.releaseLock(); }
  } else text = await response.text();
  let data;
  try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }
  if (!response.ok) {
    const error = new Error(data?.error?.message || data?.message || `${response.status} ${response.statusText}`);
    error.status = response.status;
    error.code = data?.error?.code || data?.code;
    const details = data?.error?.details;
    if (response.status === 412) {
      error.revisionMismatch = Number.isSafeInteger(details?.expected) && Number.isSafeInteger(details?.actual) &&
        details.expected !== details.actual;
    }
    throw error;
  }
  return data;
}

// Responses arrive bare, or wrapped in { result: … } on newer servers.
function unwrap(data) { return data && typeof data === 'object' && !Array.isArray(data) && data.result && typeof data.result === 'object' ? data.result : data; }
function envelopeDocs(data) {
  const d = unwrap(data);
  if (Array.isArray(d)) return d;
  return d?.documents || d?.revisions || d?.results || d?.items || d?.data || [];
}

function htmlToText(html) {
  return String(html || '').replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
}

function paperToSummary(doc) {
  const fromHtml = /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(doc.body_html || '')?.[1];
  const fromBlocks = Array.isArray(doc.blocks) ? doc.blocks.find(b => /^heading|^h[1-3]$/.test(b.type || b._type || '')) : null;
  const given = doc.title && doc.title !== doc._id && doc.title !== doc.slug ? doc.title : null;
  const title = given || doc.name || (fromHtml && htmlToText(fromHtml)) || (fromBlocks && blocksToText([fromBlocks])) || doc.title || doc.slug || doc._id;
  const text = doc.blocks ? blocksToText(doc.blocks) : htmlToText(doc.body_html);
  return { id: doc._id, title, updatedAt: doc._updatedAt, createdAt: doc._createdAt, rev: doc._rev, source: 'barkpark', excerpt: text.slice(0, 160), references: [], proposals: 0, tags: doc.tags || [], slug: doc.slug || doc._id, draft: doc._draft };
}

function blocksToText(blocks) {
  const out = [];
  const walk = value => {
    if (value == null) return;
    if (typeof value === 'string') { out.push(value); return; }
    if (Array.isArray(value)) { value.forEach(walk); return; }
    if (value.type === 'code' && portabledoc.codeOf(value).length) { portabledoc.codeOf(value).forEach(({ words }) => out.push(words)); return; }
    if (typeof value === 'object') {
      if (typeof value.value === 'string') out.push(value.value);
      if (typeof value.text === 'string') out.push(value.text);
      for (const key of ['children', 'items', 'content', 'cells', 'rows', 'columns', 'body']) if (value[key]) walk(value[key]);
    }
  };
  walk(blocks);
  return out.join(' ').replace(/\s+/g, ' ').trim();
}

function blocksToMarkdown(blocks) { return portabledoc.blocksToMarkdown(blocks); }
function markdownView(blocks) {
  if (!blocks) return { markdown: null };
  try { return { markdown: blocksToMarkdown(blocks) }; }
  catch (error) {
    // `markdown` is null when it could not be turned back into the same blocks. Someone who only reads the note gets
    // the file export's Markdown, which can show nested lists. Failing at that must not keep the note from opening.
    let readingMarkdown;
    try { readingMarkdown = require('./note-export').toMarkdown(blocks); } catch {}
    return { markdown: null, markdownError: error.message, ...(readingMarkdown === undefined ? {} : { readingMarkdown }) };
  }
}
function readablePaper(paper, format) {
  if (format === 'structured') {
    if (!Array.isArray(paper.blocks)) throw new Error('This paper has no structured blocks; read its Markdown/HTML representation.');
    const slug = paper.id || paper.slug;
    return JSON.stringify({ id: slug ? 'bp:' + slug : undefined, title: paper.title, rev: paper.rev, blocks: paper.blocks }, null, 2);
  }
  if (paper.markdownError && paper.blocks) return 'Markdown representation unavailable: ' + paper.markdownError + '\nUse these PortableDoc blocks as authoritative content. For tables, call edit_table with the stable block id after this read; its cells use zero-based row/column and optional header:true. It preserves untouched content and metadata. Do not replace this JSON as Markdown.\n' + JSON.stringify(paper.blocks, null, 2);
  return paper.markdown || htmlToText(paper.html);
}

async function test(config) {
  const { server, dataset } = normalise(config);
  const data = await request(config, 'GET', `/v1/data/query/${encodeURIComponent(dataset)}/paper?limit=60&fields=title`);
  return { ok: true, server, dataset, papers: envelopeDocs(data).length };
}

async function listPapers(config, limit = 60) {
  const { dataset } = normalise(config);
  const data = await request(config, 'GET', `/v1/data/query/${encodeURIComponent(dataset)}/paper?limit=${limit}&order=_updatedAt:desc&fields=title,slug,tags,body_html,blocks`);
  return envelopeDocs(data).map(paperToSummary);
}

// Discovery needs identities and labels, not every note's full body. Content
// is read when opened/searched; long papers must not inflate every refresh.
const catalogFields = 'title,slug,tags';
function catalogSummaries(documents) {
  return documents.map(paperToSummary).sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')) || a.id.localeCompare(b.id));
}
async function listAllPapers(config) {
  // Capture the entire connection before the first asynchronous page.
  const captured = normalise(config);
  const documents = await readCatalog(({ limit, offset }) => request(captured, 'GET',
    `/v1/data/query/${encodeURIComponent(captured.dataset)}/paper?limit=${limit}&offset=${offset}&order=_createdAt:asc&perspective=published&count=true&fields=${catalogFields}`, undefined, { maxBytes: 20 * 1024 * 1024 }));
  return catalogSummaries(documents);
}

// The editor and /ops use the flat route. Even an explicitly configured
// project can contain a different Paper with the same slug and integer rev.
function samePaperRow(paper, other) {
  return typeof paper.revision === 'string' && paper.revision.length > 0 &&
    other?.id === paper.id && other.rev === paper.rev && other.revision === paper.revision &&
    (paper.blocks || other.html === paper.html) && require('node:util').isDeepStrictEqual(other.blocks, paper.blocks);
}

async function scopedPaper(config, id) {
  const server = config.server + '/w/' + config.workspace + '/p/' + config.project;
  let direct = false;
  const scoped = await readPaperJson({ ...config, server }, id, () => { direct = true; });
  return direct ? scoped : null;
}

// Non-default workspaces can have an unresolved :project_slug in the
// successor link. A token identifies a workspace, not a project. Ask the
// same server for its projects and verify the exact row before using one.
async function resolveProject(config, workspace, initial) {
  if (!initial.revision || typeof initial.revision !== 'string') return null;
  const list = await request(config, 'GET', '/api/workspaces/' + workspace + '/projects');
  if (list?.workspace?.slug !== workspace || !Array.isArray(list.projects) || list.projects.length !== 1) return null;
  const project = list.projects[0]?.slug;
  if (!paperView.scoped({ workspace, project }) || (config.project && config.project !== project)) return null;
  return samePaperRow(initial, await scopedPaper({ ...config, workspace, project }, initial.id)) ? project : null;
}

// Keep the flat read available, but discard its proof if project verification failed.
function unverifiedPaper(paper, id, error) {
  return { ...paper, view: { id, rev: paper.rev, bpmlView: null, ...paperView.failedRead(id, error.status) } };
}

async function getPaper(config, id, { light = false } = {}) {
  return light ? paperView.read(id, null, () => readPaperJson(config, id), { light }) : paperView.remember(await readPaper(config, id));
}
async function readPaper(config, id) {
  const captured = normalise(config);
  let verifiedRow;
  if (captured.token && !paperView.scoped(captured)) {
    // Legacy direct connections have no tenant fields. Take only the
    // resolved slugs from this document's successor link, never a new host.
    let unresolved;
    const initial = await readPaperJson(captured, id, headers => {
      const match = /<\/w\/([a-zA-Z0-9_-]+)\/p\/([a-zA-Z0-9_-]+|:project_slug)\/v1\/data\/doc\/([^>]+)>; rel="successor-version"/.exec(headers.get('link') || '');
      if (!match || match[3] !== encodeURIComponent(captured.dataset) + '/paper/' + encodeURIComponent(id) ||
          (captured.workspace && captured.workspace !== match[1])) return;
      if (match[2] === ':project_slug') { unresolved = match[1]; return; }
      if (captured.project && captured.project !== match[2]) return;
      captured.workspace = match[1];
      captured.project = match[2];
    });
    if (unresolved && initial.id === id) {
      captured.workspace = unresolved;
      try { captured.project = await resolveProject(captured, unresolved, initial); }
      catch (error) { return unverifiedPaper(initial, id, error); }
      verifiedRow = initial;
    }
    if (!paperView.scoped(captured)) return { ...initial, view: { id, rev: initial.rev, bpmlView: null } };
    // Read the displayed JSON after the pull, as on a known connection.
  }
  const paper = await paperView.read(id, () => paperView.pull(request, captured, id),
    doc => doc ? paperFromDocument(doc) : readPaperJson(captured, id));
  if (paper.view.mode === 'blocks' && paper.view.bpmlView) {
    // /ops is flat. Check its identity, but never display a privileged flat
    // row's blocks in place of the scoped response's redacted blocks.
    const flat = verifiedRow ?? await readPaperJson(captured, id);
    if (flat.id === id && (flat.rev !== paper.rev || flat.revision !== paper.revision)) {
      throw Object.assign(new Error('This Paper changed while it was opening. Reopen it to see the latest revision.'), { code: 'precondition_failed' });
    }
    if (!paper.revision || flat.id !== id) {
      throw Object.assign(new Error('The selected library returned a different Paper. Reopen the Paper before editing.'), { code: 'paper_connection_changed' });
    }
    await paperView.withAsks(paper, () => flat);
  } else if (paper.view.bpmlView) {
    let scoped;
    try { scoped = verifiedRow ?? await scopedPaper(captured, id); }
    catch (error) { return unverifiedPaper(paper, id, error); }
    if (!samePaperRow(paper, scoped)) paper.view.bpmlView = null;
  }
  if (paperView.scoped(captured)) paper.view.scope = { workspace: captured.workspace, project: captured.project };
  return paper;
}

async function readPaperJson(config, id, onHeaders) {
  const { dataset } = normalise(config);
  const doc = unwrap(await request(config, 'GET', `/v1/data/doc/${encodeURIComponent(dataset)}/paper/${encodeURIComponent(id)}?perspective=raw`, undefined, { onHeaders }));
  return paperFromDocument(doc?.document || doc);
}

function paperFromDocument(paper) {
  const view = markdownView(paper.blocks);
  return { ...paperToSummary(paper), raw: paper, ...view, html: paper.body_html || null, blocks: paper.blocks || null, revision: paper._rev, rev: paperView.paperRev(paper.rev), description: paper.description || '' };
}

async function search(config, query, limit = 20) {
  const { dataset } = normalise(config);
  const data = await request(config, 'GET', `/v1/data/search/${encodeURIComponent(dataset)}?q=${encodeURIComponent(query)}&limit=${limit}&type=paper`);
  return envelopeDocs(data).map(doc => ({ ...paperToSummary(doc), snippet: doc._snippet || doc.snippet || paperToSummary(doc).excerpt, score: doc._score || doc.score || 0 }));
}

async function backlinks(config, id) {
  const { dataset } = normalise(config);
  return envelopeDocs(await request(config, 'GET', `/v1/data/backlinks/${encodeURIComponent(dataset)}/${encodeURIComponent(id)}`)).map(paperToSummary);
}

async function related(config, id, limit = 6) {
  const { dataset } = normalise(config);
  return envelopeDocs(await request(config, 'GET', `/v1/data/related/${encodeURIComponent(dataset)}/${encodeURIComponent(id)}?limit=${limit}`)).map(doc => ({ ...paperToSummary(doc), reasons: doc._reasons || doc.reasons || ['related'] }));
}

async function history(config, id, limit = 20) {
  const { dataset } = normalise(config);
  const data = await request(config, 'GET', `/v1/data/history/${encodeURIComponent(dataset)}/paper/${encodeURIComponent(id)}?limit=${limit}`);
  return envelopeDocs(data).map(rev => ({ rev: rev._rev || rev.rev || rev.id, at: rev._createdAt || rev.at || rev.created_at, actor: rev.actor || rev._author || rev.author || 'barkpark', summary: rev.summary || rev.message || rev.reason || '' }));
}

async function applyOps(config, slug, ops, ifRev, view) {
  const captured = normalise(config);
  if (!paperView.scoped(captured) && view?.id === slug && view.rev === ifRev && view.scope && paperView.scoped(view.scope)) {
    captured.workspace = view.scope.workspace;
    captured.project = view.scope.project;
  }
  const result = await paperView.apply(request, captured, slug, ops, ifRev, view);
  const next = await paperView.savedView(slug, result, async () => {
    // A proof-free save must not reintroduce an unverified project's view.
    if (!captured.token || !paperView.scoped(captured)) return null;
    return (await getPaper(captured, slug)).view;
  }, view);
  if (paperView.scoped(captured)) next.scope = { workspace: captured.workspace, project: captured.project };
  return { ok: true, rev: result.rev, unchanged: Boolean(result.unchanged), opCount: result.op_count,
    view: next };
}
// Fixture seeding is create-only. Never upsert blocks into a taken slug.
async function publish(config, payload) {
  if (!Array.isArray(payload.blocks)) throw new Error('Publish requires native blocks for a new Paper.');
  return request(config, 'POST', `/v1/plugins/bulldocs/papers/${encodeURIComponent(payload.slug)}/create`, payload);
}

async function propose(config, slug, proposal) {
  return request(config, 'POST', `/v1/plugins/bulldocs/papers/${encodeURIComponent(slug)}/proposals`, proposal);
}

// Reuse the credentials the person already saved with the CLI, without Barkdown storing them itself.
// Upload a picture to the connected Barkpark's media library. viaCli: the CLI's `media upload <file>`;
// direct: multipart POST /media/upload with the bearer. Returns { src, id, width, height, alt }.
async function uploadMedia(config, { name, mime, dataUrl, filePath }) {
  const fs = require('fs'); const os = require('os'); const path = require('path');
  let file = filePath;
  let temp = null;
  if (!file) {
    const m = /^data:([^;]+);base64,(.*)$/s.exec(dataUrl || '');
    if (!m) throw new Error('uploadMedia needs a data: URL or a file path');
    temp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'bd-upload-')), (name || 'image').replace(/[^\w.-]+/g, '_') || 'image');
    fs.writeFileSync(temp, Buffer.from(m[2], 'base64'));
    file = temp;
  }
  try {
    let data;
    if (config.viaCli) {
      data = await cli([...(config.cliRouting || []), 'media', 'upload', file, '--yes']);
    } else {
      const { server, token, dataset } = normalise(config);
      if (!server) throw new Error('No Barkpark server configured');
      const form = new FormData();
      form.append('file', new Blob([fs.readFileSync(file)], { type: mime || 'application/octet-stream' }), name || path.basename(file));
      form.append('dataset', dataset);
      const response = await fetch(server + '/media/upload', { method: 'POST', headers: { accept: 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: form, signal: AbortSignal.timeout(60000) });
      const text = await response.text();
      try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }
      if (!response.ok) throw Object.assign(new Error(data?.error?.message || data?.message || `${response.status} ${response.statusText}`), { status: response.status, code: data?.error?.code });
    }
    const d = unwrap(data) || {};
    const info = d.asset?.fileInfo || {};
    const server = String(config.server || '').replace(/\/+$/, '');
    // The dataset-less /media/upload endpoint returns {url, assetDocId};
    // v1/CLI responses expose absoluteUrl or asset.fileInfo.url instead.
    const mediaUrl = d.absoluteUrl || info.url || d.url;
    const src = mediaUrl ? (server ? new URL(mediaUrl, server + '/').href : mediaUrl) : '';
    if (!src) throw new Error('the upload returned no url');
    return { src, id: d.asset?._publishedId || d.assetDocId || null, width: info.width ? Number(info.width) : null, height: info.height ? Number(info.height) : null, alt: d.asset?.altText || null };
  } finally {
    if (temp) { try { fs.rmSync(path.dirname(temp), { recursive: true, force: true }); } catch {} }
  }
}

// Runs one CLI call through cli-spawn with a time limit; the callback gets (error, stdout).
function cliFile(args, timeout, done) {
  let start;
  try { start = cliSpawn(args); } catch (error) { return done(error, ''); }
  execFile(start.command, start.args, { ...start.options, stdio: undefined, timeout }, done);
}

function importFromCli() {
  return new Promise(resolve => {
    cliFile(['servers'], 15000, (error, stdout) => {
      if (error) return resolve({ ok: false, error: error.message });
      try {
        const data = JSON.parse(stdout);
        const active = (data.servers || []).find(s => s.active) || data.servers?.[0];
        if (!active) return resolve({ ok: false, error: 'No saved CLI server' });
        cliFile(['whoami'], 15000, (error2, stdout2) => {
          let who = null;
          try { who = JSON.parse(stdout2); } catch {}
          resolve({ ok: true, server: active.server, name: active.name, dataset: who?.dataset || 'production', tier: active.tier, tokenFromCli: true });
        });
      } catch (parseError) { resolve({ ok: false, error: parseError.message }); }
    });
  });
}

// When the token itself is not exposed by the CLI's `servers`, proxy reads through the CLI. It starts only
// through cli-spawn.js, which refuses outside a packaged build unless this run owns the server.
function cli(args, input, paperDir) {
  // The agents' document server in the dev app asks main instead (doc-channel.js); reads only.
  if (docChannel.routed()) return docChannel.ask(args, input);
  return new Promise((resolve, reject) => {
    const start = cliSpawn(args, input);
    if (paperDir) start.options.env = { ...(start.options.env || process.env), BARKPARK_PAPER_DIR: paperDir };
    const child = spawn(start.command, start.args, start.options);
    let stdout = '', stderr = '', bytes = 0, settled = false;
    const finish = (error) => {
      if (settled) return; settled = true; clearTimeout(timer);
      let data = null;
      for (const text of [stdout, stderr]) { if (data) break; try { const parsed = JSON.parse(String(text || '').trim()); if (parsed && typeof parsed === 'object') data = parsed; } catch {} }
      if (data && data.ok === false && data.error) { const e = new Error(data.error.message || 'The CLI call failed'); e.code = data.error.code; if (!e.code && /ifRev did not match|precondition/i.test(e.message)) e.code = 'precondition_failed'; e.status = e.code === 'precondition_failed' ? 412 : data.error.status; return reject(e); }
      if (error) { const e = new Error((stderr || stdout || error.message).trim().slice(0, 500)); if (/ifRev did not match|precondition_failed/i.test(e.message)) { e.code = 'precondition_failed'; e.status = 412; } return reject(e); }
      resolve(data ?? { raw: stdout });
    };
    const timer = setTimeout(() => { child.kill(); finish(new Error('The CLI timed out after 60 seconds')); }, 60000);
    const receive = stream => chunk => {
      bytes += Buffer.byteLength(chunk);
      if (bytes > 20 * 1024 * 1024) { child.kill(); finish(new Error('The CLI exceeded its output limit')); return; }
      if (stream === 'out') stdout += chunk; else stderr += chunk;
    };
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
    child.stdout.on('data', receive('out')); child.stderr.on('data', receive('err'));
    child.on('error', finish);
    child.on('close', (code, signal) => finish(code === 0 ? null : new Error(`The CLI exited ${signal || code}`)));
    if (input != null) { child.stdin.on('error', finish); child.stdin.end(typeof input === 'string' ? input : JSON.stringify(input)); }
  });
}

async function cliListPapers(limit = 60, routing = []) {
  const data = await cli([...routing, 'doc', 'query', 'paper', '--limit', String(limit), '--order', '_updatedAt:desc', '--fields', 'title,slug,tags,body_html,blocks']);
  return envelopeDocs(data).map(paperToSummary);
}

async function cliScope(config) {
  const captured = normalise(config);
  // Accept only safe literal routing values;
  // never let saved connection text become shell syntax or ambient CLI routing.
  if (!/^https?:\/\/[a-zA-Z0-9.:[\]_/~-]+$/.test(captured.server) || !/^[a-zA-Z0-9_-]+$/.test(captured.dataset)) throw new Error('Complete CLI discovery requires an explicit server URL and dataset. Choose a direct connection in Settings.');
  const routing = ['-s', captured.server, '-d', captured.dataset];
  const who = await cli([...routing, 'whoami']);
  if (String(who?.server || '').replace(/\/+$/, '') !== captured.server || who?.dataset !== captured.dataset ||
      !/^[a-zA-Z0-9_-]+$/.test(who?.workspace || '') || !/^[a-zA-Z0-9_-]+$/.test(who?.project || '')) throw new Error('The CLI could not confirm the configured library scope. Choose a direct connection in Settings.');
  routing.push('-w', who.workspace, '-p', who.project);
  return routing;
}

async function cliListAllPapers(config) {
  const routing = config.cliRouting || await cliScope(config);
  const documents = await readCatalog(({ limit, offset }) => cli([...routing, 'doc', 'query', 'paper', '--limit', String(limit), '--offset', String(offset), '--order', '_createdAt:asc', '--perspective', 'published', '--count', '--fields', catalogFields]));
  return catalogSummaries(documents);
}

// renderPaperAPIErr prints "code (status): message". Native pulls use
// PaperAPIErr.Error, which may only include the code. Ignore prose and hints.
function pullStatus(error) {
  if (Number.isInteger(error.status)) return error.status;
  const text = error.message.replace(/^(?:bp: )?paper pull \S+(?: --blocks)?: /, '');
  const status = /^[\w-]+ \(([45]\d\d)\)(?=:|$)/.exec(text);
  if (status) return Number(status[1]);
  const code = error.code || text.split(':', 1)[0];
  if (code === 'not_found') return 404;
  return /^http_[45]\d\d$/.test(code) ? Number(code.slice(5)) : undefined;
}

// The proof of the blocks, asked for first (paper-view.js pull). Null when there is none.
async function cliPullBlocks(id, routing) {
  try {
    const result = await cli([...routing, 'paper', 'pull', id, '--blocks']);
    return paperView.nativeView(id, result.ok === true && result.slug === id ? result.document : null,
      result.rev, result.bpmlView);
  } catch (error) {
    // The installed CLI reports a missing anchor or unsupported flag
    // without an HTTP status. Do not confuse either with a timeout.
    const status = pullStatus(error);
    if (status == null && /no matching block read and fingerprint|paper pull: exactly one <slug>|unknown flag.*--blocks|unknown command "paper" "pull"/i.test(error.message)) return null;
    return paperView.failedRead(id, status);
  }
}

// The CLI owns the credential. Its pull records x-bpml-view and x-paper-rev
// in state.json, not stdout. Never overwrite the user's working copy. The
// development document channel is read-only and cannot issue a patch.
async function cliPull(id, routing) {
  if (routing[0] !== '-s' || routing[2] !== '-d' || routing[4] !== '-w' || routing[6] !== '-p' ||
      !paperView.scoped({ workspace: routing[5], project: routing[7] })) return null;
  if (docChannel.routed() || !/^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/.test(id) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(id)) return null;
  const native = await cliPullBlocks(id, routing);
  if (native) return native;
  const fs = require('node:fs/promises'), path = require('node:path');
  let dir;
  try {
    dir = await fs.mkdtemp(path.join(require('node:os').tmpdir(), 'barkdown-view-'));
    const result = await cli([...routing, 'paper', 'pull', id], undefined, dir);
    if (result.ok !== true || result.slug !== id) return paperView.failedRead(id);
    const state = JSON.parse(await fs.readFile(path.join(dir, 'state.json'), 'utf8'));
    const anchor = state.papers?.[id];
    if (!anchor || anchor.rev !== result.rev || anchor.server?.replace(/\/+$/, '') !== routing[1]) return paperView.failedRead(id);
    return { id, rev: anchor.rev, bpmlView: anchor.view };
  } catch (error) {
    const status = pullStatus(error);
    // An older CLI can print usage after the diagnostic. Both the client
    // and the CLI may prefix a missing revision with the pull command.
    if (status == null) {
      const message = error.message.split(/\r?\n/, 1)[0].replace(/^bp: /, '');
      const prefix = 'paper pull ' + id + ': ';
      const missing = 'server sent no x-paper-rev anchor';
      if (message === 'unknown command "paper" "pull"' ||
          [missing, prefix + missing, prefix + prefix + missing].includes(message)) return null;
    }
    if (status === 422 || (status == null && /bpml_unprintable|bpml_unshown/.test(error.code || error.message))) return null;
    return paperView.failedRead(id, status);
  } finally {
    if (dir) await fs.rm(dir, { recursive: true, force: true, maxRetries: 2 }).catch(() => {});
  }
}

async function cliGetPaper(id, routing = [], options) {
  const plain = async () => {
    const data = unwrap(await cli([...routing, 'doc', 'get', 'paper', id, '--perspective', 'raw']));
    return paperFromDocument(data?.document || data);
  };
  const paper = await paperView.withAsks(await paperView.read(id, () => cliPull(id, routing), doc => (doc ? paperFromDocument(doc) : plain()), options), plain);
  // Without a proof of the blocks it may be the CLI that is old, and not the Barkpark: the window says so with care.
  if (paper.view) paper.view.cli = true;
  return paper;
}

// Writes through the CLI. The fenced ops verb rejects a stale rev with precondition_failed.
async function cliApplyOps(slug, ops, ifRev, routing = [], view) {
  // The guard travels in the body as ifRev (the CLI's --if-rev flag is not honoured by the server).
  const result = await paperView.send(slug, ops, ifRev, view, body =>
    cli([...routing, 'bulldocs', 'patch', slug, '--file', '-', '--yes'], body));
  return { ok: true, rev: result.rev, unchanged: Boolean(result.unchanged), opCount: result.op_count,
    view: await paperView.savedView(slug, result, () => cliPull(slug, routing), view) };
}
async function cliPatchTitle() {
  // Generic doc patch creates a draft twin; it does not rename the published
  // Paper. The audited Paper ops API has no guarded title operation. Refuse
  // before writing instead of claiming success or publishing unrelated drafts.
  throw new Error('Paper title changes are not supported by this connection yet. No title was saved.');
}

async function cliSearch(query, limit = 20, routing = []) {
  try {
    const data = await cli([...routing, 'doc', 'query', 'paper', '--filter', `title*=${query}`, '--limit', String(limit), '--fields', 'title,slug,tags,body_html,blocks']);
    return envelopeDocs(data).map(doc => ({ ...paperToSummary(doc), snippet: paperToSummary(doc).excerpt }));
  } catch (error) { return []; }
}

async function cliBacklinks(id, routing = []) { try { return envelopeDocs(await cli([...routing, 'doc', 'backlinks', id])).map(paperToSummary); } catch { return []; } }
async function cliHistory(id, routing = []) { try { return envelopeDocs(await cli([...routing, 'doc', 'history', 'paper', id])).map(rev => ({ rev: rev._rev || rev.rev, at: rev._createdAt || rev.at, actor: rev.actor || rev.author || 'barkpark', summary: rev.summary || rev.message || '' })); } catch { return []; } }

module.exports = { request, paperToSummary, cli, cliSpawn, cliScope, uploadMedia, test, listPapers, listAllPapers, getPaper, search, backlinks, related, history, applyOps, publish, propose, importFromCli, cliListPapers, cliListAllPapers, cliGetPaper, cliSearch, cliBacklinks, cliHistory, cliApplyOps, cliPatchTitle, blocksToMarkdown, markdownView, readablePaper, htmlToText };
