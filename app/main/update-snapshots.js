// The copy of the profile taken before an update installs (docs/RELEASE.md, phase 3), kept in the application's own
// folder, one at a time; a marker names it so Settings › About can point at it after the restart, whether or not the
// new version opened the profile. With a local runtime it is an ordinary export, which Settings › Profile imports.
// Without one the notes live on a server and there is no database to dump: the profile's folder is copied as it is.
const fs = require('node:fs');
const path = require('node:path');
const { atomicWrite } = require('./atomic-write');
function createUpdateSnapshots({ userData, localEnabled, portable, profileId, storeDir, trash = async () => {}, now = () => new Date().toISOString(), log = () => {} }) {
  const markerFile = () => path.join(userData(), 'update-snapshot.json'), parent = () => path.join(userData(), 'update-snapshots');
  const present = m => m.kind === 'files' ? fs.existsSync(m.folder) : fs.existsSync(path.join(m.folder, 'manifest.json'));
  function current() { try { const m = JSON.parse(fs.readFileSync(markerFile(), 'utf8')); return m?.version === 1 && present(m) ? m : null; } catch { return null; } }
  function copyFiles(from, name) {
    const folder = path.join(parent(), name), partial = folder + '.partial';
    fs.mkdirSync(parent(), { recursive: true });
    if (fs.existsSync(folder) || fs.existsSync(partial)) throw new Error('A copy with this name already exists');
    // A clone on APFS: no time and no space until one side changes. Sockets and links are not the profile's content.
    try { fs.cpSync(from, partial, { recursive: true, errorOnExist: true, force: false, mode: fs.constants.COPYFILE_FICLONE, preserveTimestamps: true,
      filter: file => { const stat = fs.lstatSync(file); return stat.isFile() || stat.isDirectory(); } });
    fs.renameSync(partial, folder); } // the finished name means a finished copy
    catch (error) { fs.rmSync(partial, { recursive: true, force: true }); throw error; } // only what this run made
    return folder;
  }
  const write = marker => atomicWrite(markerFile(), JSON.stringify(marker, null, 2) + '\n', { assertOwned: () => {} });
  async function take({ from, to }, id = profileId()) {
    if (!id) return null; // the single legacy library of a development launch
    const earlier = current(), at = now(), local = localEnabled();
    const name = `Before Barkdown ${to} - ${at.slice(0, 19).replace('T', ' ').replace(/:/g, '')}`;
    if (local && !portable()) throw new Error('This library cannot be exported');
    const folder = local ? (await portable().exportTo(id, parent(), { name })).folder : copyFiles(storeDir(id), name);
    const marker = { version: 1, kind: local ? 'export' : 'files', from, to, profileId: id, folder, at };
    // A copy nothing points at would only take space. The earlier copy and its marker are untouched until here.
    try { write(marker); }
    catch (error) {
      if (local) await trash(folder).catch(() => {}); else { fs.renameSync(folder, folder + '.partial'); fs.rmSync(folder + '.partial', { recursive: true, force: true }); }
      throw error;
    }
    if (earlier && earlier.folder !== marker.folder) { try { await trash(earlier.folder); } catch (error) { log(`[updates] earlier snapshot kept: ${error.message}`); } }
    return marker;
  }
  // The update this copy was made for is given to macOS now.
  function tried() { const marker = current(); if (!marker) return null; const next = { ...marker, tried: true }; write(next); return next; }
  return Object.freeze({ current, take, tried });
}
module.exports = { createUpdateSnapshots };
