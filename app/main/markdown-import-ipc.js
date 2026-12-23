// Importing Markdown into this profile's Paper library, one note per request so the window shows
// progress and a profile switch waits for at most one note. The journal (one per chosen selection,
// in the profile's own store) records each file's creation request before it is sent, and every
// image upload, so running the same selection again finishes the rest without a second note.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { planImport, readNote, noteBlocks, sourceHash } = require('./markdown-import');
const { errorText } = require('../shared/error-code');
const { extractZip } = require('./zip-read');

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const journalName = selection => `markdown-import/${crypto.createHash('sha256').update(JSON.stringify(selection)).digest('hex').slice(0, 32)}.json`;
const failure = (message, code) => Object.assign(new Error(message), { code });

// An unreadable journal is kept and refuses: guessing would hand out new requests and duplicate notes.
function readJournal(store, profileId, selection) {
  const file = store.filePath(journalName(selection));
  let value = null;
  try { value = JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw failure('The import record for this selection is unreadable; it was kept. Nothing was imported.', 'import_journal'); }
  if (!value) return { version: 1, profileId, selection, entries: {}, media: {} };
  if (value.version !== 1 || value.profileId !== profileId || JSON.stringify(value.selection) !== JSON.stringify(selection) || !value.entries || !value.media) throw failure('The import record belongs to another profile or selection; it was kept.', 'import_journal');
  return value;
}
function writeJournal(store, journal) { store.writeJson(journalName(journal.selection), journal); }

// Every file gets its creation request before the first note is sent.
function assignRequests(journal, plan, newId = crypto.randomUUID) {
  let changed = false;
  for (const note of plan.notes) if (!uuid.test(journal.entries[note.key]?.requestId || '')) { journal.entries[note.key] = { requestId: newId() }; changed = true; }
  return changed;
}
const docIdFor = journal => note => `drafts.bd-note-${journal.entries[note.key].requestId}`;

// One note: upload its images (each recorded as it lands), create it under its recorded request,
// record the result. A note the journal already holds is returned without sending anything.
// A library that is gone (connection refused) gets its own code, so the window stops after two in a row.
const unreachable = error => error?.cause?.code === 'ECONNREFUSED' || error?.code === 'ECONNREFUSED'
  ? Object.assign(new Error('The library is not answering. Import the same files again later; nothing is created twice.', { cause: error }), { code: 'import_unreachable' }) : error;
const refusedOnce = (note, reason) => failure(`${note.relPath}: ${reason}`, 'import_note_refused');
// Authorization failures stop the import. A fresh request remains eligible for the
// next import after the library allows writes.
const reasonOf = error => errorText(error).slice(0, 200);
const forbidden = error => [401, 403].includes(error?.status)
  ? Object.assign(new Error(`Barkdown is not allowed to write notes here: ${reasonOf(error).replace(/[.\s]+$/, '')}. Nothing more was imported.`, { cause: error }), { code: 'import_forbidden' }) : null;

// The old journal kept only the display message. Recognize Barkpark's authorization
// messages and the HTTP fallback without reopening unrelated permanent refusals.
const legacyAuthReasons = new Set([
  'missing or invalid token',
  'token lacks required permission',
  'this token is bound to another dataset',
  'this token cannot write notes',
  'unauthorized',
  'forbidden',
]);
function isLegacyAuthReason(message) {
  if (typeof message !== 'string') return false;
  const reason = message.trim().toLowerCase().replace(/\.$/, '');
  return legacyAuthReasons.has(reason) || /^(?:401|403)(?:\s|$)/.test(reason);
}
const legacyAuthRefusal = entry => !entry?.refusedForGood && isLegacyAuthReason(entry?.refused);

async function importOne({ plan, note, journal, save, connection, create, upload, closing = () => false }) {
  const entry = journal.entries[note.key];
  if (!entry) throw failure('This file has no import request; choose the selection again.', 'import_journal');
  // An imported note is never written again. `differs`: its file is not the one it was made from any more, so what is new
  // there is not in the note. An entry from before files were recorded says nothing about it.
  if (entry.noteId) return { done: true, id: entry.noteId, paperOwner: entry.paperOwner, title: entry.title, missing: entry.missing || 0,
    differs: Boolean(entry.source) && entry.source !== sourceHash(note) };
  const retryLegacyImportRefusal = legacyAuthRefusal(entry);
  if (entry.refused && !retryLegacyImportRefusal) throw refusedOnce(note, entry.refused);
  const parsed = readNote(note, plan);
  for (const image of parsed.images) {
    if (!image.file) continue;
    const media = journal.media[image.file];
    if (Object.hasOwn(journal.media, image.file) && (media?.refusedForGood || !isLegacyAuthReason(media?.error))) continue;
    if (closing()) throw failure('Barkdown is quitting. Import the same files again to finish; nothing is created twice.', 'import_closed');
    try { journal.media[image.file] = (await upload(connection, { name: path.basename(image.file), mime: image.mime, filePath: image.file })).src; }
    catch (error) {
      // Only a refusal is the picture's answer; a rate limit, a held library or a lost connection is tried again.
      const stop = forbidden(error);
      if (stop) throw stop;
      if (!(error.status >= 400 && error.status < 500 && error.status !== 429)) throw unreachable(error);
      journal.media[image.file] = { error: String(error.message || error).slice(0, 200), refusedForGood: true };
    }
    save();
  }
  const { blocks, missing } = noteBlocks(parsed, note, plan, { media: journal.media, docId: docIdFor(journal) });
  let paper;
  try { paper = await create(connection, entry.requestId, parsed.title, blocks, retryLegacyImportRefusal, parsed.sourceHash); }
  catch (error) {
    // Persist final failures, including a rejected one-time recovery write. An
    // authorization failure still stops this run.
    const stop = forbidden(error);
    if (error.refused === true || error.code === 'draft_identity') {
      entry.refused = reasonOf(error);
      entry.refusedForGood = true;
      save();
      throw stop || refusedOnce(note, entry.refused);
    }
    throw stop || unreachable(error);
  }
  const { raw, blocks: _blocks, html, markdown, readingMarkdown, importAlreadyLanded = false, importDiffers = false, importedFrom = null, ...summary } = paper;
  delete entry.refused;
  Object.assign(entry, { noteId: paper.id, paperOwner: paper.paperOwner, title: paper.title, missing });
  const source = importAlreadyLanded ? importedFrom || (importDiffers ? 'unknown' : parsed.sourceHash) : parsed.sourceHash;
  if (source) entry.source = source;
  save();
  return { done: importAlreadyLanded, ...summary, missing, differs: importDiffers };
}

// A chosen .zip is unpacked into a folder named by its content, so choosing the same archive again plans the
// same paths and the journal finishes the rest. Folders no open import holds are removed before the next one.
const ZIP_DIR = /^zip-[0-9a-f]{32}$/;
function unpackZips(store, filePaths, held) {
  const zips = filePaths.filter(file => /\.zip$/i.test(file)), work = store.filePath('markdown-import');
  if (!zips.length) return { selection: filePaths, dirs: [], skipped: [] };
  let names = [];
  try { names = fs.readdirSync(work); } catch {}
  for (const name of names) if (ZIP_DIR.test(name) && !held.has(path.join(work, name))) fs.rmSync(path.join(work, name), { recursive: true, force: true });
  const dirs = [], skipped = [];
  const selection = filePaths.map(file => {
    if (!/\.zip$/i.test(file)) return file;
    const base = path.join(work, 'zip-' + crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex').slice(0, 32));
    const shown = path.basename(file).replace(/\.zip$/i, '').trim() || 'Archive', root = path.join(base, shown);
    dirs.push(base);
    if (held.has(base) && fs.existsSync(root)) return root;
    fs.rmSync(base, { recursive: true, force: true });
    try { skipped.push(...extractZip(file, root).skipped.map(s => ({ ...s, path: shown + '/' + s.path }))); }
    catch (error) { fs.rmSync(base, { recursive: true, force: true }); throw error; }
    return root;
  });
  return { selection, dirs, skipped };
}

function registerMarkdownImportIpc({ handle, dialog, window, platform = process.platform, profileStore, paperConnection, draftNotes, uploadMedia, closing = () => false }) {
  const sessions = new Map(), inflight = new Set();
  const heldDirs = () => new Set([...sessions.values()].flatMap(s => s.dirs));
  const release = dirs => { const held = heldDirs(); for (const dir of dirs) if (!held.has(dir)) fs.rmSync(dir, { recursive: true, force: true }); };
  handle('barkpark:importMarkdownChoose', async ({ kind } = {}) => {
    const { profileId, store } = profileStore();
    // The library must be this profile's own before anything is chosen.
    const captured = await paperConnection.read(undefined, c => { draftNotes(c); });
    const properties = platform === 'darwin' ? ['openFile', 'openDirectory', 'multiSelections'] : kind === 'folder' ? ['openDirectory'] : ['openFile', 'multiSelections'];
    const chosen = await dialog.showOpenDialog(window(), { title: 'Import Markdown', buttonLabel: 'Import', properties, filters: [{ name: 'Markdown', extensions: ['md', 'markdown', 'zip'] }] });
    if (chosen.canceled || !chosen.filePaths?.length) return null;
    const unpacked = unpackZips(store, chosen.filePaths, heldDirs());
    let plan;
    try { plan = planImport(unpacked.selection); }
    catch (error) { release(unpacked.dirs); throw error; }
    plan.skipped.push(...unpacked.skipped);
    const journal = readJournal(store, profileId, plan.selection);
    if (assignRequests(journal, plan)) writeJournal(store, journal);
    const importId = crypto.randomUUID();
    sessions.set(importId, { profileId, store, plan, journal, binding: captured.binding, dirs: unpacked.dirs });
    for (const key of [...sessions.keys()].slice(0, -3)) { const old = sessions.get(key); sessions.delete(key); release(old.dirs); }
    return { importId, notes: plan.notes.map(n => ({ key: n.key, title: n.title, parentKey: n.parentKey, relPath: n.relPath, done: Boolean(journal.entries[n.key].noteId) })),
      skipped: plan.skipped, ignored: plan.ignored };
  });
  handle('barkpark:importMarkdownNote', async ({ importId, key } = {}) => {
    // Quitting stops the import between notes; the journal lets the same selection finish later.
    if (closing()) throw failure('Barkdown is quitting. Import the same files again to finish; nothing is created twice.', 'import_closed');
    const session = sessions.get(importId);
    if (!session) throw failure('This import is no longer open. Choose the same files again: notes already imported are not created twice.', 'import_closed');
    const { profileId } = profileStore();
    if (profileId !== session.profileId) throw failure('The import belongs to another profile.', 'import_profile');
    const note = session.plan.notes.find(n => n.key === key);
    if (!note) throw failure('That file is not part of this import.', 'import_journal');
    // After a 401/403 this import sends nothing more, even if the window asks for the next note.
    if (session.forbidden) throw session.forbidden;
    // Only this session writes its journal (the window runs one import at a time), so it stays in memory.
    const { journal } = session;
    // The library is checked here, before the note: a library refusal stops the import, it is not this note's answer.
    const work = paperConnection.write(session.binding, c => { const notes = draftNotes(c); return importOne({ plan: session.plan, note, journal, connection: c, closing,
      save: () => writeJournal(session.store, journal), upload: uploadMedia,
      create: (_c, requestId, title, blocks, retryLegacyImportRefusal, sourceHash) =>
        notes.create(requestId, { title }, { blocks }, { retryLegacyImportRefusal, sourceHash }) }); })
      .then(result => ({ ...result, binding: session.binding }));
    inflight.add(work);
    try {
      const result = await work;
      // Once every note of an unpacked archive has its answer, its folder is not needed any more.
      if (session.dirs.length && session.plan.notes.every(n => {
        const entry = journal.entries[n.key];
        return entry?.noteId || (entry?.refused && !legacyAuthRefusal(entry));
      })) {
        const dirs = session.dirs;
        session.dirs = [];
        release(dirs);
      }
      return result;
    }
    catch (error) { if (error.code === 'import_forbidden') session.forbidden = error; throw error; }
    finally { inflight.delete(work); }
  });
  return { drain: () => Promise.allSettled([...inflight]) };
}

module.exports = { registerMarkdownImportIpc, importOne, readJournal, writeJournal, assignRequests, journalName };
