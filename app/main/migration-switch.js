// The library switch as one operator action (A2 steps 4–5), composed from the
// proven pieces: preflight and backup, baseline, staging, then the durable selection
// under the upstream hold; and the way back. Exposed to Settings and to the start-time
// notice for an interrupted switch. Assumption recorded in C083: publishing labels
// for migrated notes are generated here (description from the first words, one
// `migrated` tag) and reviewed on Paper afterwards, not before the switch.
const fs = require('node:fs');
const path = require('node:path');
const { prepareMigration } = require('./migration-preflight');
const { stageMigration } = require('./migration-staging');
const { createMigrationComparison } = require('./migration-comparison');
const { createMigrationSelection, selectionStatus } = require('./migration-selection');
const { createStore } = require('./store');
const { docToText } = require('../shared/markdown');
const { internals: { requestJson, TAG_DRAFT } } = require('./sync-pull');
const { publishTag } = require('./sync-paper');

const fail = (code, message) => { throw Object.assign(new Error(message), { code }); };

function generatedLabels(sourceDir) {
  const dir = path.join(sourceDir, 'documents'), labels = {};
  if (!fs.existsSync(dir)) return labels;
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith('.json')) continue;
    let doc; try { doc = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')); } catch { continue; }
    if (!doc?.id) continue;
    const text = (() => { try { return docToText(doc.content) || ''; } catch { return ''; } })().replace(/\s+/g, ' ').trim();
    const description = (text.length > 20 ? text.slice(0, 180) : `${doc.title || doc.id}: migrated from the legacy Barkdown store; review this description on Paper.`).trim();
    labels[doc.id] = { description, tags: [{ tag: 'migrated', strength: 60, rationale: 'Migrated from the legacy Barkdown store; labels generated at the switch, not yet reviewed by a person' }] };
  }
  return labels;
}

// The publish wall needs every tag to exist as a published `tag` document. Ensuring
// the one generated tag is a target-library write before the hold, never a legacy write.
async function ensureMigratedTag(target, fetchImpl = globalThis.fetch) {
  const request = (method, route, body) => requestJson(fetchImpl, target, target.token, method, route, body);
  const dataset = encodeURIComponent(target.dataset);
  const published = async () => {
    try {
      const data = await request('GET', `/v1/data/doc/${dataset}/tag/migrated?perspective=raw`);
      // raw falls back to the draft twin, which is not the published tag.
      return (data?.result ?? data)?._id === 'migrated';
    } catch (error) { if (error.status === 404) return false; throw error; }
  };
  try {
    if (await published()) return;
    await publishTag({ published, mutate: mutations => request('POST', `/v1/data/mutate/${dataset}`, { mutations }) }, { _id: 'migrated', _type: 'tag', title: 'Migrated' });
  } catch (error) {
    if (error.serverCode === TAG_DRAFT) fail('switch_tag', 'The tag “migrated” has an unpublished draft in the library on this computer, and the switch won’t change or publish it. Review the draft, then publish or delete it in Barkpark, and start the switch again. No notes were moved.');
    if (error.status === 428) fail('switch_tag', 'The tag “migrated” waits as an unpublished draft in this library, and Barkpark won’t publish it without a review. Review and publish it in Barkpark, then start the switch again. No notes were moved.');
    fail('switch_tag', 'The migrated tag could not be published on the runtime: ' + error.message);
  }
}

function createMigrationSwitch({ registry, preparation, runtimePool, userData, admission, selectionFor = null, stage = stageMigration, checkpoint = () => {}, readPaper = (target, id) => require('./barkpark').getPaper({ server: target.server, token: target.token, workspace: target.workspace, project: target.project, dataset: target.dataset, viaCli: false, enabled: true }, id), applyPaperOps = (target, id, ops, ifRev, view) => require('./barkpark').applyOps({ server: target.server, token: target.token, workspace: target.workspace, project: target.project, dataset: target.dataset, viaCli: false, enabled: true }, id, ops, ifRev, view), now = () => new Date().toISOString() }) {
  if (!registry?.storeFor || typeof preparation?.withPrepared !== 'function' || typeof runtimePool?.acquire !== 'function' || typeof userData !== 'string') throw new TypeError('Registry, preparation, runtime pool and user data root are required');
  const comparison = createMigrationComparison({ preparation });
  const selection = selectionFor ? selectionFor({ preparation, comparison }) : createMigrationSelection({ preparation, comparison, ...(admission ? { admission } : {}), checkpoint });
  const sourceDirOf = profileId => registry.storeFor(profileId).storeDir;
  const backupDirOf = profileId => path.join(userData, 'migration-backups', profileId);
  function status(profileId) {
    const sourceDir = sourceDirOf(profileId), destinationDir = backupDirOf(profileId);
    const record = preparation.inspect?.(profileId) ?? null;
    const backup = fs.existsSync(path.join(destinationDir, 'intent.json'));
    const staged = backup && fs.existsSync(path.join(destinationDir, 'staging', 'complete.json'));
    const inspected = selection.inspect(profileId, sourceDir);
    // Where a rollback's retained copies live (the legacy and Paper-era navigation, D-migration-rollback-workspace).
    const retainedDir = inspected.status === 'none' ? null : path.join(sourceDir, 'selection');
    return { profileId, preparation: record?.phase ?? null, backup, staged, selection: inspected, destinationDir, retainedDir };
  }
  async function withRuntime(profileId, fn) {
    const lease = await runtimePool.acquire(profileId, { ownerId: 'migration-switch', writes: true });
    try {
      const { server, token, dataset } = lease.connection;
      if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(server || '') || !token) fail('switch_runtime', 'The library switch needs this profile’s own managed runtime');
      const target = { profileId, runtimeId: 'managed-' + profileId, server, dataset: dataset || 'production', token, assertOwned: async () => true };
      return await fn(target);
    } finally { await lease.release(); }
  }
  // Reconciliation reads: what a changed Paper held before the switch (its staged payload, or the
  // comparison baseline for a pre-existing Paper) against what it holds now. Nothing is written.
  async function changedPaper(profileId, id) {
    if (typeof id !== 'string' || !/^[\w.-]{1,128}$/.test(id)) fail('changed_id', 'A Paper id is required');
    const store = createStore(backupDirOf(profileId), { create: false });
    const plan = store.readJson('staging/plan.json', null), baseline = store.readJson('comparison-baseline.json', null);
    const staged = plan?.documents?.find(d => d.targetId === id), row = baseline?.rows?.find(r => r._id === id);
    if (!staged && !row) fail('changed_unknown', 'This Paper is neither a migrated note nor part of the pre-switch baseline');
    const { blocksToMarkdown } = require('./barkpark');
    const before = staged ? { title: staged.payload.title, markdown: blocksToMarkdown(staged.payload.blocks) } : { title: row.title ?? null, markdown: blocksToMarkdown(row.blocks || []) };
    const lease = await runtimePool.acquire(profileId, { ownerId: 'migration-reconcile', writes: false });
    try {
      const { server, token, workspace, project, dataset } = lease.connection;
      const current = await readPaper({ server, token, workspace, project, dataset: dataset || 'production' }, id);
      return { id, kind: staged ? 'staged' : 'pre-existing', before, after: { title: current.title ?? null, markdown: current.markdown ?? null, rev: current.rev ?? null } };
    } finally { await lease.release(); }
  }
  // Acting on a reconciled difference. Keep records the decision; restore replaces the Paper's
  // blocks with the staged (or baseline) blocks under the Paper's current revision, then records it.
  // Either way the divergence stays on record; the demand clears once every changed Paper has a decision.
  async function reconcilePaper(profileId, id, action) {
    if (!['keep', 'restore'].includes(action)) fail('reconcile_action', 'Reconcile keeps the Paper or restores the staged text');
    const sourceDir = sourceDirOf(profileId);
    if (action === 'keep') return selection.reconcile(profileId, sourceDir, id, { action: 'keep', at: now() });
    const store = createStore(backupDirOf(profileId), { create: false });
    const plan = store.readJson('staging/plan.json', null), baseline = store.readJson('comparison-baseline.json', null);
    const staged = plan?.documents?.find(d => d.targetId === id), row = baseline?.rows?.find(r => r._id === id);
    const blocks = staged ? staged.payload.blocks : row?.blocks;
    if (!Array.isArray(blocks)) fail('changed_unknown', 'This Paper has no staged or baseline text to restore');
    const lease = await runtimePool.acquire(profileId, { ownerId: 'migration-reconcile', writes: true });
    try {
      const target = { server: lease.connection.server, token: lease.connection.token, workspace: lease.connection.workspace, project: lease.connection.project, dataset: lease.connection.dataset || 'production' };
      const current = await readPaper(target, id);
      if (!Array.isArray(current.blocks) || current.rev == null) fail('reconcile_read', 'The Paper could not be read for restoring');
      const ops = [...current.blocks.filter(b => b?.id).map(b => ({ op: 'remove-block', id: b.id })), ...blocks.map((b, i) => ({ op: 'append-block', block: { ...b, id: 'restored-' + i } }))];
      const result = await applyPaperOps(target, id, ops, current.rev, current.view);
      return selection.reconcile(profileId, sourceDir, id, { action: 'restore', at: now(), fromRev: current.rev, rev: result.rev ?? null });
    } finally { await lease.release(); }
  }
  function options(profileId) {
    const sourceDir = sourceDirOf(profileId), destinationDir = backupDirOf(profileId);
    return { profileId, sourceDir, destinationDir, quiesced: true, metadata: generatedLabels(sourceDir) };
  }
  // Prepare → backup → baseline → stage → select. Every step is journaled by its owner
  // and idempotent, so a retry after an interruption continues where it stopped.
  async function switchToPaper(profileId) {
    const current = status(profileId);
    if (current.selection.status === 'selected') return status(profileId);
    if (['rolling-back', 'rolled-back', 'blocked'].includes(current.selection.status)) fail('switch_state', `The switch cannot continue from ${current.selection.status}; inspect or roll back first`);
    if (current.preparation !== 'prepared') fail('switch_preparation', 'Prepare this profile first: it fences the foreground, drafts and captured writers');
    return withRuntime(profileId, async target => {
      const opts = options(profileId);
      const resuming = ['intent', 'replacing'].includes(current.selection.status);
      if (resuming) {
        // The workspace may already be replaced, so the source no longer matches its
        // backup by design; the recorded intent carries the pinned source hash.
        const intent = createStore(opts.destinationDir, { create: false }).readJson('intent.json', null);
        if (!intent?.sourceHash) fail('switch_backup', 'The backup intent for this switch is missing; inspect the backup before resuming');
        opts.expectedSourceHash = intent.sourceHash;
      } else {
        const manifest = prepareMigration(opts);
        if (manifest.status !== 'prepared' || manifest.issues?.length) fail('switch_preflight', 'Unsupported source content: ' + (manifest.issues?.[0]?.reason || manifest.status));
        opts.expectedSourceHash = manifest.sourceHash;
        checkpoint('after-backup', { profileId });
      }
      let baseline;
      if (!resuming) {
        const store = createStore(opts.destinationDir, { create: false });
        const staged = fs.existsSync(store.filePath('staging')) && fs.readdirSync(store.filePath('staging')).length > 0;
        if (!staged) { await ensureMigratedTag(target); baseline = await comparison.captureBaseline(opts, target); checkpoint('after-baseline', { profileId }); }
        const existing = store.readJson('comparison-baseline.json', null);
        opts.expectedBaselineHash = baseline?.baselineHash || (existing ? require('./migration-journal').hash(existing) : null);
        await stage(opts, target, { checkpoint: phase => checkpoint('staging:' + phase, { profileId }) });
        checkpoint('after-staging', { profileId });
      } else {
        const existing = createStore(opts.destinationDir, { create: false }).readJson('comparison-baseline.json', null);
        opts.expectedBaselineHash = existing ? require('./migration-journal').hash(existing) : null;
      }
      const selected = await selection.select(opts, target);
      checkpoint('after-selection', { profileId, status: selected.status });
      return status(profileId);
    });
  }
  async function rollback(profileId) {
    const current = status(profileId);
    if (['none', 'rolled-back'].includes(current.selection.status)) return current;
    if (current.preparation !== 'prepared') fail('switch_preparation', 'Prepare this profile first so the rollback runs under the same fences as the switch');
    return withRuntime(profileId, async target => {
      const opts = options(profileId);
      const store = createStore(opts.destinationDir, { create: false });
      const intent = store.readJson('intent.json', null);
      opts.expectedSourceHash = intent?.sourceHash ?? null;
      const existing = store.readJson('comparison-baseline.json', null);
      opts.expectedBaselineHash = existing ? require('./migration-journal').hash(existing) : null;
      await selection.rollback(opts, target);
      return status(profileId);
    });
  }
  return Object.freeze({ status, switchToPaper, rollback, changedPaper, reconcilePaper, generatedLabels: profileId => generatedLabels(sourceDirOf(profileId)) });
}
module.exports = { createMigrationSwitch, ensureMigratedTag, generatedLabels };
