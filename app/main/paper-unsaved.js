// Words that were not known to be saved when they were left (A3): a save failed or was refused, the tab closed, or the app
// quit. A marker belongs to one retained draft from one tab (`session`) in one loaded window (`run`, main/preload.js). It goes
// only when that draft is known to be saved, its words are put back, or the person dismisses it: what another tab saves, or
// what is saved later, says nothing about it.
//
// A marker does not say whether the words reached the note: a save can land and its answer be lost, and a revision tells
// nothing about words. It holds the text they were written on (`blocks`, `title`). When the note is opened again, the tab
// compares the draft with the note (renderer/src/tabs/paper.js `compareKept`): are the words there, the marker goes without a
// word; if not, or if it cannot be told, the notice shows. A marker from before it held that text always shows. Those lie by
// note (`notes`), one each.
//
// Words behind a conflict box can stand there for hours, and the window or the app can die meanwhile. They are held here from
// the refusal on, one place a tab, written over as the person writes on, and let go when they are saved, kept as a draft or
// given up. They are not in Retained drafts while the box stands. What an earlier window left belongs to no tab any more:
// then it becomes a retained draft with a marker, as if the tab had closed.
const FILE = 'paper-unsaved.json', HELD = 'paper-held.json';
const object = value => value && typeof value === 'object' && !Array.isArray(value) ? value : {};

function createUnsavedWords({ store, profileId, readDraft, retain }) {
  const stored = file => { const value = store.readJson(file, null); return value?.version === 1 && value.profileId === profileId ? value : { version: 1, profileId }; };
  const read = () => { const value = stored(FILE); return { ...value, notes: object(value.notes), drafts: object(value.drafts) }; };
  const held = () => { const value = stored(HELD); return { ...value, tabs: object(value.tabs) }; };
  const name = (id, paperOwner) => `${paperOwner || 'unowned'}:${id}`;
  const words = {
    hold({ id, paperOwner, draft, blocks, title, run }) {
      if (typeof id !== 'string' || typeof draft?.sessionId !== 'string' || !Array.isArray(draft.snapshot?.blocks) || !Array.isArray(blocks)) throw new Error('A note, its words and the text they were written on are required.');
      const value = held(); value.tabs[draft.sessionId] = { run, id, paperOwner: paperOwner ?? null, draft, blocks, title: title ?? null, at: new Date().toISOString() };
      store.writeJson(HELD, value); return true;
    },
    // The words of a tab are a retained draft now, made while the tab cannot hold or let go itself (main/preparation-bridge.js).
    // What is held for it becomes that same draft, so that the next window finds one draft and not an older one beside it.
    // Another note's words, and newer ones, stay as they are. `blocks`: as for `hold`; what an unknown text says is not guessed.
    follow({ documentId, paperOwner, draft, blocks, title }) {
      const value = held(), tab = value.tabs[draft.sessionId];
      if (!tab || name(tab.id, tab.paperOwner) !== name(documentId, paperOwner) || !(tab.draft.inputVersion <= draft.inputVersion)) return false;
      value.tabs[draft.sessionId] = { ...tab, draft, blocks: Array.isArray(blocks) ? blocks : null, title: title ?? null, at: new Date().toISOString() };
      store.writeJson(HELD, value); return true;
    },
    letGo({ sessionId }) { const value = held(); if (value.tabs[sessionId]) { delete value.tabs[sessionId]; store.writeJson(HELD, value); } return true; },
    // `run`: the window that asks. Words are let go only when they are kept.
    adopt(run) {
      for (const [session, tab] of Object.entries(held().tabs).filter(([, tab]) => tab.run !== run)) {
        try { words.mark({ ...tab, session, key: retain(tab).key }); words.letGo({ sessionId: session }); }
        catch (error) { console.warn('Held Paper words:', error.message); }
      }
    },
    // A newer draft of the same note from the same tab has all that the one before it had.
    mark({ id, paperOwner, key, blocks, title, at, session, run }) {
      if (typeof id !== 'string' || typeof key !== 'string') throw new Error('A note and its retained draft are required.');
      const record = readDraft(key); if (record.content.documentId !== id) throw new Error('The retained draft belongs to another note.');
      const value = read(), note = name(id, paperOwner), when = at ?? record.retainedAt;
      for (const [other, marker] of Object.entries(value.drafts)) if (session && marker.session === session && marker.note === note && marker.at <= when) delete value.drafts[other];
      value.drafts[key] = { note, session: session ?? null, run: run ?? null, ...(Array.isArray(blocks) ? { blocks, title: title ?? null } : {}), at: when };
      store.writeJson(FILE, value); return true;
    },
    // By `key`: that draft. By `session`: what that tab itself marked.
    clear({ id, paperOwner, key, session }) {
      const value = read(), note = name(id, paperOwner); let gone = false;
      for (const [other, marker] of Object.entries(value.drafts)) if (marker.note === note && (key ? other === key : session && marker.session === session)) gone = delete value.drafts[other];
      if (key && value.notes[note]?.key === key) gone = delete value.notes[note];
      if (gone) store.writeJson(FILE, value);
      return true;
    },
    // Newest first. `here`: marked in the window that asks, so its tab can still be open.
    find({ id, paperOwner, run }) {
      words.adopt(run);
      const value = read(), note = name(id, paperOwner);
      return [...Object.entries(value.drafts).filter(([, marker]) => marker.note === note).map(([key, marker]) => ({ ...marker, key, here: Boolean(run) && marker.run === run })), ...(value.notes[note] ? [value.notes[note]] : [])]
        .sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
    },
  };
  return words;
}

module.exports = { createUnsavedWords };
