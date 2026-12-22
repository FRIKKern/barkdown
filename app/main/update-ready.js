// Whether an update may install now, and the prepared copy it needs (main/updates.js). An install closes the
// application, so it waits while an assistant works and while any note, file or message is not saved. `ready` changes
// nothing: it settles the open notes as a quit does, lets the window go again and throws the reason when something
// is left. `take` prepares the profile for its export and always releases it, also when the export did not start.
function createUpdateReady({ profileId, localEnabled, paused, working, settlement, check, preparation, take, said = () => {}, log = () => {} }) {
  async function ready() {
    const id = profileId();
    if (id && paused(id)) throw new Error('This library is paused.');
    const work = working(id); if (work) throw new Error(work);
    const notes = await settlement.settle(); settlement.release();
    if (notes.some(note => note.saved !== true)) throw new Error('A note is not saved yet.');
    if (id) await check(id);
  }
  async function prepared(versions) {
    const id = profileId();
    if (!id || !localEnabled()) return take(versions);
    try {
      await preparation().prepare(id);
      const marker = await take(versions);
      // Settings › About names the copy; the notice an export leaves for the next launch would only be in the way.
      try { said(id); } catch (error) { log(`[updates] export notice kept: ${error.message}`); }
      return marker;
    }
    catch (error) {
      try { if (preparation().inspect(id)?.phase !== 'aborted') await preparation().abort(id); }
      catch (cleanup) { log(`[updates] preparation not released: ${cleanup.message}`); }
      throw error;
    }
  }
  return Object.freeze({ ready, take: prepared });
}
module.exports = { createUpdateReady };
