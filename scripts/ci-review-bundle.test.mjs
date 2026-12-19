import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import { prepare,bundle,verifyBundle } from './ci-review-bundle.mjs';
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'barkdown-review-bundle-'));
let count=0;
function fixture() {
  const scope=path.join(root,String(++count)), source=path.join(scope,'source'), out=path.join(scope,'out');
  fs.mkdirSync(source,{recursive:true});
  const write=(name,value)=>{const file=path.join(source,name);fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,typeof value==='string'?value:JSON.stringify(value,null,2)+'\n');};
  function capture(run,head,base=null) {
    const dir='docs/visual/runs/'+run, frame=dir+'/screen.png',gif=dir+'/motion.gif';
    write(frame,'png '+run);write(gif,'gif '+run);
    const m={commit:head,shots:[{file:gif,frames:[{file:frame}]}],hashes:{[frame]:hash('png '+run),[gif]:hash('gif '+run)}};
    write(dir+'/manifest.json',m);
    write(dir+'/comparison.json',{candidate:dir+'/manifest.json',candidateHash:hash(fs.readFileSync(path.join(source,dir+'/manifest.json'))),baseline:base?'docs/visual/runs/'+base+'/manifest.json':null,entries:[{before:base?'docs/visual/runs/'+base+'/screen.png':null,after:frame,diff:null}]});
    write(dir+'/README.md',`![After](screen.png)\n![Motion](motion.gif)\n${base?'![Before](../'+base+'/screen.png)':''}`);
  }
  capture('baseline','old');capture('unrelated','ancient');
  const a={manifest:'docs/visual/runs/baseline/manifest.json',report:'docs/visual/runs/baseline/comparison.json',reviewer:'Fixture reviewer',note:'Unit fixture only',reviewedAt:'2026-09-24'};
  a.manifestHash=hash(fs.readFileSync(path.join(source,a.manifest)));a.reportHash=hash(fs.readFileSync(path.join(source,a.report)));
  const attestation=JSON.stringify(a,null,2)+'\n',reviewHash=hash(attestation),reviewPath='docs/visual/reviews/approval-'+reviewHash+'.json';
  write(reviewPath,attestation);write('docs/visual/approved.json',{...a,reviewPath,reviewHash});write('docs/visual/pending.json',{run:'baseline'});
  prepare(source,out,'new');
  const fresh=()=>{capture('candidate','new','baseline');write('docs/visual/pending.json',{run:'candidate'});};
  const pack=()=>bundle(source,out,{head:'new',capture:'success',compare:'success'});
  return {source,out,write,fresh,pack};
}
const ok=fixture();ok.fresh();const before=fs.readFileSync(path.join(ok.source,'docs/visual/approved.json'));const result=ok.pack();
assert.equal(result.status,'review-ready');const index=verifyBundle(result.directory);
assert(!index.files.some(f=>f.path.includes('unrelated')));
assert(index.files.some(f=>f.path.includes('reviews/approval-')));
assert.deepEqual(fs.readFileSync(path.join(ok.source,'docs/visual/approved.json')),before);
const extracted=path.join(root,'extracted');fs.cpSync(result.directory,extracted,{recursive:true});verifyBundle(extracted);
fs.appendFileSync(path.join(extracted,'docs/visual/runs/candidate/screen.png'),'bad');assert.throws(()=>verifyBundle(extracted),/hash mismatch/);
assert.throws(()=>ok.pack(),/EEXIST/);
assert.throws(()=>prepare(ok.source,ok.source,'new'),/outside the source tree/);
for(const [name,mutate,pattern] of [
 ['stale',()=>{},/fresh candidate/],
 ['tampered-media',f=>{f.fresh();f.write('docs/visual/runs/candidate/screen.png','bad');},/hash mismatch/],
 ['missing-media',f=>{f.fresh();fs.renameSync(path.join(f.source,'docs/visual/runs/candidate/screen.png'),path.join(f.source,'retained-screen.png'));},/ENOENT/],
 ['broken-link',f=>{f.fresh();f.write('docs/visual/runs/candidate/README.md','![Lost](missing.png)');},/Unpackaged review link/],
 ['escape',f=>{f.fresh();const file='docs/visual/runs/candidate/manifest.json';const m=JSON.parse(fs.readFileSync(path.join(f.source,file)));m.shots[0].file='docs/visual/runs/candidate/../../secret.gif';m.hashes[m.shots[0].file]=hash('x');f.write(file,m);},/Unsafe artifact path/],
 ['device-space-0',f=>{f.fresh();const file='docs/visual/runs/candidate/manifest.json';const m=JSON.parse(fs.readFileSync(path.join(f.source,file)));m.shots[0].file='docs/visual/runs/candidate/NUL .gif';m.hashes[m.shots[0].file]=hash('x');f.write(file,m);},/Unsafe artifact path/],
 ['device-space-1',f=>{f.fresh();const file='docs/visual/runs/candidate/manifest.json';const m=JSON.parse(fs.readFileSync(path.join(f.source,file)));m.shots[0].file='docs/visual/runs/candidate/com1  .gif';m.hashes[m.shots[0].file]=hash('x');f.write(file,m);},/Unsafe artifact path/],
 ['device-space-2',f=>{f.fresh();const file='docs/visual/runs/candidate/manifest.json';const m=JSON.parse(fs.readFileSync(path.join(f.source,file)));m.shots[0].file='docs/visual/runs/candidate/LPT³ .gif';m.hashes[m.shots[0].file]=hash('x');f.write(file,m);},/Unsafe artifact path/],
 ['omitted-frame',f=>{f.fresh();const file='docs/visual/runs/candidate/comparison.json';const r=JSON.parse(fs.readFileSync(path.join(f.source,file)));r.entries=[];f.write(file,r);},/omits frames/],
 ['tampered-attestation',f=>{f.fresh();const a=JSON.parse(fs.readFileSync(path.join(f.source,'docs/visual/approved.json')));f.write(a.reviewPath,'{}');},/hash mismatch/],
 ['symlink',f=>{f.fresh();const outside=path.join(f.out,'outside');fs.mkdirSync(outside);fs.writeFileSync(path.join(outside,'evil.png'),'x');fs.symlinkSync(outside,path.join(f.source,'docs/visual/runs/candidate/junction'),'junction');const file='docs/visual/runs/candidate/manifest.json',m=JSON.parse(fs.readFileSync(path.join(f.source,file)));m.shots[0].file='docs/visual/runs/candidate/junction/evil.png';m.hashes[m.shots[0].file]=hash('x');f.write(file,m);},/Symlink/],
 ['changed-approval',f=>{f.fresh();f.write('docs/visual/approved.json',{});},/Approval changed/],
 ['wrong-head',f=>{f.fresh();const file='docs/visual/runs/candidate/manifest.json';const m=JSON.parse(fs.readFileSync(path.join(f.source,file)));m.commit='another';f.write(file,m);},/another source/],
]) {
 const f=fixture();mutate(f);assert.throws(()=>f.pack(),pattern,name);
 assert.equal(verifyBundle(path.join(f.out,'artifact')).status,'diagnostic-only',name);
}
const failed=fixture();failed.fresh();const diag=bundle(failed.source,failed.out,{head:'new',capture:'failure',compare:'skipped'});
assert.equal(diag.status,'diagnostic-only');assert(!verifyBundle(diag.directory).files.some(f=>f.path.includes('/baseline/')));
console.log('Review bundle: self-contained media/provenance, extraction, hashes, stale capture, escapes, missing media, approval changes, overwrite refusal and diagnostics passed.');

test('prepare and pack reject output aliases that resolve into the source tree', () => {
  const f = fixture();
  const alias = path.join(f.out, 'alias');
  fs.symlinkSync(f.source, alias, 'junction');
  const nested = path.join(alias, 'nested', 'out');
  assert.throws(() => prepare(f.source, nested, 'new'), /outside the source tree/);
  assert.throws(() => bundle(f.source, nested, { head: 'new' }), /outside the source tree/);
  assert.equal(fs.existsSync(path.join(f.source, 'nested')), false);
});

test('candidate or approval without a binding hash publishes diagnostics only', () => {
  for (const [file, key] of [['docs/visual/runs/candidate/comparison.json', 'candidateHash'],
    ['docs/visual/approved.json', 'reportHash'], ['docs/visual/approved.json', 'manifestHash']]) {
    const f = fixture();
    f.fresh();
    const row = JSON.parse(fs.readFileSync(path.join(f.source, file)));
    delete row[key];
    f.write(file, row);
    if (file.endsWith('approved.json')) {
      const snapshot = JSON.parse(fs.readFileSync(path.join(f.out, 'state.json')));
      snapshot.approvalHash = hash(fs.readFileSync(path.join(f.source, file)));
      fs.writeFileSync(path.join(f.out, 'state.json'), JSON.stringify(snapshot));
    }
    assert.throws(() => f.pack(), /Comparison candidate mismatch|Missing approval hashes/);
    assert.equal(verifyBundle(path.join(f.out, 'artifact')).status, 'diagnostic-only');
  }
});

test('verify requires every artifact to appear exactly once in the index', () => {
  const f = fixture(); f.fresh();
  const { directory } = f.pack(), filename = path.join(directory, 'bundle.json');
  const index = verifyBundle(directory);
  for (const [changed, error] of [
    [{ ...index, version: 2 }, /Invalid bundle index/],
    [{ ...index, files: [] }, /Missing bundle README/],
    [{ ...index, files: [...index.files, index.files[0]] }, /Invalid bundle entry/],
    [{ ...index, files: index.files.filter(entry => !entry.path.endsWith('/screen.png')) }, /Missing review link/],
    [{ ...index, files: index.files.filter(entry => !entry.path.includes('reviews/approval-')) }, /Unlisted bundle file/],
  ]) {
    fs.writeFileSync(filename, JSON.stringify(changed));
    assert.throws(() => verifyBundle(directory), error);
  }
  const readme = index.files.find(entry => entry.path === 'README.md');
  fs.writeFileSync(filename, JSON.stringify({ ...index, files: [...index.files, { ...readme, path: 'readme.md' }] }));
  assert.throws(() => verifyBundle(directory), /ENOENT|Missing indexed bundle file/);
  fs.writeFileSync(filename, JSON.stringify(index));
  fs.writeFileSync(path.join(directory, 'extra'), 'unlisted');
  assert.throws(() => verifyBundle(directory), /Unlisted bundle file/);
});

test('an interrupted artifact write leaves the preparation reusable', t => {
  const f = fixture(); f.fresh();
  const index = path.join(fs.realpathSync(f.out), 'artifact', 'bundle.json');
  const writeFile = fs.writeFileSync;
  const mock = t.mock.method(fs, 'writeFileSync', (name, ...args) => {
    if (name === index) throw Error('fixture write failure');
    return writeFile(name, ...args);
  });
  assert.throws(() => f.pack(), /fixture write failure/);
  assert.equal(fs.existsSync(path.join(f.out, 'artifact')), false);
  mock.mock.restore();
  assert.equal(f.pack().status, 'review-ready');
});

test('the bundle README heading uses a real em dash, not mis-decoded bytes', () => {
  const heading = directory => fs.readFileSync(path.join(directory, 'README.md'), 'utf8').split('\n', 1)[0];
  const ready = fixture(); ready.fresh();
  assert.equal(heading(ready.pack().directory), '# Visual candidate review — not approved');
  const failure = fixture(); failure.fresh();
  const diagnostics = bundle(failure.source, failure.out, { head: 'new', capture: 'failure', compare: 'skipped' });
  assert.equal(heading(diagnostics.directory), '# Visual diagnostics — not a review candidate');
});

test('a linked image checks the destination of its link as well as its image', () => {
  // [![After](screen.png)](full.png) shows screen.png and opens full.png; both must be safe and packaged.
  for (const [readme, error] of [['[![After](screen.png)](missing.png)', /Unpackaged review link: docs\/visual\/runs\/candidate\/missing\.png/],
    ['[![After](screen.png) and ![Motion](motion.gif)](missing.png)', /Unpackaged review link: docs\/visual\/runs\/candidate\/missing\.png/],
    ['[![After](screen.png)](/etc/passwd)', /Unsafe review link: \/etc\/passwd/]]) {
    const f = fixture(); f.fresh();
    f.write('docs/visual/runs/candidate/README.md', readme);
    assert.throws(() => f.pack(), error, readme);
    assert.equal(verifyBundle(path.join(f.out, 'artifact')).status, 'diagnostic-only');
  }
  const linked = fixture(); linked.fresh();
  linked.write('docs/visual/runs/candidate/README.md', '[![After](screen.png)](motion.gif)');
  const { directory } = linked.pack(), filename = path.join(directory, 'bundle.json'), index = verifyBundle(directory);
  assert.equal(index.status, 'review-ready');
  // The extracted artifact refuses a linked image whose destination was left out of the index.
  const readme = 'docs/visual/runs/candidate/README.md', bytes = Buffer.from('[![After](screen.png)](lost.png)');
  fs.writeFileSync(path.join(directory, readme), bytes);
  fs.writeFileSync(filename, JSON.stringify({ ...index, files: index.files.map(entry => entry.path === readme ? { ...entry, bytes: bytes.length, sha256: hash(bytes) } : entry) }));
  assert.throws(() => verifyBundle(directory), /Missing review link: docs\/visual\/runs\/candidate\/lost\.png/);
});
