// In-session Paper ownership. A revision is not a connection identity.
const crypto = require('crypto');
const paperView = require('./paper-view');
const MAX_BINDINGS = 1024;

function createPaperConnection({ config, cliScope, notify = () => {}, secret = crypto.randomBytes(32) }) {
  const cliBindings = new Map();
  // The host already returns the binding of the read it actually mounted.
  // Give each Paper read a separate handle, including reads in other tabs.
  // Evicting a proof leaves the original connection checks intact.
  const views = new Map();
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
  async function read(binding, operation, required = false, { rebind = false } = {}) {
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
    const value = await operation(bound.config);
    assertCurrent(bound.identity);
    if (reloadKey) {
      // Reload eligibility is disposable. Keep the most recently read bindings.
      reloadBindings.delete(bound.binding);
      reloadBindings.set(bound.binding, { key: reloadKey, route: digest(route) });
      if (reloadBindings.size > MAX_BINDINGS) reloadBindings.delete(reloadBindings.keys().next().value);
    }
    let handle = bound.binding;
    if (value?.view && value.view.id === value.id) {
      handle += '.' + crypto.randomBytes(16).toString('hex');
      // An idle refresh at the same rev updates the binding but leaves the
      // canvas in place. Never authorize that old canvas with newly visible
      // blocks. This comparison is local only, never the wire fingerprint.
      const blocksKey = digest(value.blocks ?? null);
      const samePaper = !rebind && prior?.view.id === value.id;
      const review = samePaper && !conflict && prior.view.rev === value.rev &&
        (prior.review || (prior.blocksKey && prior.blocksKey !== blocksKey));
      remember(handle, { view: value.view, blocksKey, review, warned: samePaper && prior.warned });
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
        if (!paperView.match(view, slug, ifRev) && !entry?.warned) {
          notify('No view fingerprint is available. The server may reject changes to existing blocks.');
          if (entry) entry.warned = true;
        }
        const result = await operation(c, view);
        // Acknowledgement can immediately flush a queued edit before the
        // host's JSON echo arrives. Advance this read alone, never a sibling.
        if (view?.id === slug && views.get(binding) === entry && result.view) remember(binding, { view: result.view, warned: entry.warned });
        return result;
      } catch (error) {
        if (error.code === 'precondition_failed') {
          if (entry) entry.conflict = {};
          notify(error.message);
        }
        throw error;
      }
    });
  }
  return { currentIdentity, read, write, save };
}
module.exports = { createPaperConnection };
