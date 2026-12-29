const crypto = require('node:crypto');

// A renderer acknowledgement is permission to close only while its input
// freeze remains held. Refusal and timeout release that exact request.
function createQuitSettlement({ getWindow, timeoutMs = 9000, log = message => console.error(message) }) {
  let active = null;
  function release(error = new Error('Note settlement was cancelled. Keep the window open.')) {
    const request = active;
    if (!request) return;
    active = null;
    clearTimeout(request.timer);
    try { if (!request.window.isDestroyed()) request.window.webContents.send('app:settle-release', request.id); } catch {}
    request.reject(error);
  }
  function settle(choice) {
    if (active) return Promise.reject(new Error('Note settlement is already in progress.'));
    const window = getWindow();
    if (!window || window.isDestroyed()) return Promise.resolve([]);
    if (window.webContents.isDestroyed()) return Promise.reject(new Error('The note window cannot verify its words.'));
    return new Promise((resolve, reject) => {
      const request = { id: crypto.randomUUID(), window, resolve, reject };
      active = request;
      request.timer = setTimeout(() => {
        if (active !== request) return;
        release(new Error('The window did not verify its notes in time. Keep it open and retry.'));
      }, timeoutMs);
      try { window.webContents.send('app:settle', request.id, choice); }
      catch (error) { release(error); }
    });
  }
  function reply(id, result) {
    const request = active;
    if (!request || request.id !== id || request.answered) return false;
    clearTimeout(request.timer);
    if (!Array.isArray(result) || result.some(note => !note || typeof note !== 'object' ||
      !(note.saved === true || note.saved === false && note.kept === true))) {
      const detail = Array.isArray(result) ? result.find(note => note?.error)?.error : null;
      const files = Array.isArray(result) ? result.find(note => Array.isArray(note?.files))?.files.filter(file => typeof file?.key === 'string' && typeof file.name === 'string') : null;
      request.reject(Object.assign(new Error(typeof detail === 'string' ? detail : 'Some notes are neither saved nor retained. Keep the window open.'), files?.length ? { unsavedFiles: files } : {}));
      release();
      return false;
    }
    request.answered = true;
    const retained = result.filter(note => note.saved === false).length;
    if (retained) log(`[quit] ${retained} note${retained === 1 ? '' : 's'} not saved at quit: ${retained} kept as retained drafts`);
    request.resolve(result);
    return true;
  }
  // The page that was asked is gone (closed or loaded anew): nothing is let go in the one that follows.
  function done() { if (active?.answered) active = null; }
  return { settle, reply, release, done };
}
// A quit with project files that are not saved asks what to do with them, and asks again if a save did not succeed or
// another file turned up. Nothing is written or dropped without an answer.
const LEAVING = { quit: ['quitting', 'Barkdown closes'], close: ['closing the window', 'the window closes'], reload: ['reloading', 'the window reloads'] };
function createQuitQuestion({ settle, dialog, getWindow }) {
  return async function ask(kind = 'quit') {
    const [before, when] = LEAVING[kind];
    let choice; const leave = []; // files the person has said not to save
    for (let asked = false; ; asked = true) {
      try { return await settle(choice); }
      catch (error) {
        const files = error.unsavedFiles, window = getWindow(); if (!files || !window || window.isDestroyed()) throw error;
        if (window.isMinimized?.()) window.restore();
        const shown = files.slice(0, 8).map(file => file.name), more = files.length - shown.length;
        const { response } = await dialog.showMessageBox(window, { type: 'warning', title: 'Project files are not saved', buttons: ['Save', 'Cancel', 'Don’t Save'], defaultId: 0, cancelId: 1, noLink: true,
          message: files.length === 1 ? `Save ${files[0].name} before ${before}?` : `Save ${files.length} project files before ${before}?`,
          detail: [asked ? error.message : null, files.length === 1 ? null : shown.join('\n') + (more ? `\nand ${more} more` : ''), `Edits that are not saved are lost when ${when}.`].filter(Boolean).join('\n\n') });
        if (response === 0) choice = { save: true, leave };
        else if (response === 2) { leave.push(...files.map(file => file.key)); choice = { leave }; }
        else throw Object.assign(new Error('The quit was cancelled.'), { code: 'QUIT_CANCELLED' });
      }
    }
  };
}
module.exports = { createQuitSettlement, createQuitQuestion };
