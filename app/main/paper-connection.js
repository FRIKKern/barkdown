// In-session Paper ownership. A revision is not a connection identity.
const crypto = require('crypto');
const paperView = require('./paper-view');
const { asStored } = require('../shared/live-blocks');
const MAX_BINDINGS = 1024;

function createPaperConnection({ config, cliScope, notify = () => {}, secret = crypto.randomBytes(32) }) {
  const cliBindings = new Map();
  // The host already returns the binding of the read it actually mounted.
  // Give each Paper read a separate handle, including reads in other tabs.
  // Evicting a proof leaves the original connection checks intact.
  const views = new Map();
  // Remember the capability, never a reusable fingerprint. The binding scopes
  // it to the library, profile, credential and CLI route, across tab reads.
  const blockConnections = new Set();
  function observe(binding, view) {
    if (view?.mode === 'blocks' && paperView.match(view, view.id, view.rev)) blockConnections.add(binding);
  }
  const connectionOf = binding => typeof binding === 'string' ? binding.replace(/\.[0-9a-f]{32}$/, '') : binding;
  function remember(binding, entry) {
    views.delete(binding);
    views.set(binding, entry);
    if (views.size > MAX_BINDINGS) views.delete(views.keys().next().value);
  }
  const reloadBindings = new Map();
  const digest = value => crypto.createHmac('sha256', secret).update(JSON.stringify(value)).digest('hex');
  const identity = c => digest([String(c.server || '').replace(/\/+$/, ''), c.dataset || 'production', c.workspace, c.project, c.token || '', Boolean(c.viaCli), c.connectionOwner || null]);
  const changed = () => Object.assign(new Error('This Paper is open from another connection. Reconnect to that library to save your edits.'), { code: 'paper_connection_changed' });
  function reloadIdentity(c) {
    try {
      const url = new URL(c.server);
      // A port move is eligible only with the same credential or confirmed CLI scope.
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash ||
          (!c.viaCli && !c.token)) return null;
      url.port = '';
      const [directory, profileId, local] = c.connectionOwner || [];
      const managed = local && { ...local, port: undefined };
      return digest([url.href.replace(/\/+$/, ''), c.dataset || 'production', c.workspace, c.project, c.token || '', Boolean(c.viaCli), directory, profileId, managed]);
    } catch { return null; }
  }
  const snapshot = () => structuredClone(config());
  const assertCurrent = key => { const c = snapshot(); if (!c.enabled || identity(c) !== key) throw changed(); return c; };
  function currentIdentity() { try { return identity(snapshot()); } catch { return null; } }
  async function capture(binding, required = false) {
    const c = snapshot(), key = identity(c);
    if (!c.enabled) throw changed();
    if (required && (typeof binding !== 'string' || !binding)) throw changed();
    let routing;
    if (binding) {
      if (c.viaCli) {
        const lease = cliBindings.get(binding);
        if (!lease || lease.key !== key) throw changed();
        routing = lease.routing;
      } else if (binding !== key) throw changed();
    } else if (c.viaCli) {
      routing = await cliScope(c);
      assertCurrent(key);
      binding = digest([key, routing]);
      if (!cliBindings.has(binding) && cliBindings.size >= MAX_BINDINGS) throw new Error('Too many Paper connections in this session. Save your work before restarting Barkdown.');
      cliBindings.set(binding, { key, routing: [...routing] });
    } else binding = key;
    return { config: { ...c, ...(routing ? { cliRouting: [...routing] } : {}) }, binding, identity: key };
  }
  async function read(binding, operation, required = false, { rebind = false, shown = false } = {}) {
    const prior = views.get(binding);
    const conflict = prior?.conflict; // Ignore reads already in flight when the save failed.
    binding = connectionOf(binding);
    const previous = rebind && reloadBindings.get(binding);
    if (rebind && (!previous || reloadIdentity(snapshot()) !== previous.key)) throw changed();
    const bound = await capture(rebind ? undefined : binding, !rebind && required);
    assertCurrent(bound.identity);
    const reloadKey = reloadIdentity(bound.config);
    const route = bound.config.cliRouting?.slice(2) || null;
    if (rebind && (reloadKey !== previous.key || digest(route) !== previous.route)) throw changed();
    const value = await operation(bound.config, blockConnections.has(bound.binding));
    assertCurrent(bound.identity);
    if (reloadKey) {
      // Reload eligibility is disposable. Keep the most recently read bindings.
      reloadBindings.delete(bound.binding);
      reloadBindings.set(bound.binding, { key: reloadKey, route: digest(route) });
      if (reloadBindings.size > MAX_BINDINGS) reloadBindings.delete(reloadBindings.keys().next().value);
    }
    let handle = bound.binding;
    if (value?.view && value.view.id === value.id) {
      observe(bound.binding, value.view);
      handle += '.' + crypto.randomBytes(16).toString('hex');
      // An idle refresh at the same rev updates the binding but leaves the
      // canvas in place. Never authorize that old canvas with newly visible
      // blocks. This comparison is local only, never the wire fingerprint.
      if (shown && value.view.mode !== 'blocks') value.view.reread = true; // paper-view.js `savedView`
      const blocksKey = digest(asStored(value.blocks ?? null, value.asks));
      const samePaper = !rebind && prior?.view.id === value.id;
      // `shown`: the window compares this read with what it holds, or puts it in front of the person, so there is
      // nothing left to review.
      const review = !shown && samePaper && !conflict && prior.view.rev === value.rev &&
        (prior.review || (prior.blocksKey && prior.blocksKey !== blocksKey));
      // A rendered HTML cache is never permission to append a second copy
      // of existing blocks, including the legacy body.blocks shape.
      const htmlOnly = Boolean(value.html && !value.blocks && !Array.isArray(value.raw?.body?.blocks));
      remember(handle, { view: value.view, blocksKey, htmlOnly, review, warned: samePaper && prior.warned });
      // The host adopts handle on Load server version. Re-apply instead
      // retains the draft's handle and submits the reviewed server rev.
      // Pin just that conflict read, never a subsequent background read.
      if (samePaper && conflict && conflict === prior.conflict) conflict.view ??= value.view;
    }
    return { value, binding: handle, connectionIdentity: bound.identity };
  }
  async function write(binding, operation) {
    const bound = await capture(connectionOf(binding), true);
    const current = assertCurrent(bound.identity);
    if (!current.writes) throw Object.assign(new Error('Barkpark writes are off. Enable them in Settings to edit papers.'), { code: 'writes_disabled' });
    // Every step receives the same captured config, even if settings change
    // while an acknowledged operation is in flight.
    return operation(bound.config, views.get(binding)?.view);
  }
  async function convertHtml({ binding, slug, blocks }, operation) {
    return write(binding, (c, view) => {
      const entry = views.get(binding);
      // HTML-only Papers currently return bpml_unavailable. Never obtain a
      // newer proof at click time for the HTML the user already reviewed.
      if (!entry?.htmlOnly || entry.review || entry.conflict || !paperView.match(view, slug, view?.rev)) {
        throw Object.assign(new Error('Cannot convert this HTML without a matching Paper view fingerprint. The original is unchanged.'), { code: 'bpml_unavailable' });
      }
      if (!Array.isArray(blocks) || !blocks.length) throw new Error('The HTML produced no blocks to save.');
      // A double click or lost response must not append the same blocks twice.
      entry.htmlOnly = false;
      return operation(c, blocks.map(block => ({ op: 'append-block', block })), view);
    });
  }
  async function save({ binding, slug, ifRev }, operation) {
    return write(binding, async (c, view) => {
      const entry = views.get(binding);
      try {
        if (entry?.conflict) {
          view = entry.conflict.view;
          if (view?.id !== slug || view.rev !== ifRev) throw Object.assign(new Error('Review the current Paper before re-applying your changes.'), { code: 'precondition_failed' });
          delete entry.conflict.view;
        } else if (entry?.review && view.id === slug) {
          throw Object.assign(new Error('Visible blocks changed. Review the current Paper before editing again.'), { code: 'precondition_failed' });
        }
        // Check at dispatch too: another tab can establish support after this
        // read, or this handle may have been evicted. Native reads still go
        // through batch(), including its revision-conflict and outage checks.
        if (view?.mode !== 'blocks' && blockConnections.has(connectionOf(binding))) {
          throw Object.assign(new Error('The library no longer supplied a block fingerprint. Your edits were not saved. Reload the note. If this continues, update Barkpark and bp before retrying.'), { code: 'paper_block_proof_required', status: 409 });
        }
        if (view?.mode !== 'blocks' && !view?.light && !paperView.match(view, slug, ifRev) && !entry?.warned) {
          const advice = c.viaCli ? ' Check that the CLI and server support Paper fingerprints.' : '';
          notify('No view fingerprint is available. The server may reject changes to existing blocks.' + advice);
          if (entry) entry.warned = true;
        }
        const result = await operation(c, view);
        observe(connectionOf(binding), result.view);
        // Acknowledgement can immediately flush a queued edit before the
        // host's JSON echo arrives. Advance this read alone, never a sibling.
        if (view?.id === slug && views.get(binding) === entry && result.view) remember(binding, { view: result.view, warned: entry.warned });
        return result;
      } catch (error) {
        if (error.code === 'precondition_failed') {
          if (entry) entry.conflict = {};
          // Sent without a proof: the window finds out whether that was all, and asks if it was not.
          if (!view?.light) notify(error.message);
        }
        throw error;
      }
    });
  }
  return { currentIdentity, read, write, save, convertHtml };
}
module.exports = { createPaperConnection };
