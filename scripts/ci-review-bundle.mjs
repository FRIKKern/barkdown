import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const hash = b => crypto.createHash('sha256').update(b).digest('hex');
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const runsRoot = 'docs/visual/runs';
const read = (root, name) => {
  const file = source(root, name);
  if (!fs.lstatSync(file).isFile()) throw Error('Expected an artifact file: ' + name);
  return fs.readFileSync(file);
};
const json = (root, name) => JSON.parse(read(root, name));
// Windows opens a device for a reserved name, also with spaces before an extension ("NUL .png").
function source(root, name) {
  if (typeof name !== 'string' || name.split('/').some(part => !part || part === '.' || part === '..' ||
      /[\\:<>"|?*\x00-\x1f\x7f]|[. ]$/.test(part) || /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]) *(?:\.|$)/i.test(part))) {
    throw Error('Unsafe artifact path: ' + name);
  }
  let cursor=fs.realpathSync(root);
  for (const part of name.split('/')) { cursor=path.join(cursor,part); if(fs.lstatSync(cursor).isSymbolicLink()) throw Error('Symlink artifact: '+name); }
  return cursor;
}
function optional(readValue, fallback) {
  try { return readValue(); }
  catch (error) { if (error.code === 'ENOENT') return fallback; throw error; }
}
const runNames = root => optional(() => fs.readdirSync(source(root, runsRoot), { withFileTypes: true })
  .filter(entry => entry.isDirectory()).map(entry => entry.name), []);
const approvalHash = root => optional(() => hash(read(root, 'docs/visual/approved.json')), null);
function outsideSource(root, output) {
  const base = fs.realpathSync(root), suffix = [];
  let parent = path.resolve(output), real;
  while (!(real = optional(() => fs.realpathSync(parent), null))) {
    if (fs.lstatSync(parent, { throwIfNoEntry: false })) throw Error('Invalid bundle output: ' + parent);
    suffix.unshift(path.basename(parent));
    parent = path.dirname(parent);
  }
  const out = path.join(real, ...suffix);
  const relative = path.relative(base, out);
  if (!relative || (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative))) {
    throw Error('Keep bundle output outside the source tree');
  }
  return out;
}
// A linked image, [![After](screen.png)](full.png), is a link whose text holds an image: both destinations are
// review links. Reading the text only up to its first ] would take the image and lose the outer destination.
const reviewLink = /\[((?:[^[\]]|!\[[^[\]]*\]\([^)]+\))*)\]\(([^)]+)\)/g;
const destinations = text => [...text.matchAll(reviewLink)].flatMap(([, label, link]) => [...destinations(label), link]);
function reviewLinks(name, bytes) {
  return destinations(bytes.toString('utf8')).flatMap(link => {
    if (/^https:\/\//.test(link) || link.startsWith('#')) return [];
    if (/^(?:\/|[\w+.-]+:)|[\\%]/.test(link)) throw Error('Unsafe review link: ' + link);
    return [path.posix.normalize(path.posix.join(path.posix.dirname(name), link.split('#')[0]))];
  });
}
export function prepare(root, output, head) {
  const out=outsideSource(root, output);
  const state={head,startedAt:new Date().toISOString(),runs:runNames(root),approvalHash:approvalHash(root)};
  fs.mkdirSync(out,{recursive:true});
  fs.writeFileSync(path.join(out,'state.json'),JSON.stringify(state,null,2)+'\n',{flag:'wx'});
  return state;
}

export function bundle(root, output, {head,capture,compare}) {
  const out=outsideSource(root, output);
  const state=json(out,'state.json');
  if (typeof state?.head !== 'string' || !Array.isArray(state.runs) || state.runs.some(name => typeof name !== 'string') ||
      (state.approvalHash !== null && !digest(state.approvalHash))) throw Error('Invalid bundle preparation state');
  const target=path.join(out,'artifact');
  const files=new Map();
  const add=(name,expected) => {
    if (!/^docs\/visual\/(runs\/[^/]+\/[^\0]+|approved\.json|reviews\/[^/]+\.json|pending\.json)$/.test(name)) throw Error('Outside visual evidence: '+name);
    const bytes=files.get(name) ?? read(root,name);
    if (expected!==undefined && hash(bytes)!==expected) throw Error('Artifact hash mismatch: '+name);
    files.set(name,bytes); return bytes;
  };
  const media=new Map();
  function manifest(name) {
    if (!/^docs\/visual\/runs\/[^/]+\/manifest\.json$/.test(name)) throw Error('Invalid manifest path');
    if (media.has(name)) return media.get(name);
    const m=JSON.parse(add(name)); const dir=path.posix.dirname(name), frames=new Set();
    if (!Array.isArray(m.shots) || !m.shots.length) throw Error('Empty capture');
    for(const shot of m.shots) {
      if (!Array.isArray(shot.frames) || !shot.frames.length) throw Error('Missing capture frames');
      for(const file of [shot.file,...shot.frames.map(f=>f.file)]) {
        if (typeof file!=='string' || !file.startsWith(dir+'/') || !/\.(png|gif|webm|mp4)$/.test(file) || !/^[a-f0-9]{64}$/.test(m.hashes?.[file]??'')) throw Error('Invalid media reference');
        add(file,m.hashes[file]);
      }
      for(const frame of shot.frames) frames.add(frame.file);
    }
    const result={m,frames};media.set(name,result);return result;
  }
  function report(name, expected) {
    const r=JSON.parse(add(name,expected));
    const dir=path.posix.dirname(name);
    if(r.candidate!==dir+'/manifest.json' || !digest(r.candidateHash)) throw Error('Comparison candidate mismatch');
    const candidate=manifest(r.candidate); add(r.candidate,r.candidateHash);
    const baseline=r.baseline ? manifest(r.baseline) : {frames:new Set()};
    if(!Array.isArray(r.entries)) throw Error('Missing comparison entries');
    const before=new Set(),after=new Set();
    for(const e of r.entries) {
      if(e.before) { if(!baseline.frames.has(e.before)) throw Error('Foreign comparison baseline frame'); before.add(e.before); }
      if(e.after) { if(!candidate.frames.has(e.after)) throw Error('Foreign comparison candidate frame'); after.add(e.after); }
      if(e.diff) { if(!e.diff.startsWith(dir+'/') || !e.diff.endsWith('.png')) throw Error('Foreign difference image');add(e.diff); }
    }
    if(before.size!==baseline.frames.size || after.size!==candidate.frames.size) throw Error('Comparison omits frames');
    return r;
  }
  let failure=null, current=null, status='diagnostic-only';
  try {
    if(head!==state.head) throw Error('Source changed since preparation');
    if(approvalHash(root)!==state.approvalHash) throw Error('Approval changed during capture');
    if(capture!=='success' || compare!=='success') throw Error('Capture/comparison did not succeed');
    const pending=json(root,'docs/visual/pending.json');
    if(typeof pending.run!=='string' || !/^[\w-]+$/.test(pending.run) || state.runs.includes(pending.run)) throw Error('No fresh candidate from this execution');
    current=`${runsRoot}/${pending.run}`;
    const candidate=manifest(current+'/manifest.json');
    if(candidate.m.commit!==head) throw Error('Candidate belongs to another source');
    const comparison=report(current+'/comparison.json');
    const approval=state.approvalHash ? JSON.parse(add('docs/visual/approved.json',state.approvalHash)) : null;
    if(comparison.baseline!==(approval?.manifest??null) || comparison.candidate===approval?.manifest) throw Error('Comparison does not use the approved baseline');
    if(approval) {
      if (!digest(approval.manifestHash) || !digest(approval.reportHash)) throw Error('Missing approval hashes');
      manifest(approval.manifest);add(approval.manifest,approval.manifestHash);
      report(approval.report,approval.reportHash); // Includes direct media of the prior approval's comparison, not its entire history.
      if(approval.reviewPath || approval.reviewHash) {
        if(!digest(approval.reviewHash) || approval.reviewPath!==`docs/visual/reviews/approval-${approval.reviewHash}.json`) throw Error('Invalid approval attestation path');
        const bytes=add(approval.reviewPath,approval.reviewHash);
        const {reviewPath,reviewHash,...attestation}=approval;
        if(!bytes.equals(Buffer.from(JSON.stringify(attestation,null,2)+'\n'))) throw Error('Approval attestation differs');
      }
      if(!approval.reviewer?.trim() || !approval.note?.trim()) throw Error('Missing baseline review');
    }
    add(current+'/README.md');add('docs/visual/pending.json');
    for(const destination of reviewLinks(current+'/README.md', files.get(current+'/README.md'))) {
      if(!files.has(destination)) throw Error('Unpackaged review link: '+destination);
    }
    status='review-ready';
  } catch(error) {
    failure=error.message; files.clear();
    // Only preserve newly created run data as diagnostics. Never upload the old pending run as fresh.
    let newRuns = [];
    try { newRuns = runNames(root).filter(n=>!state.runs.includes(n)); } catch { /* The run directory itself may be unsafe. */ }
    for(const run of newRuns) {
      if(!/^[\w-]+$/.test(run)) continue;
      const visit=dir=>{ for(const item of fs.readdirSync(source(root,dir),{withFileTypes:true})) {
        const name=dir+'/'+item.name;
        if(item.isDirectory()) visit(name);
        else if(item.isFile() && /\.(json|md|png|gif|webm|mp4)$/.test(name)) {try{add(name);}catch{/* Unsafe diagnostics remain in the job workspace, never copied. */}}
      }};
      try { visit(runsRoot+'/'+run); } catch { /* Keep only the diagnostics that were read safely. */ }
    }
  }
  const heading=status==='review-ready'?'Visual candidate review — not approved':'Visual diagnostics — not a review candidate';
  files.set('README.md',Buffer.from(`# ${heading}

Source: \`${head}\`. Capture: ${capture}; comparison: ${compare}.

${status==='review-ready'?`[Open the before/after/difference gallery](${current}/README.md). ${state.approvalHash ? "The approved baseline and its immutable review provenance are included. Prior comparison media directly referenced by that approval are included;" : "No prior approved baseline exists;"} unrelated run history stays in the repository.`:`${failure}

Only partial new-run data is retained. No fresh review or approval is claimed. See the workflow logs for the failed step.`}

[bundle.json](bundle.json) inventories SHA-256 hashes for every packaged file. Source paths in manifests describe the source repository, not additional packaged application code. This artifact cannot approve a visual baseline.
`));
  const inventory={version:1,status,head,capture,compare,failure,files:[...files].map(([name,b])=>({path:name,bytes:b.length,sha256:hash(b)}))};
  fs.mkdirSync(target);
  try {
    for(const [name,bytes] of files) { const dest=path.join(target,name);fs.mkdirSync(path.dirname(dest),{recursive:true});fs.writeFileSync(dest,bytes,{flag:'wx'}); }
    fs.writeFileSync(path.join(target,'bundle.json'),JSON.stringify(inventory,null,2)+'\n',{flag:'wx'});
    verifyBundle(target);
  } catch (error) {
    fs.rmSync(target, { recursive: true, force: true });
    throw error;
  }
  if(failure && capture==='success' && compare==='success') throw Error(failure);
  return {directory:target,status,files:files.size,bytes:inventory.files.reduce((sum,f)=>sum+f.bytes,0)};
}

export function verifyBundle(root) {
  root = fs.realpathSync(root);
  const index=json(root,'bundle.json');
  if (index?.version !== 1 || !['review-ready','diagnostic-only'].includes(index.status) || !Array.isArray(index.files)) throw Error('Invalid bundle index');
  const listed = new Set();
  for(const entry of index.files) {
    if (typeof entry?.path !== 'string' || entry.path === 'bundle.json' || listed.has(entry.path) ||
        !digest(entry.sha256) || !Number.isSafeInteger(entry.bytes) || entry.bytes < 0) throw Error('Invalid bundle entry');
    listed.add(entry.path);
  }
  if (!listed.has('README.md')) throw Error('Missing bundle README');
  for(const entry of index.files) {
    const bytes=read(root,entry.path);
    if(hash(bytes)!==entry.sha256 || bytes.length!==entry.bytes) throw Error('Bundle hash mismatch: '+entry.path);
    if(entry.path.endsWith('.md') && (entry.path==='README.md' || index.status==='review-ready')) {
      for(const target of reviewLinks(entry.path, bytes)) if (target !== 'bundle.json' && !listed.has(target)) throw Error('Missing review link: '+target);
    }
  }
  for (const entry of fs.readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (entry.isDirectory()) continue;
    const name = path.relative(root, path.join(entry.parentPath, entry.name)).split(path.sep).join('/');
    if (!entry.isFile() || (name !== 'bundle.json' && !listed.delete(name))) throw Error('Unlisted bundle file: ' + name);
  }
  if (listed.size) throw Error('Missing indexed bundle file: ' + [...listed][0]);
  return index;
}
if(process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  try {
    const [command, directory, ...extra]=process.argv.slice(2),output=extra.length ? null : directory,root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
    if(command==='verify' && output) { console.log(JSON.stringify({status:verifyBundle(output).status})); }
    else if(output && ['prepare','pack'].includes(command)) {
      const head=execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim();
      console.log(JSON.stringify(command==='prepare'?prepare(root,output,head):bundle(root,output,{head,capture:process.env.CAPTURE_OUTCOME,compare:process.env.COMPARE_OUTCOME})));
    } else { console.error('Usage: node scripts/ci-review-bundle.mjs prepare|pack <outside-source-directory> | verify <extracted-artifact>');process.exitCode=2; }
  } catch(error) { console.error(error.message);process.exitCode=1; }
}
