// Build-time payload ownership. Never inspect or copy an installed PostgreSQL data directory.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
export const programs = ['initdb', 'pg_ctl', 'postgres', 'psql', 'createdb', 'pg_dump', 'pg_restore'];
export const licenses = ['server_license.txt', 'commandlinetools_3rd_party_licenses.txt', 'pgAdmin_license.txt', 'pgAdmin_3rd_party_licenses.txt', 'StackBuilder_3rd_party_licenses.txt'];
export function sha256(file) {
  const hash = crypto.createHash('sha256'), chunk = Buffer.alloc(64 * 1024);
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0));
  try {
    if (!fs.fstatSync(fd).isFile()) throw new Error('SHA256 input must be a regular file: ' + file);
    let bytes;
    while ((bytes = fs.readSync(fd, chunk)) !== 0) hash.update(chunk.subarray(0, bytes));
    return hash.digest('hex');
  } finally { fs.closeSync(fd); }
}
const requireFile = file => { if (!fs.lstatSync(file).isFile()) throw new Error('Required regular file missing: ' + file); };
const entries = dir => fs.readdirSync(dir, { recursive: true, withFileTypes: true });
const databaseState = /^(PG_VERSION|postmaster\.pid|pg_control|pg_wal|pg_xact)$/i;
export function assertNoDatabaseState(directory, tree = entries(directory)) {
  if (tree.some(entry => databaseState.test(entry.name))) throw new Error('Database state is not a build input');
}
export function unusedDestination(destination) {
  const absolute = path.resolve(destination);
  // Refuse even an empty existing destination: interrupted attempts remain reviewable.
  try {
    fs.lstatSync(absolute);
    throw new Error('Output already exists; nothing is overwritten: ' + absolute);
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  for (let current = path.dirname(absolute); ; current = path.dirname(current)) {
    try { if (fs.lstatSync(current).isSymbolicLink()) throw new Error('Output cannot traverse a link: ' + current); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (current === path.dirname(current)) break;
  }
  return absolute;
}
// One order on every machine. localeCompare without a locale follows the host's language: a Czech host sorts "ch"
// after "h" (America/Chicago after America/Hermosillo), so a reviewed inventory from one machine would not match the
// same files on another. English collation is the order inventories already have on English hosts.
const byPath = new Intl.Collator('en').compare;
export function inventory(directory) {
  return fs.readdirSync(directory, { recursive: true, withFileTypes: true }).filter(e => e.isFile()).map(e => {
    const file = path.join(e.parentPath, e.name);
    return { path: path.relative(directory, file).split(path.sep).join('/'), bytes: fs.statSync(file).size, sha256: sha256(file) };
  }).sort((a,b) => byPath(a.path, b.path));
}
export function copyWindowsPayload(source, destination) {
  if (!fs.lstatSync(source).isDirectory()) throw new Error('Windows payload root must be a directory');
  source = fs.realpathSync(source);
  const out = unusedDestination(destination);
  if (inside(source, out)) throw new Error('Output and PostgreSQL source must be separate');
  // A distributable payload must not carry links back into a build host.
  for (const dir of ['bin', 'lib', 'share']) {
    const base = path.join(source, dir);
    if (!fs.lstatSync(base).isDirectory() || entries(base).some(e => !e.isFile() && !e.isDirectory())) throw new Error('Windows payload requires regular files and directories');
  }
  for (const file of [...programs.map(p => `bin/${p}.exe`), ...licenses, ...['citext','pg_trgm','pgcrypto'].flatMap(e => [`lib/${e}.dll`, `share/extension/${e}.control`])]) requireFile(path.join(source, file));
  const dlls = fs.readdirSync(path.join(source, 'bin')).filter(n => n.toLowerCase().endsWith('.dll'));
  if (!dlls.includes('libpq.dll')) throw new Error('Required libpq.dll is missing');
  for (const name of dlls) requireFile(path.join(source, 'bin', name));
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.mkdirSync(out);
  fs.mkdirSync(path.join(out, 'bin'));
  for (const name of [...programs.map(p => p + '.exe'), ...dlls]) fs.copyFileSync(path.join(source, 'bin', name), path.join(out, 'bin', name), fs.constants.COPYFILE_EXCL);
  for (const dir of ['lib','share']) fs.cpSync(path.join(source, dir), path.join(out, dir), { recursive: true, errorOnExist: true, force: false });
  for (const name of licenses) fs.copyFileSync(path.join(source, name), path.join(out, name), fs.constants.COPYFILE_EXCL);
  return inventory(out);
}
function inside(parent, child) {
  const relative = path.relative(parent, child);
  return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}

export function attachPostgres(release, postgres) {
  if (!fs.lstatSync(postgres).isDirectory()) throw new Error('PostgreSQL bundle root must be a directory');
  postgres = fs.realpathSync(postgres);
  const markFile = path.join(release, 'barkdown-release.json');
  const pgFile = path.join(postgres, 'barkdown-postgres.json');
  const target = unusedDestination(path.join(release, 'postgres'));
  if (inside(postgres, target)) throw new Error('Release and PostgreSQL source must be separate');
  requireFile(markFile); requireFile(pgFile);
  const mark = JSON.parse(fs.readFileSync(markFile, 'utf8'));
  const pg = JSON.parse(fs.readFileSync(pgFile, 'utf8'));
  if (mark?.version !== 1 || pg?.version !== 1 || !['x64', 'arm64'].includes(pg.arch)) throw new Error('Unsupported runtime metadata');
  if (mark.platform !== pg.platform || mark.arch !== pg.arch || !['darwin','linux','win32'].includes(pg.platform)) throw new Error('PostgreSQL platform/architecture does not match release');
  const win = pg.platform === 'win32';
  const bin = path.join(postgres, 'bin');
  if (!fs.lstatSync(bin).isDirectory()) throw new Error('PostgreSQL bin must be a directory');
  for (const name of programs) requireFile(path.join(bin, name + (win ? '.exe' : '')));
  // Windows executables need DLLs beside them; only extra programs are filtered.
  const include = from => {
    if (path.dirname(from) !== bin || fs.lstatSync(from).isDirectory()) return true;
    const name = path.basename(from);
    return win ? !name.toLowerCase().endsWith('.exe') || programs.includes(name.slice(0,-4)) : programs.includes(name);
  };
  const tree = entries(postgres);
  assertNoDatabaseState(postgres, tree);
  for (const entry of tree) {
    if (entry.isFile() || entry.isDirectory()) continue;
    const file = path.join(entry.parentPath, entry.name);
    if (entry.isSymbolicLink() && !win) {
      if (!include(file)) continue;
      const link = fs.readlinkSync(file);
      const destination = path.resolve(entry.parentPath, link);
      if (!path.isAbsolute(link) && inside(postgres, destination) && include(destination) && inside(postgres, fs.realpathSync(file))) continue;
    }
    throw new Error('Unsupported file or link in PostgreSQL bundle: ' + file);
  }
  fs.mkdirSync(target);
  fs.cpSync(postgres, target, { recursive: true, verbatimSymlinks: true, force: false, errorOnExist: true, filter: include });
  fs.writeFileSync(markFile, JSON.stringify({ ...mark, postgres: { ...pg, programs } }, null, 2) + '\n');
  return target;
}
