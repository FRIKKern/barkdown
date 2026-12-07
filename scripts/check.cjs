const fs=require('fs'),path=require('path'),vm=require('vm'),cheerio=require('cheerio'),crypto=require('crypto');
const root=path.resolve(__dirname,'..'),read=p=>fs.readFileSync(path.join(root,p),'utf8');
function fail(message){throw Error(message)}
for(const file of ['concepts/workspace.html','concepts/editor-study.html']){
 const text=read(file);if(Buffer.byteLength(text)>=1000000)fail(file+' too large');if(/<!doctype|<html[\s>]/i.test(text))fail(file+' must remain a fragment');
 const $=cheerio.load(text);$('script').each((i,e)=>new vm.Script($(e).html(),{filename:file+':script'+i}));
 if(/C:[/\\]Users[/\\]/.test(text))fail(file+' has a machine-specific path');
}
// Demo pages name only the made-up people and workspace in scripts/demo-identity.cjs (allow-list, not a block-list).
{const demo=require('./demo-identity.cjs'),{problems,unlistedPages}=require('./demo-names.cjs');const html=dir=>fs.readdirSync(path.join(root,dir)).filter(f=>f.endsWith('.html')).map(f=>dir+'/'+f);const found=[...unlistedPages([...html('concepts'),...html('preview')]),...problems({pages:Object.fromEntries(html('concepts').map(f=>[f,demo.fill(read(f))])),previews:Object.fromEntries(html('preview').map(f=>[f,read(f)])),statusShots:read('app/tests/status-shots.mjs')})];if(found.length)fail('Demo names:\n'+found.join('\n'));}
const source=cheerio.load(read('docs/prd.source.html'));
if(source('#requirements-table tbody tr').length!==24)fail('Requirement count changed');
if(source('#requirements-table tbody tr[data-priority="P0"]').length!==19)fail('P0 count changed');
const markdownFiles=dir=>fs.readdirSync(path.join(root,dir),{withFileTypes:true}).flatMap(e=>e.isDirectory()?markdownFiles(dir+'/'+e.name):e.name.endsWith('.md')?[dir+'/'+e.name]:[]);
for(const file of ['README.md','CONTRIBUTING.md','AGENTS.md','app/README.md',...markdownFiles('docs')]){
 const text=read(file);for(const match of text.matchAll(/\]\(([^)]+)\)/g)){const link=match[1].split('#')[0];if(!link||/^(?:https?:|mailto:)/.test(link))continue;const target=path.resolve(root,path.dirname(file),link);if(!target.startsWith(root+path.sep)||!fs.existsSync(target))fail('Broken local link in '+file+': '+link);}
}
for(const file of ['preview/index.html','preview/editor.html','preview/prd.html']){
 const $=cheerio.load(read(file));$('[src]').each((_,e)=>{const src=$(e).attr('src');if(src&&!src.startsWith('data:'))fail(file+' is not self-contained: '+src);});
}
const manifest=JSON.parse(read('evidence/artifact-manifest.json'));for(const item of manifest.files){const hash=crypto.createHash('sha256').update(read(item.file).replace(/\r\n/g,'\n')).digest('hex');if(hash!==item.sha256)fail('Stale manifest: '+item.file);}
const refs=JSON.parse(read('evidence/source-references.json'));if(refs.repositories.some(repo=>repo.files.some(file=>!file.exists)))fail('Unresolved upstream file references');
// Status screenshots: the README shows the real app, from a capture no older than the last change to its UI.
// docs/images/status/manifest.json is written by `cd app && npm run shots`; every status image the README embeds
// must be listed there, and the manifest's commit must contain the last commit that touched app/renderer or
// app/main (so a UI change without fresh pictures fails here, not on a reader).
{
 const {execFileSync}=require('child_process');const git=a=>execFileSync('git',a,{cwd:root,encoding:'utf8'}).trim();
 const readme=read('README.md');const embedded=[...readme.matchAll(/!\[[^\]]*\]\(([^)]+)\)/g)].map(m=>m[1]);
 const status=embedded.filter(p=>p.startsWith('docs/images/status/'));
 if(!status.length)fail('README embeds no status screenshot (docs/images/status/*): run `cd app && npm run shots` and embed the real app');
 let manifest;try{manifest=JSON.parse(read('docs/images/status/manifest.json'))}catch{fail('docs/images/status/manifest.json is missing: run `cd app && npm run shots`')}
 let readmeCapture=manifest;
 if(manifest.readmeCapture){
  if(!/^\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z\.json$/.test(manifest.readmeCapture))fail('Invalid archived README status capture');
  try{readmeCapture=JSON.parse(read('docs/images/status/history/'+manifest.readmeCapture));}catch{fail('Missing archived README status capture '+manifest.readmeCapture);}
 }
 const listed=new Set((readmeCapture.shots||[]).map(s=>'docs/images/status/'+s.file));
 for(const p of status){if(!listed.has(p))fail('README embeds '+p+' but its status capture does not list it: run `cd app && npm run shots`');if(!fs.existsSync(path.join(root,p)))fail('Missing status screenshot '+p);}
 if(manifest.readmeCapture){
  for(const {file} of [...readmeCapture.shots,...manifest.shots]){
   const parsed=/^[a-z-]+\.([a-f0-9]{8})\.(png|gif)$/.exec(file);
   if(!parsed||crypto.createHash('sha1').update(fs.readFileSync(path.join(root,'docs/images/status',file))).digest('hex').slice(0,8)!==parsed[1])fail('Invalid status screenshot '+file);
  }
 }
 const lastUi=git(['log','-1','--format=%H','--','app/renderer','app/main','app/shared']);
 let fresh=true;try{execFileSync('git',['merge-base','--is-ancestor',lastUi,manifest.barkdownCommit],{cwd:root,stdio:'ignore'})}catch{fresh=false}
 if(!fresh){
  // A capture commit outside this branch's history means its PR was squash-merged or rebased; say so
  // plainly instead of the misleading "older than" below (or a raw git error when the commit is gone).
  let inHistory=true;try{execFileSync('git',['merge-base','--is-ancestor',String(manifest.barkdownCommit),'HEAD'],{cwd:root,stdio:'ignore'})}catch{inHistory=false}
  if(!inHistory)fail('Status screenshots were captured at '+String(manifest.barkdownCommit).slice(0,9)+', which is not in this branch\'s history: was a PR squash-merged or rebased after its capture? Barkdown PRs merge with `gh pr merge --merge`. Retake the pictures here: `cd app && npm run shots`, then commit them');
  // A renderer or shared change always needs fresh pictures. A change confined to app/main cannot move a
  // pixel by itself, so it may instead carry a dated, reasoned exemption in the manifest (D-hosts: captures
  // happen on the Windows source machine; a main-process fix from another host must not force a recapture
  // there or replace its pictures). Every such commit since the capture must be listed; a silent one fails.
  const since=manifest.barkdownCommit+'..HEAD';
  const rendererCommits=git(['log','--format=%H',since,'--','app/renderer','app/shared']).split('\n').filter(Boolean);
  if(rendererCommits.length)fail('Status screenshots are older than the last renderer change ('+rendererCommits[0].slice(0,9)+'; captured at '+String(manifest.barkdownCommit).slice(0,9)+'): commit the UI change, then `cd app && npm run shots`, then commit the pictures');
  const mainCommits=git(['log','--format=%H',since,'--','app/main']).split('\n').filter(Boolean);
  const exempt=new Map((manifest.uiExemptions||[]).map(e=>[String(e.commit),e]));
  const missing=mainCommits.filter(c=>{const e=[...exempt.entries()].find(([k])=>c.startsWith(k));return !(e&&e[1].reason&&e[1].date);});
  if(missing.length)fail('Status screenshots are older than main-process change '+missing[0].slice(0,9)+' (captured at '+String(manifest.barkdownCommit).slice(0,9)+'): either `cd app && npm run shots` and commit the pictures, or add {commit, reason, date} for it under uiExemptions in docs/images/status/manifest.json (main-process-only changes; never for renderer changes)');
  console.log('Status screenshots: '+mainCommits.length+' main-process-only change(s) since capture carry a dated exemption in the manifest.');
 }
}
console.log('Source syntax, 24 requirements, local links, portable previews, source references, hashes, and fresh status screenshots passed.');
