// Project files with edits that are not on disk, when Barkdown is asked to quit. They live only in the window
// (tabs/project.js `buffers`), so the quit waits for an answer: save them, leave them, or stay open.
import { basename } from './ui.js';

const plain = error => String(error?.message || error).replace(/^Error invoking remote method '[^']*': /, '').replace(/^(?:Error: )+/, '').replace(/^\[[^\]]*\]\s*/, '').replace(/[.\s]+$/, '');
// The reason without any full path: what is quoted, and the working folder, are cut to their last part.
const reason = (error, root) => plain(error).split(root).join(basename(root)).replace(/'([^']*[\\/][^']*)'/g, (_, at) => `'${basename(at)}'`);
export function createUnsavedFiles({ buffers, write, saved = () => {}, wait = () => new Promise(resolve => setTimeout(resolve, 50)) }) {
  const parts = key => { const at = key.indexOf('::'); return { root: key.slice(0, at), file: key.slice(at + 2) }; };
  const named = key => { const { root, file } = parts(key); return `${basename(root)}/${file}`; };
  const unsaved = () => [...buffers].filter(([, b]) => b.saving || b.draft !== b.saved);
  // choice: nothing, then it only looks. `leave`: the keys the person was shown and chose not to save. `save`: save the rest.
  // null when nothing holds the quit; otherwise the files that do, and why a save did not succeed.
  return async function settle({ save = false, leave = [] } = {}) {
    for (let i = 0; i < 20 && unsaved().some(([, b]) => b.saving); i++) await wait(); // a save under way
    let error = null;
    if (save) {
      for (const [key, b] of unsaved()) {
        if (leave.includes(key)) continue;
        if (b.saving) {
          error ||= b.asking ? `Barkdown is already asking about ${named(key)} in the window. Choose Cancel, then answer there which version to keep.`
            : `An earlier save of ${named(key)} has not finished. Choose Cancel and try again in a moment.`;
          continue;
        }
        const { root, file } = parts(key), text = b.draft; b.saving = true;
        try {
          const result = await write(root, file, text, b.mtime);
          if (result.conflict) {
            b.disk = { missing: Boolean(result.missing), mtime: result.missing ? null : result.mtime, dismissed: false };
            error ||= `${named(key)} ${result.missing ? 'was removed from disk' : 'changed on disk'} since you opened it. Choose Cancel, then Save in the project editor, to decide which version to keep.`;
          } else { b.saved = text; b.mtime = result.mtime; b.disk = null; }
        } catch (failure) { error ||= `${named(key)} could not be saved: ${reason(failure, root)}.`; }
        finally { b.saving = false; }
      }
      saved();
    }
    const left = unsaved().map(([key]) => key).filter(key => !leave.includes(key));
    return left.length ? { files: left.map(key => ({ key, name: named(key) })), error } : null;
  };
}
