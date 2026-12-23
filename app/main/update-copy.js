// The copy of the profiles before an update installs (docs/RELEASE.md, phase 3). It is taken after Barkdown has shut
// down, when nothing writes and the databases have stopped: every profile's folder as it is, notes, databases and
// all. On APFS it is a clone, so it takes a moment and next to no space. A library belongs to the folder it was made
// in, so the way back puts this content into that folder (scripts/profiles-way-back.sh). 
// One copy is kept, the last from a library that worked; the one before it goes when the new one is complete and
// checked. A library that did not work, or had lost its notes, when the person pressed Restart now is copied too, but costs no earlier copy:
// `update-snapshot.json` names them (`earlier`) until an update from a library that works clears them away.
//
// `update-attempt.json` is the record of the last try: written before anything is copied, with the reason when it
// did not install. A half copy it names is removed at the next start; nobody is asked about it.
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { atomicWrite } = require('./atomic-write');
const LIMIT_MS = 3 * 60 * 1000, STOP_MS = 20 * 1000, SPARE = 1024 ** 3;
const problem = (message, detail) => Object.assign(new Error(message), { detail });
// macOS clones with cp -c. Node's copyFile never does on a Mac: asked for a clone it makes a whole copy.
const cloneTree = (from, to, signal) => new Promise((resolve, reject) => execFile('/bin/cp', ['-cRp', from, to], { signal }, error => error ? reject(error) : resolve()));
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const alive = pid => { try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; } };

function createUpdateCopy({ userData, profiles, trash = async () => {}, now = () => new Date().toISOString(), log = () => {}, files = { copyFile: fs.promises.copyFile, cloneTree, statfsSync: fs.statfsSync, platform: process.platform }, running = alive, limitMs = LIMIT_MS, stopMs = STOP_MS }) {
  const inData = name => path.join(userData(), name), parent = () => inData('update-snapshots');
  const read = name => { try { const value = JSON.parse(fs.readFileSync(inData(name), 'utf8')); return value?.version === 1 ? value : null; } catch { return null; } };
  const write = (name, value) => atomicWrite(inData(name), JSON.stringify(value, null, 2) + '\n', { assertOwned: () => {} });
  // Only a folder this module names is ever removed: directly in its own folder, never through a link.
  const own = folder => typeof folder === 'string' && path.dirname(folder) === parent() && /^Before Barkdown .+/.test(path.basename(folder));
  const remove = async folder => { if (own(folder)) await fs.promises.rm(folder, { recursive: true, force: true }); };
  const attempt = () => read('update-attempt.json');
  function current() { const m = read('update-snapshot.json'); return m && fs.existsSync(m.kind === 'profiles' ? m.folder : path.join(m.folder, 'manifest.json')) ? m : null; }

  // Every folder, file and link under root. Sockets are not content.
  function list(root) {
    const all = [];
    const walk = relative => { for (const entry of fs.readdirSync(path.join(root, relative), { withFileTypes: true })) {
      const name = path.join(relative, entry.name);
      if (entry.isDirectory()) { all.push({ name, kind: 'folder' }); walk(name); }
      else if (entry.isSymbolicLink()) all.push({ name, kind: 'link', size: fs.readlinkSync(path.join(root, name)).length });
      else if (entry.isFile()) all.push({ name, kind: 'file', size: fs.lstatSync(path.join(root, name)).size });
    } };
    walk(''); return all;
  }
  const databases = all => all.filter(item => path.basename(item.name) === 'PG_VERSION' && all.some(other => other.name === path.join(path.dirname(item.name), 'global'))).map(item => path.dirname(item.name));
  // Postgres removes its pid file when it has stopped. One left by a crash names a process that is gone.
  async function databasesStopped(root, signal) {
    const until = Date.now() + stopMs;
    for (;;) {
      const open = databases(list(root)).filter(folder => { let pid; try { pid = Number(fs.readFileSync(path.join(root, folder, 'postmaster.pid'), 'utf8').split('\n')[0]); } catch (error) { if (error.code === 'ENOENT') return false; throw error; } return !(pid > 0) || running(pid); });
      if (!open.length) return;
      if (Date.now() >= until) throw problem('The database with your notes did not stop in time.', open.join(', '));
      signal.throwIfAborted(); await wait(250);
    }
  }
  const free = () => { const s = files.statfsSync(parent()); return s.bavail * s.bsize; };
  const full = detail => problem('There is not enough free space for a copy of your notes.', detail);
  // A Mac starts from an APFS disk. A disk of the same kind clones within itself.
  const clones = source => files.platform === 'darwin' && files.statfsSync(parent()).type === files.statfsSync('/').type && fs.statSync(source).dev === fs.statSync(parent()).dev;
  async function copyAll(from, to, all, signal) {
    let done = 0;
    fs.mkdirSync(to, { recursive: true, mode: 0o700 });
    for (const item of all) {
      signal.throwIfAborted();
      const source = path.join(from, item.name), target = path.join(to, item.name);
      if (item.kind === 'folder') { fs.mkdirSync(target); fs.chmodSync(target, fs.statSync(source).mode & 0o7777); }
      else if (item.kind === 'link') fs.symlinkSync(fs.readlinkSync(source), target);
      else await files.copyFile(source, target, fs.constants.COPYFILE_EXCL);
      if (++done % 200 === 0 && free() < SPARE / 2) throw full('the disk was filling up');
    }
  }
  function verify(from, to, all) {
    const print = items => items.map(item => `${item.kind} ${item.size ?? ''} ${item.name}`).sort().join('\n');
    if (print(list(to)) !== print(all)) throw problem('The copy of your notes was not complete.', 'files or sizes differ');
    if (print(list(from)) !== print(all)) throw problem('Your notes changed while they were copied.', 'the source changed');
    for (const folder of databases(all)) if (fs.readFileSync(path.join(to, folder, 'PG_VERSION'), 'utf8') !== fs.readFileSync(path.join(from, folder, 'PG_VERSION'), 'utf8')) throw problem('The copy of your notes was not complete.', 'PG_VERSION differs in ' + folder);
  }
  const stopped = signal => new Promise(resolve => signal.aborted ? resolve() : signal.addEventListener('abort', resolve, { once: true }));
  // The new copy is safe and named. Clearing the earlier ones waits for nobody: what is left is named for the next time.
  async function clear(marker, signal) {
    const left = [...marker.earlier];
    for (const copy of marker.earlier) {
      if (signal.aborted) break;
      // An older version of Barkdown kept an export here, which a person can import: that one goes to the trash.
      const work = Promise.resolve().then(() => copy.kind === 'profiles' ? remove(copy.folder) : trash(copy.folder)).catch(error => log(`[updates] earlier copy kept: ${error.message}`));
      await Promise.race([work, stopped(signal)]);
      if (!fs.existsSync(copy.folder)) left.splice(left.indexOf(copy), 1);
    }
    const now = { ...marker, earlier: left };
    if (left.length < marker.earlier.length) try { write('update-snapshot.json', now); } catch (error) { log(`[updates] ${error.message}`); }
    return now;
  }
  // How many notes an earlier copy says the profile had; an export from an older version says it in its manifest.
  function held(copy, profile) {
    if (copy.notes) return copy.notes.profile === profile ? copy.notes.count : 0;
    try { const m = JSON.parse(fs.readFileSync(path.join(copy.folder, 'manifest.json'), 'utf8')); return m.profile.id === profile ? m.counts.papers + (m.counts.drafts || 0) : 0; } catch { return 0; }
  }
  // works and notes: what the library said when the person asked (update-ready.js). Not told means it did not work, and
  // neither does one that has no notes left where an earlier copy had some.
  async function take({ from, to }, { signal = new AbortController().signal, works = false, notes = null } = {}) {
    const limit = AbortSignal.timeout(limitMs), either = AbortSignal.any([signal, limit]);
    const at = now(), source = profiles(), folder = path.join(parent(), `Before Barkdown ${to} - ${at.slice(0, 19).replace('T', ' ').replace(/:/g, '')}`), partial = folder + '.partial';
    let started = false;
    try {
      write('update-attempt.json', { version: 1, from, to, at, partial, reason: null });
      await databasesStopped(source, either);
      const all = list(source), bytes = all.reduce((sum, item) => sum + (item.kind === 'file' ? item.size : 0), 0);
      fs.mkdirSync(parent(), { recursive: true });
      const clone = clones(source), needed = SPARE + (clone ? 0 : bytes * 1.2);
      log(`[updates] ${clone ? 'cloning' : 'copying'} ${all.length} items, ${bytes} bytes`);
      if (free() < needed) throw full(`${needed} bytes needed, ${free()} free`);
      if (fs.existsSync(folder) || fs.existsSync(partial)) throw problem('The copy of your notes could not be made.', 'the name is taken');
      started = true;
      await (clone ? files.cloneTree(source, partial, either) : copyAll(source, partial, all, either));
      verify(source, partial, all);
      either.throwIfAborted();
      fs.renameSync(partial, folder); // the finished name means a finished copy
      const last = read('update-snapshot.json'), { earlier: older = [], ...before } = last || {};
      const earlier = [before, ...older].filter(copy => typeof copy.folder === 'string' && fs.existsSync(copy.folder));
      const marker = { version: 1, kind: 'profiles', from, to, folder, at, works: works && !(notes?.count === 0 && earlier.some(copy => held(copy, notes.profile) > 0)), notes, files: all.filter(item => item.kind === 'file').length, bytes, earlier };
      try { write('update-snapshot.json', marker); } catch (error) { await remove(folder); throw error; }
      return marker.works ? await clear(marker, either) : marker;
    } catch (error) {
      if (started) await remove(partial).catch(cleanup => log(`[updates] half copy kept until the next start: ${cleanup.message}`));
      if (signal.aborted) throw problem('Barkdown was closed before it was done.');
      if (limit.aborted) throw problem('The copy of your notes took too long.');
      throw error.detail ? error : problem(error.code === 'ENOSPC' || started && free() < SPARE / 2 ? full().message : 'The copy of your notes could not be made.', `${error.code || ''} ${error.message}`);
    }
  }
  function failed(reason) { try { const last = attempt(); if (last) write('update-attempt.json', { ...last, reason }); } catch (error) { log(`[updates] reason not kept: ${error.message}`); } }
  // At start: a half copy left by a power cut or a forced quit.
  async function tidy() { const partial = attempt()?.partial; if (partial?.endsWith('.partial') && own(partial) && fs.existsSync(partial)) { await remove(partial); log('[updates] a half copy from the last try was removed'); } }
  return Object.freeze({ current, attempt, take, failed, tidy });
}
module.exports = { createUpdateCopy };
