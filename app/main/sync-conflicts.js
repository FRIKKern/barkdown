// P4 slice 3 (#7): show and settle the conflicts the push leaves in the sync state.
//
// The push (sync-push.js) never picks a side when the same field or block changed
// differently here and in the cloud: it writes nothing, keeps the local version in
// the local runtime and copies both versions into `state.conflicts[key]`. This
// module turns that record into a readable comparison (by field, and inside
// `blocks` by block id, word by word) and applies the person's choice:
//
// - mine:   the local version goes to the cloud, fenced on the cloud rev the
//           person was shown (`ifRevisionID`), through the push's idempotent route.
// - theirs: the cloud version replaces the local copy. Nothing is written to the cloud.
// - both:   the cloud version is saved as a new note (a `create`, so an existing
//           id is a 409, never an overwrite), then the local version goes up as in
//           "mine". The copy's id is derived from the shown cloud rev, so a retry
//           replays the same create instead of making a second copy.
//
// Invariants:
// - What is written is what the person saw. Both sides are read again first; if
//   either moved since the card was drawn, nothing is written anywhere and only the
//   comparison is refreshed (error code `sync_moved`).
// - Two phases, as in the push. Every cloud read and write happens first; the local
//   runtime and the sync state change only after all of them succeeded. A refused,
//   failed or unreachable cloud leaves the local runtime untouched and the state
//   file byte-identical, and the card stays.
// - Only authored fields are compared and written (`authored()` in sync-pull.js).
//   Barkpark derives `body`, `preview` (and on papers `body_html*` and `rev`) on
//   every write, so sending them would overwrite the server's own derivation, and
//   comparing them would tell two copies of the same content apart.
const crypto = require('node:crypto');
const { internals: pull } = require('./sync-pull');
const { codeOf } = require('../shared/portabledoc');
const { patchBody, internals: push } = require('./sync-push');
const { loadState, baseStore, contentOf, fail, isObject, awaitsReview, waitsForPerson, waitsForTag, TAG_DRAFT, authored, ownRev } = pull;
const { idempotencyKey, writtenRev, equal } = push;
const { PAPER, TAG } = require('./sync-paper');
const { withMedia, localPictures } = require('./sync-media');

const CHOICES = ['mine', 'theirs', 'both'];
const MAX_TOKENS = 600;

// ---- Reading ------------------------------------------------------------------

const sideMissing = side => !side || side.deleted === true || (side.deleted !== false && side.rev == null && side.content == null);
const titleOf = (record) => {
  for (const side of [record.local, record.cloud]) if (typeof side?.content?.title === 'string' && side.content.title.trim()) return side.content.title.trim();
  return record.docId;
};
const copyIdOf = record => `${record.docId}-copy-${crypto.createHash('sha256').update(JSON.stringify([record.type, record.docId, record.cloud?.rev ?? null])).digest('hex').slice(0, 6)}`;
const copyTitleOf = record => `${(typeof record.cloud?.content?.title === 'string' && record.cloud.content.title.trim()) || titleOf(record)} (cloud version)`;

// A published paper has no "Keep both": its copy would be a second paper with the same tags and
// nearly the same title, which a real Barkpark's publish wall (E4 dedup) always refuses as a
// near-duplicate (409 duplicate_of). Notes and other kinds keep it.
const noCopy = record => record.type === PAPER && !String(record.docId).startsWith('drafts.');
function choicesFor(record) {
  if (record.reason === 'paper_view_unavailable') return ['dismiss'];
  const localGone = sideMissing(record.local), cloudGone = sideMissing(record.cloud);
  if (localGone && cloudGone) return ['theirs'];
  if (localGone || cloudGone || noCopy(record)) return ['mine', 'theirs'];
  return [...CHOICES];
}

const EXPLAIN = {
  paper_view_unavailable: 'Barkpark cannot verify this Paper view. Sync is paused for this Paper. Update Barkpark or check whether this Paper supports BPML. Your draft is kept.',
  paper_view_changed: 'The note or its visibility changed. Review both versions before syncing again.',
  overlap: 'This note was changed here and in the cloud, in the same place.',
  both_created: 'A note with this name was made here and in the cloud.',
  cloud_deleted: 'This note was deleted in the cloud, but you changed it here.',
  cloud_changed_local_deleted: 'You deleted this note here, but it was changed in the cloud.',
  cloud_history_missing: 'Barkdown could not tell which parts changed, so it kept both versions.',
  base_missing: 'Barkdown could not tell which parts changed, so it kept both versions.',
};

const humanize = field => {
  const words = String(field).replace(/^_+/, '').replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').trim().toLowerCase();
  return words ? words[0].toUpperCase() + words.slice(1) : String(field);
};
const FIELD_LABELS = { title: 'Title', tags: 'Tags', slug: 'Short name', body_html: 'Text' };

// Readable text for any field value: strings as they are, lists joined, the rest compact.
function valueText(value) {
  if (value === undefined || value === null) return null;
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value) && value.every(v => typeof v === 'string' || typeof v === 'number')) return value.join(', ');
  const text = blockText(value);
  if (text) return text;
  const json = JSON.stringify(value);
  return json.length > 400 ? json.slice(0, 399) + '…' : json;
}

// The words a block shows: every `text`/`value` string inside it, in order.
function blockText(block) {
  const out = [];
  const walk = node => {
    if (typeof node === 'string') return;
    if (Array.isArray(node)) { node.forEach(walk); return; }
    if (!isObject(node)) return;
    if (node.type === 'code' && codeOf(node).length) { codeOf(node).forEach(({ words }) => out.push(words)); return; }
    for (const k of ['text', 'value']) if (typeof node[k] === 'string') out.push(node[k]);
    for (const [k, v] of Object.entries(node)) if (k !== 'text' && k !== 'value' && typeof v === 'object') walk(v);
  };
  walk(block);
  return out.join(' ').replace(/\s+/g, ' ').trim();
}

const blockIdOf = block => (isObject(block) ? (typeof block.id === 'string' && block.id ? block.id : typeof block._key === 'string' && block._key ? block._key : null) : null);
const blockKind = block => {
  const kind = String(block?.type || block?._type || 'block');
  return /^h(eading)?[1-6]?$/i.test(kind) || /^heading/i.test(kind) ? 'Heading' : humanize(kind);
};

// Word-level comparison of two texts. Returns [local, cloud] as lists of
// [text, changed] runs: `changed` marks words the other version does not have.
function wordDiff(a, b) {
  // Words, punctuation and spaces are separate tokens, so "trip," and "trip" share the word.
  const tokens = text => (text || '').match(/\s+|[\p{L}\p{N}_'’]+|[^\s\p{L}\p{N}_'’]+/gu) || [];
  const ta = tokens(a), tb = tokens(b);
  const runs = list => list.reduce((out, [text, changed]) => {
    const last = out[out.length - 1];
    if (last && last[1] === changed) last[0] += text; else out.push([text, changed]);
    return out;
  }, []);
  if (ta.length > MAX_TOKENS || tb.length > MAX_TOKENS) return [runs(ta.map(t => [t, true])), runs(tb.map(t => [t, true]))];
  const table = Array.from({ length: ta.length + 1 }, () => new Uint16Array(tb.length + 1));
  for (let i = ta.length - 1; i >= 0; i--) for (let j = tb.length - 1; j >= 0; j--) table[i][j] = ta[i] === tb[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
  const left = [], right = [];
  let i = 0, j = 0;
  while (i < ta.length || j < tb.length) {
    if (i < ta.length && j < tb.length && ta[i] === tb[j]) { left.push([ta[i], false]); right.push([tb[j], false]); i++; j++; }
    else if (j >= tb.length || (i < ta.length && table[i + 1][j] >= table[i][j + 1])) { left.push([ta[i], !/^\s+$/.test(ta[i])]); i++; }
    else { right.push([tb[j], !/^\s+$/.test(tb[j])]); j++; }
  }
  return [runs(left), runs(right)];
}

// The comparison the card shows. Plain data, so the renderer only draws it.
function conflictView(record, key) {
  // Authored fields only: a record written before slice 4 may still carry derived ones.
  const local = sideMissing(record.local) ? {} : authored(record.local?.content || {}, record.type);
  const cloud = sideMissing(record.cloud) ? {} : authored(record.cloud?.content || {}, record.type);
  const overlapFields = new Set((record.overlaps || []).filter(o => o.field && !o.block).map(o => o.field));
  const overlapBlocks = new Set((record.overlaps || []).filter(o => o.block).map(o => o.block));
  const fields = [];
  for (const field of [...new Set([...Object.keys(local), ...Object.keys(cloud)])].sort((a, b) => (a === 'title' ? -1 : b === 'title' ? 1 : a.localeCompare(b)))) {
    if (field === 'blocks' || equal(local[field], cloud[field])) continue;
    const [l, c] = wordDiff(valueText(local[field]) ?? '', valueText(cloud[field]) ?? '');
    // A value only one side has is shown whole, unmarked: the missing side says the rest.
    const plain = value => [[valueText(value) ?? '', false]];
    const oneSided = local[field] === undefined || cloud[field] === undefined;
    fields.push({ field, label: FIELD_LABELS[field] || humanize(field), overlap: overlapFields.has(field), local: local[field] === undefined ? null : oneSided ? plain(local[field]) : l, cloud: cloud[field] === undefined ? null : oneSided ? plain(cloud[field]) : c });
  }
  const lBlocks = Array.isArray(local.blocks) ? local.blocks : [], cBlocks = Array.isArray(cloud.blocks) ? cloud.blocks : [];
  const L = new Map(lBlocks.map((b, i) => [blockIdOf(b) ?? `#local-${i}`, { block: b, at: i + 1 }]));
  const C = new Map(cBlocks.map((b, i) => [blockIdOf(b) ?? `#cloud-${i}`, { block: b, at: i + 1 }]));
  // Order: the local version's, with blocks only the cloud has placed after their cloud predecessor.
  const order = [...L.keys()];
  [...C.keys()].forEach((id, index, cloudIds) => {
    if (L.has(id)) return;
    let at = -1;
    for (let k = index - 1; k >= 0 && at < 0; k--) at = order.indexOf(cloudIds[k]);
    order.splice(at + 1, 0, id);
  });
  const blocks = [];
  let same = 0;
  for (const id of order) {
    const l = L.get(id), c = C.get(id);
    if (l && c && equal(l.block, c.block)) { same++; continue; }
    const [lt, ct] = wordDiff(l ? blockText(l.block) : '', c ? blockText(c.block) : '');
    const kind = blockKind((l || c).block);
    blocks.push({
      id, kind, overlap: overlapBlocks.has(id),
      change: l && c ? 'changed' : l ? 'local_only' : 'cloud_only',
      // A block only one side has is shown whole, unmarked; its tag says where it is.
      local: l ? { at: l.at, text: c ? lt : [[blockText(l.block), false]], empty: !blockText(l.block) } : null,
      cloud: c ? { at: c.at, text: l ? ct : [[blockText(c.block), false]], empty: !blockText(c.block) } : null,
    });
  }
  const choices = choicesFor(record);
  return {
    key, type: record.type, docId: record.docId, title: titleOf(record), reason: record.reason || 'overlap',
    explain: EXPLAIN[record.reason] || EXPLAIN.overlap, at: record.at || null,
    local: { rev: record.local?.rev ?? null, deleted: sideMissing(record.local) },
    cloud: { rev: record.cloud?.rev ?? null, deleted: sideMissing(record.cloud) },
    fields, blocks, sameBlocks: same, choices,
    copyTitle: choices.includes('both') ? copyTitleOf(record) : null,
    // Why there is no "Keep both" (the card says so), when both versions exist.
    noCopy: noCopy(record) && !choices.includes('dismiss') && !sideMissing(record.local) && !sideMissing(record.cloud) ? 'paper' : null,
  };
}

function readState({ store, profileId, scope }) {
  const { name, state } = loadState(store, profileId, scope);
  state.conflicts = isObject(state.conflicts) ? state.conflicts : {};
  return { name, state };
}

// A small summary: when sync last heard from either side, what waits, what is in conflict.
function syncStatus({ store, profileId, scope }) {
  const { state } = readState({ store, profileId, scope });
  // When each feed's cursor was last received (sync-pull.js keeps it beside the cursor).
  const times = [state.syncedAt, state.push?.syncedAt].filter(t => Number.isFinite(t) && t > 0);
  const conflicts = Object.entries(state.conflicts).map(([key, record]) => ({ key, type: record.type, docId: record.docId, title: titleOf(record), reason: record.reason || 'overlap', at: record.at || null }))
    .sort((a, b) => String(a.title).localeCompare(String(b.title)));
  return {
    lastSynced: times.length ? new Date(Math.max(...times)).toISOString() : null,
    waiting: Object.values(state.held).filter(h => h?.reason !== 'conflict').length,
    conflicts,
    // Notes a side did not answer for in the last run (`side`: the one that lacks the latest). They are tried again.
    unanswered: Object.values(state.held).filter(h => h?.reason === 'unanswered').map(h => ({ type: h.type, docId: h.docId, title: h.title || null, side: h.side === 'local' ? 'local' : 'cloud' })),
    // What waits for a tag, or for a person to publish it in Barkpark: each document with the tags that wait (sync-paper.js).
    // Why, and on which side (`cloud` or `local`): the tags have an unpublished `draft` there, are `refused` there for
    // another reason, or Barkpark asked for a `review` there.
    unpublished: Object.values(state.held).filter(awaitsReview)
      .map(h => ({ type: h.type, docId: h.docId, title: h.title || null, tags: h.tags || [], [h.serverCode === TAG_DRAFT ? 'draft' : waitsForPerson(h) ? 'review' : 'refused']: h.side === 'local' ? 'local' : 'cloud' }))
      .sort((a, b) => a.type.localeCompare(b.type) || a.docId.localeCompare(b.docId)),
  };
}

function findConflict({ store, profileId, scope }, type, docId) {
  const { state } = readState({ store, profileId, scope });
  const key = JSON.stringify([type, docId]);
  return state.conflicts[key] ? conflictView(state.conflicts[key], key) : null;
}

function listConflicts({ store, profileId, scope }) {
  const { state } = readState({ store, profileId, scope });
  return Object.entries(state.conflicts).map(([key, record]) => conflictView(record, key)).sort((a, b) => a.title.localeCompare(b.title));
}

// ---- Settling -----------------------------------------------------------------

const sideNow = (doc, type) => (doc ? { rev: doc._rev ?? null, deleted: false, content: authored(contentOf(doc), type) } : { rev: null, deleted: true, content: null });
const moved = (shown, doc) => (sideMissing(shown) ? Boolean(doc) : !doc || doc._rev !== shown.rev);

async function resolveConflict({ store, profileId, cloud, local, key, choice, now = Date.now }) {
  if (!store || typeof store.readJson !== 'function' || typeof store.writeJson !== 'function' || typeof store.remove !== 'function') fail('scope', 'A profile store is required');
  if (typeof profileId !== 'string' || !profileId) fail('scope', 'A profile id is required');
  if (typeof cloud?.mutate !== 'function') fail('scope', 'Settling a conflict needs a cloud write target');
  const { name, state } = readState({ store, profileId, scope: cloud.scope });
  const record = state.conflicts[key];
  if (!record) fail('not_found', 'This note is no longer in conflict');
  if (!choicesFor(record).includes(choice)) fail('choice', 'That choice does not apply to this note');
  const { type, docId } = record;
  if (choice === 'dismiss') {
    state.held[key] = { type, docId, reason: 'paper_view_dismissed',
      localRev: record.local?.rev ?? null, cloudRev: record.cloud?.rev ?? null };
    delete state.conflicts[key];
    store.writeJson(name, state);
    return { choice, type, docId };
  }
  function pause() {
    record.reason = 'paper_view_unavailable';
    store.writeJson(name, state);
    fail('paper_view_unavailable', EXPLAIN.paper_view_unavailable);
  }
  const bases = baseStore(store, profileId, cloud.scope);

  // Phase 1: read both sides again; write only what the person was shown.
  const remote = await cloud.getDocument(type, docId);
  // Keep the cloud version, or both: the cloud's pictures this library lacks are fetched first, before
  // this side is read for the check below, as in the pull (sync-media.js). One that can't be fetched keeps
  // its cloud address here, as a pulled note's does.
  if (choice !== 'mine' && remote && !moved(record.cloud, remote) && typeof local.prepare === 'function') await local.prepare(remote);
  const localDoc = await local.getDocument(type, docId);
  const refresh = (localSide, cloudSide) => {
    state.conflicts[key] = { ...record, local: localSide ?? record.local, cloud: cloudSide ?? record.cloud, at: new Date(now()).toISOString() };
    store.writeJson(name, state);
    fail('moved', 'The note changed again while you were choosing. The comparison now shows the newest versions.');
  };
  const localMoved = moved(record.local, localDoc), cloudMoved = moved(record.cloud, remote);
  if (localMoved || cloudMoved) refresh(localMoved ? sideNow(localDoc, type) : null, cloudMoved ? sideNow(remote, type) : null);
  // A picture here that could not be uploaded keeps its local address, which never goes to the cloud (sync-media.js).
  if (choice !== 'theirs' && localDoc && localPictures(localDoc, cloud.scope.server).length) fail('picture_unsent', 'A picture in this note could not be sent to the cloud yet');

  // `content`: the whole document as this write leaves it.
  const write = async (mutation, ifRev, content, id = docId) => {
    if (type === PAPER && !mutation.delete) {
      try { return await writePaper(mutation, ifRev, id); }
      catch (error) { if (error.paperViewUnavailable) pause(); throw error; }
    }
    const result = await cloud.mutate([mutation], idempotencyKey(profileId, key, ifRev, mutation));
    const rev = writtenRev(result, id);
    if (rev || mutation.delete) return rev;
    const saved = await cloud.getDocument(type, id);
    if (!saved?._rev) fail('write_unverified', 'The cloud did not return the revision it just wrote');
    return ownRev(saved, content, type);
  };
  // The push and card share insert-only creation for drafts and Bulldocs
  // creation for published Papers. Edits fence blocks and other fields separately, starting with the
  // copy shown on the card. Deletes keep the fenced exact-id delete.
  // A tag the paper names that the cloud lacks is registered from the
  // local runtime's copy.
  const tagSource = tag => local.getDocument(TAG, tag);
  const writePaper = async (mutation, ifRev, id) => {
    let rev;
    if (mutation.create) {
      const { _id, _type, ...content } = mutation.create;
      rev = await cloud.papers.create(id, content, { tagSource });
    } else {
      const { current, view } = await cloud.papers.readForEdit(id);
      if (!current || current._rev !== ifRev) fail('http', 'Barkpark answered 412 (precondition_failed)', { status: 412, serverCode: 'precondition_failed' });
      const { set = {}, unset = [] } = mutation.patch;
      const content = { ...authored(contentOf(current), type), ...set };
      for (const field of unset) delete content[field];
      ({ rev } = await cloud.papers.edit(current, content, idempotencyKey(profileId, key, ifRev, mutation), { tagSource, view }));
    }
    if (!rev) fail('write_unverified', 'The cloud did not return the paper it just wrote');
    return rev;
  };
  const fenced = async run => {
    try { return await run(); } catch (error) {
      if (error.status !== 412 && !error.paperViewConflict) throw error;
      // The cloud moved between the read above and the write: refresh, write nothing locally.
      refresh(null, sideNow(await cloud.getDocument(type, docId), type));
    }
  };
  // Send the local version up, fenced on the cloud rev that was shown.
  const sendMine = async () => {
    if (sideMissing(record.local)) return { deleted: true, rev: await fenced(() => write({ delete: { id: docId, ifRevisionID: record.cloud.rev } }, record.cloud.rev)) };
    const mine = authored(contentOf(localDoc), type);
    if (sideMissing(record.cloud)) {
      try { return { rev: await write({ create: { ...mine, _id: docId, _type: type } }, null, mine) }; } catch (error) {
        if (error.status === 409 && !waitsForTag(error)) refresh(null, sideNow(await cloud.getDocument(type, docId), type));
        throw error;
      }
    }
    const { set, unset } = patchBody(authored(contentOf(remote), type), mine);
    if (!Object.keys(set).length && !unset.length) return { rev: remote._rev };
    const patch = { id: docId, ifRevisionID: remote._rev, ...(Object.keys(set).length ? { set } : {}), ...(unset.length ? { unset } : {}) };
    return { rev: await fenced(() => write({ patch }, remote._rev, mine)) };
  };

  let copy = null, sent = null;
  if (choice === 'both') {
    // The cloud version as a new note first, so it exists before the original is replaced.
    const copyId = copyIdOf(record), cloudContent = authored(contentOf(remote), type);
    const content = { ...cloudContent, title: copyTitleOf(record), ...(typeof cloudContent.slug === 'string' && cloudContent.slug ? { slug: `${cloudContent.slug}-copy-${copyId.slice(-6)}` } : {}) };
    if (type === PAPER) {
      const existing = await local.getDocument(type, copyId);
      if (existing && !equal(authored(contentOf(existing), type), content)) {
        fail('http', 'The local draft copy already exists.', { status: 409, serverCode: 'conflict' });
      }
    }
    let rev;
    try { rev = await write({ create: { ...content, _id: copyId, _type: type } }, null, content, copyId); } catch (error) {
      if (error.status !== 409) throw error;
      // Made by an earlier attempt whose reply was lost: the same authored content is
      // the same copy (the server added its derived fields to it), so this is success.
      const existing = await cloud.getDocument(type, copyId);
      if (!existing || !equal(authored(contentOf(existing), type), content)) throw error;
      rev = existing._rev;
    }
    copy = { docId: copyId, rev, content, title: content.title };
  }
  if (choice === 'mine' || choice === 'both') sent = await sendMine();

  // Phase 2: the local runtime and the sync state.
  const settle = (k, d, rev, localRev, content) => {
    if (content) bases.save(k, rev, content, state.documents[k]?.rev); else bases.drop(k);
    state.documents[k] = { type, docId: d, rev: content ? rev : null, localRev: content ? localRev : null, cursor: state.documents[k]?.cursor ?? null, deleted: !content };
  };
  const writeLocal = async (id, content) => {
    let wrote;
    try {
      wrote = await local.write({ ...content, _id: id, _type: type }, { expectedRev: id === docId ? localDoc?._rev ?? null : type === PAPER ? null : undefined });
    } catch (error) {
      if (error.paperViewUnavailable) pause();
      error.side ??= 'local';
      if (error.paperViewConflict || error.moved) refresh(sideNow(await local.getDocument(type, docId), type), null);
      throw error;
    }
    const saved = await local.getDocument(type, id);
    if (!saved || typeof saved._rev !== 'string' || !saved._rev) fail('write_unverified', 'The local runtime did not return the document it just saved');
    return wrote ?? ownRev(saved, content, type);
  };
  if (choice === 'theirs') {
    if (!remote) {
      if (localDoc) try { await local.remove(type, docId, { expectedRev: localDoc._rev }); } catch (error) { if (error.moved) refresh(sideNow(await local.getDocument(type, docId), type), null); throw error; }
      settle(key, docId, null, null, null);
    }
    else { const theirs = authored(contentOf(remote), type); settle(key, docId, remote._rev, await writeLocal(docId, theirs), theirs); }
  } else {
    if (sent.deleted) settle(key, docId, null, null, null);
    else settle(key, docId, sent.rev, localDoc._rev, authored(contentOf(localDoc), type));
    if (copy) settle(JSON.stringify([type, copy.docId]), copy.docId, copy.rev, await writeLocal(copy.docId, copy.content), copy.content);
  }
  delete state.conflicts[key];
  delete state.held[key];
  store.writeJson(name, state);
  return {
    choice, type, docId,
    ...(choice === 'theirs' && !remote ? { deleted: true } : {}),
    ...(copy ? { copy: { docId: copy.docId, title: copy.title } } : {}),
  };
}

// ---- Words for the card ---------------------------------------------------------

// Errors in plain words, with what did not change. Never the token or a body.
function plainError(error) {
  const code = String(error?.code || '');
  if (code === 'sync_paper_view_unavailable') return { code: 'paper_view_unavailable', message: EXPLAIN.paper_view_unavailable };
  if (code === 'sync_moved') return { code: 'moved', message: error.message };
  if (code === 'sync_not_found') return { code: 'gone', message: 'This note is no longer in conflict.' };
  // Barkpark's publish wall refuses a paper that near-duplicates a published one (E4 dedup), so a
  // paper's "Keep both" copy is refused when its title and tags are close to the original's.
  if (error?.status === 409 && error?.serverCode === 'duplicate_of') return { code: 'duplicate', message: 'The cloud library won’t keep a second paper this close to an existing one, so “Keep both” can’t be saved for this paper. Nothing was changed on this computer. Choose “Keep my version” or “Keep the cloud version”.' };
  if (waitsForPerson(error)) {
    const names = (error.tags || []).map(tag => `“${tag}”`).join(', ');
    if (error.serverCode === TAG_DRAFT) {
      const many = error.tags?.length > 1, them = many ? 'them' : 'it';
      const lead = (version, place) => `${version} uses the ${many ? 'tags' : 'tag'} ${names}, which ${many ? 'have unpublished drafts' : 'has an unpublished draft'} ${place}, so your choice isn’t finished yet.`;
      if (error.side === 'local') return { code: 'unpublished', message: `${lead('The cloud version', 'in the library on this computer')} If the ${many ? 'drafts are' : 'draft is'} yours, publish ${them} in Barkpark on this computer. Otherwise change the note’s tags in the cloud library’s Barkpark. Then choose again.` };
      return { code: 'unpublished', message: `${lead('Your version', 'in the cloud library')} In Barkpark on this computer, use ${many ? 'other tags' : 'another tag'} on your version, or remove ${them} if the note has others, then choose again. Otherwise wait until whoever is writing the ${many ? 'tags publishes them' : 'tag publishes it'}.` };
    }
    return { code: 'unpublished', message: `Barkpark won’t publish ${names ? `the tag ${names}` : 'this'} without a review, so your choice isn’t finished yet. The note stays here until it is. Review and publish ${names ? 'the tag' : 'it'} in Barkpark, then choose again.` };
  }
  if (code === 'sync_unwritable') return { code: 'unwritable', message: 'Sync cannot write this paper as it is (a block without an id, or no revision to check against), so this choice can’t be saved. Nothing was changed on this computer.' };
  if (code === 'sync_transport') return { code: 'offline', message: 'The cloud could not be reached. Nothing was changed on this computer. Try again when you are online.' };
  if (error?.status === 401 || error?.status === 403) return { code: 'refused', message: 'The cloud did not accept the sign-in for this library. Nothing was changed on this computer.' };
  if (error?.status) return { code: 'failed', message: `The cloud answered with an error (${error.status}). Nothing was changed on this computer. Try again in a moment.` };
  return { code: 'failed', message: 'Your choice could not be saved. Nothing was changed on this computer. Try again in a moment.' };
}

// What the app calls. Each getter returns the current value: the profile store and
// id, and the cloud and local connection options (`cloud()` is null until sync is
// set up for the profile, and then nothing is shown).
function createSyncConflicts({ store, profileId, cloud, local, fetchImpl = globalThis.fetch, now = Date.now }) {
  const { cloudTarget } = require('./sync-push');
  const { localTarget } = require('./sync-pull');
  const scoped = () => {
    const options = cloud();
    if (!options) return null;
    const target = cloudTarget(options, fetchImpl);
    return { store: store(), profileId: profileId(), scope: target.scope, target };
  };
  return {
    status() { const s = scoped(); return s ? { configured: true, ...syncStatus(s) } : { configured: false }; },
    conflict(type, docId) { const s = scoped(); return s ? findConflict(s, String(type), String(docId)) : null; },
    conflicts() { const s = scoped(); return s ? listConflicts(s) : []; },
    async resolve(key, choice) {
      const s = scoped();
      if (!s) return { ok: false, code: 'gone', message: 'Sync is not set up for this library.' };
      try {
        // The same picture bridge as a sync run: the cloud sees cloud addresses, this library local ones (sync-media.js).
        const here = withMedia(localTarget(local(), fetchImpl), s.target, { store: s.store, profileId: s.profileId });
        const result = await resolveConflict({ store: s.store, profileId: s.profileId, cloud: s.target, local: here, key: String(key), choice: String(choice), now });
        return { ok: true, result, status: syncStatus(s) };
      } catch (error) {
        const plain = plainError(error);
        let view = null;
        try { const record = readState(s).state.conflicts[String(key)]; view = record ? conflictView(record, String(key)) : null; } catch {}
        return { ok: false, ...plain, view };
      }
    },
  };
}

module.exports = { createSyncConflicts, conflictView, syncStatus, findConflict, listConflicts, resolveConflict, plainError, wordDiff, blockText, CHOICES };
