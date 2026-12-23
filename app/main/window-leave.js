// Closing the window (a Mac keeps Barkdown running without one) and reloading it. The notes and project files that are
// not saved live in the page, so both ask the same question as a quit first (quit-settlement.js). A window that cannot
// answer can still be closed or reloaded: the person is told and decides.
function createWindowLeave({ ask, settlement, dialog, getWindow, busy = () => false, limitMs = 10000 }) {
  let leaving = false, cleared = null;
  // The new page is there, or did not come. Until then a second Reload would ask a page that cannot answer yet. Never
  // longer than the limit: a quit is refused meanwhile, and must not be for good.
  function settledLoad(contents) {
    return new Promise(resolve => {
      const names = ['did-finish-load', 'did-fail-load', 'render-process-gone', 'destroyed'];
      const end = (...args) => { if (args[4] === false) return; clearTimeout(timer); for (const name of names) contents.removeListener(name, end); resolve(); }; // not a frame inside the page
      const timer = setTimeout(end, limitMs);
      for (const name of names) contents.on(name, end);
    });
  }
  async function leave(kind) {
    const window = getWindow();
    if (leaving || busy() || !window || window.isDestroyed()) return;
    leaving = true;
    const go = async () => {
      if (window.isDestroyed()) return;
      if (kind === 'close') { cleared = window; window.close(); return; }
      settlement.done();
      const loaded = settledLoad(window.webContents); window.webContents.reload(); await loaded;
    };
    try {
      // The page of a window that has crashed holds nothing any more.
      if (!window.webContents.isCrashed()) await ask(kind);
      await go();
    } catch (error) {
      if (error.code === 'QUIT_CANCELLED' || window.isDestroyed()) return;
      const { response } = await dialog.showMessageBox(window, { type: 'warning', title: 'Not everything is saved', buttons: ['Keep Open', kind === 'close' ? 'Close Anyway' : 'Reload Anyway'], defaultId: 0, cancelId: 0, noLink: true,
        message: 'Barkdown could not verify that everything in this window is saved.', detail: `${error.message}\n\nWords that are not saved may be lost.` });
      if (response === 1) await go();
    } finally { leaving = false; settlement.done(); }
  }
  // The window's close event on a Mac.
  function closing(event) { if (cleared && cleared === getWindow()) return; event.preventDefault(); void leave('close'); }
  return Object.freeze({ closing, reload: () => leave('reload'), leaving: () => leaving });
}
module.exports = { createWindowLeave };
