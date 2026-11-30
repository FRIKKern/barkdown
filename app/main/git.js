// Read-only git access for code review tabs. Nothing here commits, pushes, or approves.
const { execFile } = require('child_process');

function run(root, args, maxBuffer = 20 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    // quotePath=false keeps accented names as written instead of "\303\245.md" escapes.
    execFile('git', ['-c', 'core.quotePath=false', ...args], { cwd: root, maxBuffer, windowsHide: true }, (error, stdout, stderr) => {
      // stdout rides along: 'diff --no-index' exits 1 whenever the files differ.
      if (error) reject(Object.assign(new Error((stderr || error.message || '').trim() || 'git failed'), { stdout }));
      else resolve(stdout);
    });
  });
}

async function isRepo(root) {
  try { return (await run(root, ['rev-parse', '--is-inside-work-tree'])).trim() === 'true'; } catch { return false; }
}

async function status(root) {
  if (!(await isRepo(root))) return { repo: false };
  const [branch, porcelain] = await Promise.all([
    run(root, ['rev-parse', '--abbrev-ref', 'HEAD']).catch(() => ''),
    run(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all']),
  ]);
  // -z keeps paths unquoted; a rename or copy lists its new path first, then the original as an extra field.
  const entries = porcelain.split('\0');
  const files = [];
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (!entry) continue;
    const code = entry.slice(0, 2);
    files.push({ status: code.trim() || '??', path: entry.slice(3) });
    if (code.includes('R') || code.includes('C')) i++;
  }
  return { repo: true, branch: branch.trim(), files };
}

function parseDiff(raw) {
  const files = [];
  let file = null;
  let hunk = null;
  for (const line of raw.split('\n')) {
    if (line.startsWith('diff --git')) {
      const m = /diff --git a\/(.*?) b\/(.*)$/.exec(line);
      file = { path: m ? m[2] : line, hunks: [], additions: 0, deletions: 0, binary: false };
      files.push(file);
      hunk = null;
    } else if (!file) {
      continue;
    } else if (line.startsWith('Binary files')) {
      file.binary = true;
    } else if (line.startsWith('@@')) {
      const m = /@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)/.exec(line);
      hunk = { header: line, oldStart: m ? Number(m[1]) : 0, newStart: m ? Number(m[2]) : 0, context: m ? m[3].trim() : '', lines: [] };
      file.hunks.push(hunk);
    } else if (hunk && (line.startsWith('+') || line.startsWith('-') || line.startsWith(' ') || line === '')) {
      if (line.startsWith('+++') || line.startsWith('---')) continue;
      const kind = line.startsWith('+') ? 'add' : line.startsWith('-') ? 'del' : 'ctx';
      if (kind === 'add') file.additions++;
      if (kind === 'del') file.deletions++;
      hunk.lines.push({ kind, text: line.slice(1) });
    }
  }
  return files;
}

async function diff(root, options = {}) {
  // A base is a revision, never an option: '--output=x' would make git write a file.
  if (options.base && String(options.base).startsWith('-')) throw Object.assign(new Error('A review base cannot start with a dash'), { code: 'invalid_base' });
  if (!(await isRepo(root))) return { repo: false, files: [] };
  const args = ['diff', '--no-color', '--no-ext-diff'];
  if (options.base) args.push(options.base);
  else if (options.staged) args.push('--cached');
  if (options.path) args.push('--', options.path);
  let raw = await run(root, args);
  const untracked = [];
  if (!options.base && !options.staged) {
    const statusArgs = ['status', '--porcelain=v1', '--untracked-files=all'];
    if (options.path) statusArgs.push('--', options.path);
    const porcelain = await run(root, statusArgs);
    for (const line of porcelain.split('\n')) {
      if (line.startsWith('??')) untracked.push(line.slice(3).replace(/^"|"$/g, ''));
    }
    for (const file of untracked.slice(0, 40)) {
      try { raw += '\n' + (await run(root, ['diff', '--no-color', '--no-index', '--', '/dev/null', file]).catch(e => String(e.stdout || '').startsWith('diff --git') ? e.stdout : '')); } catch {}
    }
  }
  const files = parseDiff(raw);
  const base = options.base || (options.staged ? 'index' : 'working tree');
  return { repo: true, base, target: options.base ? 'working tree' : 'HEAD', files, raw, untracked };
}

async function log(root, limit = 20) {
  if (!(await isRepo(root))) return [];
  const out = await run(root, ['log', `-${limit}`, '--pretty=format:%h%x1f%s%x1f%an%x1f%ad', '--date=short']);
  return out.split('\n').filter(Boolean).map(line => { const [hash, subject, author, date] = line.split('\x1f'); return { hash, subject, author, date }; });
}

// Undo one file the assistant touched: a tracked file goes back to HEAD, an untracked one is removed.
// Confined to the working folder; refuses outside it or when the folder is not a repository.
async function revertFile(root, rel) {
  const path = require('path');
  const fs = require('fs');
  const abs = path.resolve(root, rel);
  const inside = path.relative(root, abs);
  if (!inside || inside === '..' || inside.startsWith('..' + path.sep) || path.isAbsolute(inside)) throw Object.assign(new Error('That path is outside the working folder'), { code: 'outside_folder' });
  if (!(await isRepo(root))) throw Object.assign(new Error('The working folder is not a git repository, so there is no known previous version to restore'), { code: 'not_a_repo' });
  // 'checkout -- file' would restore the staged copy, so a change the agent already added would stay.
  let inHead = true;
  try { await run(root, ['cat-file', '-e', `HEAD:./${inside.split(path.sep).join('/')}`]); } catch { inHead = false; }
  if (inHead) { await run(root, ['checkout', 'HEAD', '--', inside]); return { path: inside, action: 'restored' }; }
  let staged = true;
  try { await run(root, ['ls-files', '--error-unmatch', '--', inside]); } catch { staged = false; }
  // --force: a new file staged and then edited again has staged content unlike both disk and HEAD, which plain 'rm --cached' refuses.
  if (staged) await run(root, ['rm', '--cached', '--force', '--quiet', '--', inside]);
  if (fs.existsSync(abs)) { fs.rmSync(abs, { force: true }); return { path: inside, action: 'removed' }; }
  return { path: inside, action: 'absent' };
}

module.exports = { isRepo, status, diff, log, parseDiff, revertFile };
