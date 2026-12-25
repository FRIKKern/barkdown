// The box a Paper tab shows when someone else saved the note first (tabs/paper.js `showConflict`): what re-applying
// your edit would replace, in their own words, before you choose.
import { el, esc } from './ui.js';
import { asStored } from '../../shared/live-blocks.js';
import { blocksToMarkdown, blocksToText, blocksAfter } from '../../shared/portabledoc.js';

const canonical = value => (Array.isArray(value) ? value.map(canonical)
  : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(k => [k, canonical(value[k])])) : value);
const equal = (a, b) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
const byId = blocks => new Map((blocks || []).filter(b => b?.id).map(b => [b.id, b]));

// A block's text as Markdown, or '' for one without words.
export function blockWords(block) {
  let words;
  try { words = blocksToMarkdown([block]).replace(/^<!-- [\w-]+ block -->/, '').trim(); } catch { words = blocksToText([block]).trim(); }
  const rest = said(block).filter(s => !s.startsWith('checked=')).map(s => s.slice(s.indexOf('=') + 1)).filter(s => !words.includes(s));
  return [words, ...rest].filter(Boolean).join('\n');
}

// The library may add fields of its own to a block this tab saved: its type and words tell it is the same.
// Markdown cannot say everything (nested lists, some tables, pictures, ticks), so what the block holds is compared as well.
const SAYS = new Set(['value', 'text', 'src', 'href', 'alt', 'caption', 'title', 'summary', 'source', 'code', 'target', 'checked',
  'label', 'lead', 'name', 'alias', 'footer', 'attribution', 'cite', 'detail', 'kind', 'tex', 'diff', 'file', 'legend', 'unit', 'body', 'description',
  // Only in some of Barkpark's blocks (`app/tests/paper-text-fields.test.mjs` has every field).
  'fallback', 'method', 'path', 'preview', 'tool_name', 'plan', 'question', 'rationale', 'recommendation', 'criterion', 'active_form', 'file_path', 'old_string', 'new_string',
  'legendA', 'legendB', 'valueA', 'valueB', 'denom', 'sourceDefault', 'start', 'end', 'today', 'distance', 'duration', 'elevation', 'polyline', 'poster',
  'key', 'ref', 'doc_id', 'master', 'version', 'slug', 'url', 'reason', 'eyebrow', 'meta', 'note', 'worker', 'anchor', 'field', 'answer',
  // Numbers a chart, a progress bar or a counter shows.
  'x', 'y', 'a', 'b', 'min', 'max', 'done', 'total', 'on', 'of']);
// Here the keys are the writer's own, such as a language: all of it counts.
const OWN_KEYS = new Set(['value', 'reasons']);
const parts = (key, value) => (OWN_KEYS.has(key) && value && !Array.isArray(value) ? Object.keys(value).sort().map(k => value[k]) : value);
const blank = value => value === null || value === undefined || value === '';
// The words in it, one after the other: only to show them.
const said = value => {
  if (Array.isArray(value)) return value.flatMap(said);
  if (!value || typeof value !== 'object') return blank(value) ? [] : ['value=' + value];
  return Object.keys(value).sort().flatMap(k => (typeof value[k] === 'object' ? said(parts(k, value[k])) : k === 'content' ? said(value[k]) : SAYS.has(k) && !blank(value[k]) ? [k + '=' + value[k]] : []));
};
// The same words where they stand, to compare: in which cell, column, list level or highlighting. Empty places in a list
// count; a field that holds nothing does not. `own`: every key is the writer's. Below the block itself a `type` is a
// writer's choice as well, such as highlighted words. null: nothing is said here.
const placed = (value, own = false, inside = false) => {
  if (Array.isArray(value)) { const list = value.map(item => placed(item, false, true)); return list.some(item => item !== null) ? list : null; }
  if (!value || typeof value !== 'object') return blank(value) ? null : String(value);
  const kept = Object.keys(value).sort().flatMap(k => {
    if (typeof value[k] !== 'object' && !own && k !== 'content' && !SAYS.has(k) && !(k === 'type' && inside && value[k] !== 'text')) return [];
    const there = placed(value[k], OWN_KEYS.has(k), true);
    return there === null ? [] : [[k, there]];
  });
  return kept.length ? kept : null;
};
// Barkpark writes some older forms anew when it saves (block_ops.ex `normalize_render_shapes`): a list item, a cell or a row
// given as a string, a number or an object with one field, a callout with only `text`, and `text` for `value`. In one form
// here, so that is not taken for someone else's change.
const plain = item => {
  if (item === null) return [];
  if (typeof item === 'string' || typeof item === 'number') return [{ type: 'text', value: String(item) }];
  const keys = typeof item === 'object' && !Array.isArray(item) ? Object.keys(item) : [];
  return keys.length === 1 && ['content', 'text', 'cells'].includes(keys[0]) ? plain(item[keys[0]]) : item;
};
const today = value => {
  if (Array.isArray(value)) return value.map(item => today(plain(item)));
  if (!value || typeof value !== 'object') return value;
  const { text, ...rest } = value, only = typeof text === 'string';
  if (only && value.type === 'text' && typeof value.value !== 'string') return today({ ...rest, value: text });
  if (only && value.type === 'callout' && text.trim() && !value.content?.length && !Object.keys(value.slots || {}).length) return today({ ...rest, content: plain(text) });
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, today(v)]));
};
const same = (a, b) => equal(a, b) || equal(today(a), today(b));
const alike = (mine, theirs) => {
  const [a, b] = [today(mine), today(theirs)];
  return a.type === b.type && blockWords(a) === blockWords(b) && JSON.stringify(placed(a)) === JSON.stringify(placed(b));
};

// As block_ops.ex `inline_plain_text`: a tag or a reference without words of its own gives none.
const plainText = node => (Array.isArray(node) ? node.map(plainText).join('') : typeof node === 'string' || typeof node === 'number' ? String(node) : !node ? ''
  : typeof node.value === 'string' ? node.value : typeof node.text === 'string' ? node.text : Array.isArray(node.children) ? plainText(node.children) : Array.isArray(node.content) ? plainText(node.content) : '');
// The titles Barkpark gives a note by itself when blocks are saved (block_ops.ex `paper_title`): the words of its title block or
// of the first heading that has any, and without a heading the note's own name.
const ownTitles = (blocks, note) => {
  const heading = blocks.filter(block => block?.type === 'heading').map(block => block.text || (Array.isArray(block.content) ? plainText(block.content).trim() : '')).find(Boolean);
  const names = [note?.slug, note?.id].filter(Boolean).flatMap(name => [name, name.replace(/^drafts\./, '')]);
  return [blocks.find(block => block?.role === 'title')?.text, ...(heading ? [heading] : names)].filter(Boolean);
};

export const hasOwnTitle = note => ownTitles(note?.blocks || [], note).includes(note?.title);

// Whether this Barkpark compares a save with the text it was made on, and not only with the note's number: the number
// can stand still, as in a draft that is patched. `view` is from a read (main/paper-view.js `pull`). Barkpark answers
// with the proof of the blocks since barkpark#37256, the same change that made block saves check it. Before that a read
// has a proof of the text at most, and a block save ignores it. A note without blocks reads the same way: then one more read is all it costs.
// A read that failed on the way (429, 5xx; `failedRead`) has the mode and no proof: it says nothing about this Barkpark.
export const checksProof = view => view?.mode === 'blocks' && Boolean(view.bpmlView);
// Whether the note read says that this Barkpark does not check it. A note with only a title reads the same on one that does, and
// so does every note through a `bp` from before 1.26.36, which asks for the proof of the text: a refused save tells (tabs/paper.js `proofNeeded`).
export const checksNothing = note => Boolean(note?.view) && (note.view.light === true || (note.view.mode !== 'blocks' && (note.blocks || []).some(block => block?.type !== 'heading' && blockWords(block))));
// Only in a draft can the number stand still while the words change (barkpark, `Content.apply_mutations`): such a write to a
// published note makes a draft beside it. Null when the read does not say which it is.
const isDraft = note => (note?.draft === true || String(note?.id ?? '').startsWith('drafts.') ? true : note?.draft === false ? false : null);
export const canStandStill = note => isDraft(note) !== false;
// Said in the note while that is so. Through the CLI an old one gives the same read as an old Barkpark, and a read with no proof
// at all, not of the text either, tells nothing: a new one gives that too when it cannot make one.
export const uncheckedWords = note => `This library ${note?.view?.cli || !note?.view?.bpmlView || !isDraft(note) ? 'may not be able to' : 'cannot always'} tell when someone else changes the same paragraph at the same moment. Their words can then be replaced without a warning.`;

// A note's blocks as they are stored, to compare: what Barkpark fills in by itself is nobody's change (shared/live-blocks.js).
export const storedOf = note => asStored(note?.blocks || [], note?.asks);

// The blocks the library is known to hold for this tab: what the editor has shown, with this tab's own acknowledged
// ops on top, so the box shows only what others wrote. `reset` takes a read whose words are on the screen.
const RECENT_MS = 10_000;
export function createKnownBlocks({ now = Date.now } = {}) {
  let known = new Map(), blocks = [], list = [], title = null, seenAt = 0, unread = true, wrote = false;
  const own = new Set();
  return {
    // `unseen`: blocks it holds that are not on the screen, since something else stands there.
    reset(note, unseen = []) { blocks = note?.blocks || []; list = storedOf(note); known = byId(list); for (const id of unseen) known.delete(id); own.clear(); title = note?.title ?? null; seenAt = now(); unread = false; wrote = false; },
    // Whether to read the note again before a save. Not while typing: a read seconds old is recent enough.
    stale: rev => !unread && (!rev || now() - seenAt > RECENT_MS),
    // Whether a note read again holds the words this tab has shown and saved, and nothing else.
    holds(note) {
      const there = storedOf(note);
      // After a save from this tab the title can have followed the blocks. Any other title is someone else's.
      const titled = (note?.title ?? null) === title || (wrote && list !== null && ownTitles(list, note).includes(note?.title));
      return titled && list !== null && list.length === there.length && there.every((block, i) => {
        const mine = list[i];
        return mine?.id ? mine.id === block?.id && (same(mine, block) || (own.has(mine.id) && alike(mine, block))) : equal(mine, block) || alike(mine, block);
      });
    },
    // Whether the title is one this tab knows, or the one Barkpark gives the note by itself.
    titled: note => (note?.title ?? null) === title || (wrote && list !== null && ownTitles(list, note).includes(note?.title)) || hasOwnTitle(note),
    get blocks() { return blocks; },
    // With this tab's own saves on top.
    get held() { return list ?? blocks; },
    renamed(next) { title = next; },
    // `on`: the blocks they were put on top of, when the person chose that in the box. Then a patch leaves the rest of those.
    // `unseen`: blocks among them with words of someone else that were not shown: the next save that touches one asks.
    saved(ops, on, unseen = []) {
      const chosen = byId(on); wrote ||= Boolean(ops?.length);
      list = list && blocksAfter(list, ops);
      for (const op of ops || []) {
        const id = op.id ?? op.block?.id;
        if (!id) continue;
        if (op.op === 'remove-block') known.delete(id);
        else if (op.op === 'patch-block') known.set(id, { ...(chosen.get(id) ?? known.get(id)), ...op.patch });
        else if (op.block) known.set(id, { ...op.block, id });
        else continue;
        own.add(id);
      }
      for (const id of unseen) known.delete(id);
    },
    // The blocks of the note `server` that `ops` replaces or removes and someone else changed since: `{ at, block, removes }`, in its order.
    shared(ops, server) {
      if (Array.isArray(server)) server = { blocks: server };
      const there = storedOf(server);
      const touched = new Map();
      for (const op of ops || []) if (['replace-block', 'patch-block', 'remove-block'].includes(op.op)) touched.set(op.id, op.op === 'remove-block');
      return (server?.blocks || []).flatMap((block, i) => {
        if (!touched.has(block?.id)) return [];
        const before = known.get(block.id);
        const unchanged = before && (same(before, there[i]) || (own.has(block.id) && alike(before, there[i])));
        return unchanged ? [] : [{ at: i + 1, block, removes: touched.get(block.id) }];
      });
    },
  };
}

// Every id in it, at any depth.
const idsIn = (value, ids = new Set()) => { if (value && typeof value === 'object') { if (typeof value.id === 'string') ids.add(value.id); for (const item of Object.values(value)) idsIn(item, ids); } return ids; };
// The ops of a save on a note in which someone deleted blocks. What is written in a deleted block is left out, and what stands
// beside one goes beside the nearest block before it that is there. `note`: as it was read now; without it `gone` tells, the
// blocks known to be deleted. `blocks`: what the editor made the ops from. `back`: blocks the person puts in again.
// Gives `lost`, the outermost blocks that were written in and are deleted, and `settled`, the ones the person took out as well.
export function fitOps(ops, { note, gone = new Set(), back = new Set(), blocks = [] }) {
  const there = Array.isArray(note?.blocks) ? idsIn(note.blocks) : null, made = new Set(), lost = new Set(), settled = new Set(), out = [];
  if (!there && !gone.size) return { ops: ops || [], lost, settled, blocks };
  const root = id => blocks.find(block => block?.id === id || idsIn(block).has(id))?.id ?? id;
  const absent = id => !made.has(id) && (there ? !there.has(id) : gone.has(root(id)));
  const at = id => blocks.findIndex(block => block?.id === id), before = id => blocks.slice(0, Math.max(at(id), 0)).findLast(block => block?.id && !absent(block.id))?.id ?? null;
  for (const op of ops || []) {
    if (op.op === 'patch-block' || op.op === 'replace-block') { if (absent(op.id)) lost.add(root(op.id)); else out.push(op); }
    else if (op.op === 'remove-block') { if (absent(op.id)) settled.add(op.id); else out.push(op); }
    else if (op.op === 'move-block') { if (!absent(op.id)) out.push(op.after != null && absent(op.after) ? { ...op, after: before(op.after) } : op); }
    else if (op.block && back.has(op.block.id) && there?.has(op.block.id)) out.push({ op: 'replace-block', id: op.block.id, block: op.block }); // it is there again
    else if (op.op === 'insert-after' && absent(op.afterId)) {
      if (root(op.afterId) !== op.afterId) { lost.add(root(op.afterId)); continue; } // a part of a deleted block
      const after = before(op.afterId), first = after ?? blocks.find(block => block?.id && !absent(block.id))?.id;
      made.add(op.block.id);
      if (first == null) out.push({ op: 'append-block', block: op.block }); else out.push({ ...op, afterId: first });
      if (after == null && first != null) out.push({ op: 'move-block', id: op.block.id, after: null });
    } else { if (op.block?.id) made.add(op.block.id); out.push(op); }
  }
  return { ops: out, lost, settled, blocks: blocks.filter(block => !block?.id || !absent(block.id)) };
}

// Kept words on their way back into a note. The editor cannot give every field back as it was: a picture field's address
// becomes text, and a list of files one line. `shown` is what it gives back for the note's own blocks, `stored`, when nobody
// has written in them. What the words have in common with that is taken from the note; only what differs is the writer's.
// `left` gets the name of each field the writer changed that could not be put back.
const object = value => Boolean(value) && typeof value === 'object';
export function putBack(kept, shown, stored, left = [], name = '') {
  if (equal(kept, shown)) return stored;
  if (object(stored) && !object(shown) && !object(kept)) { left.push(name); return stored; } // the editor has no form for this value
  if (Array.isArray(kept) && Array.isArray(shown) && Array.isArray(stored)) {
    return kept.map((item, i) => {
      const find = list => list.findIndex(other => (item?.id ? other?.id === item.id : equal(other, item)));
      // The editor gives a tab or a step an id of its own each time: then its place tells which it is.
      const named = item?.id && stored.some(other => other?.id), at = find(shown), place = at < 0 && !named && kept.length === shown.length ? i : at;
      const from = named ? find(stored) : shown.length === stored.length ? place : -1;
      if (place >= 0 && from >= 0) return putBack(item, shown[place], stored[from], left, name);
      if (item?.value !== '[object Object]') return item;
      left.push('value'); return { ...item, value: undefined }; // nothing to take the value from
    });
  }
  if (![kept, shown, stored].every(value => object(value) && !Array.isArray(value)) || kept.type !== shown.type || kept.type === 'code') return kept;
  const out = { ...stored };
  // The editor shows the words of `slots` as the box's own: written there, they stand beside the old ones, unseen.
  if (object(stored.slots) && !('content' in stored) && 'content' in kept && !equal(kept.content, shown.content)) left.push('content');
  for (const key of new Set([...Object.keys(shown), ...Object.keys(kept)])) {
    if (key === 'id') continue;
    if (key in kept) out[key] = key in shown && key in stored ? putBack(kept[key], shown[key], stored[key], left, key) : key in shown && equal(kept[key], shown[key]) ? stored[key] : kept[key];
    else if (key in stored) delete out[key];
    else out[key] = ''; // shown under another name, and emptied
    if (out[key] === undefined) delete out[key];
  }
  return out;
}

// Kept words and a note, both as the editor gives them back. An id is given when a block is saved, so it is no difference.
const unnamed = value => (Array.isArray(value) ? value.map(unnamed) : object(value) ? Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'id').map(([key, item]) => [key, unnamed(item)])) : value);
const alikeUnnamed = (a, b) => same(unnamed(a), unnamed(b));
export const sameNote = (a, b) => a.length === b.length && a.every((block, i) => alikeUnnamed(block, b[i]));
// Whether every change from `base` to `mine` is in `now`: the blocks written in, the new ones, the removed ones and their
// order. What others wrote in other blocks is no matter. Changed again since in the same block: that cannot be told, so no.
export function arrived(mine, base, now) {
  if (sameNote(mine, now)) return true;
  if (![mine, base, now].every(Array.isArray) || base.some(block => !block?.id) || now.some(block => !block?.id)) return false;
  const [had, has, kept] = [byId(base), byId(now), byId(mine)], order = list => list.map(block => block?.id).filter(id => had.has(id) && kept.has(id));
  if (base.some(block => !kept.has(block.id) && has.has(block.id))) return false;
  if (!equal(order(mine), order(base)) && !equal(order(mine), order(now))) return false;
  const fresh = now.filter(block => !had.has(block.id));
  return mine.every(block => {
    if (had.has(block.id)) return alikeUnnamed(block, had.get(block.id)) || (has.has(block.id) && alikeUnnamed(block, has.get(block.id)));
    const i = fresh.findIndex(other => alikeUnnamed(block, other));
    return i >= 0 && Boolean(fresh.splice(i, 1));
  });
}

// Whether Markdown source had words or signs that are not in the blocks read out of it, each as many times. What spells a block
// or a mark is neither: the numbers and dashes of a list, the lines of a table, `[!note]`, a link's brackets.
const SKIP = new Set(['id', 'type', 'level', 'align', 'ordered', 'task', 'checked', 'collapsible', 'collapsed', 'role', 'locked']);
const wordsIn = text => String(text).match(/[\p{L}\p{M}\p{N}]+|[^\s\p{L}\p{M}\p{N}*_~`#|<>[\](){}=:\\^]/gu) || [];
const count = (tally, text) => { for (const word of wordsIn(text)) tally.set(word, (tally.get(word) || 0) + 1); };
const countBlocks = (tally, value) => {
  if (Array.isArray(value)) return value.forEach(item => countBlocks(tally, item));
  if (!object(value)) { if (!blank(value)) count(tally, value); return; }
  for (const [key, item] of Object.entries(value)) if (!SKIP.has(key) && !(value.type === 'wikilink' && key === 'children')) countBlocks(tally, item);
};
const countSource = source => {
  const tally = new Map(); let fence = 0;
  for (const line of String(source).split('\n')) {
    const ticks = /^(`{3,})(.*)$/.exec(line);
    if (fence) { if (ticks && ticks[1].length >= fence && !ticks[2].trim()) fence = 0; else count(tally, line); continue; }
    if (ticks) {
      fence = ticks[1].length; const caption = /^mermaid(?:\s+caption=(\S*))?$/.exec(ticks[2].trim());
      if (!caption) count(tally, ticks[2]); else if (caption[1]) try { count(tally, decodeURIComponent(caption[1])); } catch { count(tally, caption[1]); }
      continue;
    }
    // A block the source cannot spell stands in it whole (`<!--bp:block {…}-->`).
    const whole = /^<!--bp:(?:empty|block (.*))-->$/.exec(line.trim());
    if (whole) { if (!whole[1]) continue; try { countBlocks(tally, JSON.parse(whole[1].replace(/-\0-/g, '--'))); continue; } catch {} }
    if (/^\s*([-*_])(?:\1){2,}\s*$/.test(line) || (line.includes('|') && /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/.test(line))) continue;
    count(tally, line.replace(/^(\d+)\\?[.)](?=\s)/, '').replace(/^[-+*]\s+(\[[ xX]\]\s)?/, '').replace(/^(>\s*\[)!(\w+\])[-+]?/, '$1$2').replace(/!\[(?=[^\]\n]*\]\([^\s()]+\)\s*$)/, '['));
  }
  return tally;
};
export function lostWords(source, blocks) {
  const there = new Map(); countBlocks(there, blocks);
  for (const [word, times] of countSource(source)) if ((there.get(word) || 0) < times) return true;
  return false;
}

// Whether two reads of a note hold the same words, whatever the order of keys.
export const sameWords = (a, b) => (a.title ?? null) === (b.title ?? null) && equal(storedOf(a), storedOf(b));

const NAMES = { paragraph: 'paragraph', heading: 'heading' };
const nameOf = block => NAMES[block?.type] || 'part';

// What the person wrote is kept before the other's text comes in its place (tabs/paper.js `takeTheirs`).
const THEIRS = '<button data-act="theirs">Load the server version</button> <span class="bw-muted">Your words will be kept as a draft.</span> ';
// The box when the text the person writes in is deleted. `blocks`: the deleted ones.
export function deletedBox({ blocks, onTheirs, onMine }) {
  const names = blocks.map(nameOf), one = blocks.length < 2, what = one ? `the ${names[0] || 'part'} you wrote in` : `${blocks.length} ${new Set(names).size === 1 ? names[0] : 'part'}s you wrote in`;
  const node = el(`<div class="bw-conflict"><strong>Someone else deleted ${what}.</strong> Your words are still on screen, and are not in the paper. What you write elsewhere is saved as usual. Re-applying your edit puts ${one ? `the ${names[0] || 'part'}` : 'them'} back.<div>${THEIRS}<button data-act="mine">Re-apply my edit</button></div></div>`);
  node.querySelector('[data-act="theirs"]').onclick = onTheirs; node.querySelector('[data-act="mine"]').onclick = onMine;
  return node;
}

let serial = 0;
// `shared` from `shared()` above. `copy(text)` puts their words on the clipboard; `revs` is shown when they differ.
// `title`: the one they gave the note, when it is new. `replaced`: this Barkpark replaces it when blocks are saved.
export function conflictBox({ shared, revs, title, replaced, onTheirs, onMine, copy }) {
  const id = 'bw-paper-conflict-' + (++serial), kinds = new Set(shared.map(s => nameOf(s.block))), kind = kinds.size === 1 ? [...kinds][0] : 'part';
  const verb = shared.length && shared.every(s => s.removes) ? 'removes' : 'replaces';
  const where = shared.length === 1 ? `in this ${kind}` : `in ${shared.length} ${kind}s`;
  const known = Number.isFinite(revs?.server) && Number.isFinite(revs?.mine) && revs.server !== revs.mine ? ` (server is at rev ${esc(revs.server)}, you were editing rev ${esc(revs.mine)})` : '';
  const theirs = shared.map(s => {
    const words = blockWords(s.block);
    return `<div class="bw-sync-side"><div class="bw-sync-side-name">What they wrote${shared.length > 1 ? `, ${esc(nameOf(s.block))} ${s.at}` : ''}</div><p>${words ? esc(words) : '<em>No text</em>'}</p></div>`;
  }).join('');
  const node = el(`<div class="bw-conflict"><strong>Someone else changed this paper</strong>${known}. Your unsaved edits are still on screen.${title ? `<p data-title>They gave this paper the title “${esc(title)}”.${replaced ? ' Re-applying your edit can replace it.' : ''}</p>` : ''}${shared.length
    ? `<p id="${id}" data-replaces>Re-applying your edit ${verb} what they wrote ${where}.</p><div class="bw-paper-theirs">${theirs}</div>` : ''}<div>${THEIRS}<button data-act="mine"${shared.length ? ` aria-describedby="${id}"` : ''}>Re-apply my edit on top</button>${shared.length ? '<button data-act="copy">Copy what they wrote</button><span role="status" data-copied></span>' : ''}</div></div>`);
  node.querySelector('[data-act="theirs"]').onclick = onTheirs;
  node.querySelector('[data-act="mine"]').onclick = onMine;
  const button = node.querySelector('[data-act="copy"]');
  if (button) button.onclick = async () => {
    const said = node.querySelector('[data-copied]');
    try { await copy(shared.map(s => blockWords(s.block)).filter(Boolean).join('\n\n')); said.textContent = 'Copied.'; }
    catch { said.textContent = 'Could not copy. Select the text above instead.'; }
  };
  return node;
}
