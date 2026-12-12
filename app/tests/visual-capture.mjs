// Isolated Electron fixtures. Never reads the user's profile or calls a provider/server.
import { _electron as electron } from './lib/playwright.mjs';
import { createRequire } from 'node:module';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {execFileSync} from 'node:child_process';
import {root,inputs,hash,write,safe} from '../../scripts/visual-core.mjs';
import { MOD } from './helpers/keys.mjs';
import { refuseMachineText } from './visual-machine-text.mjs';
import { FIXTURE, pinFixtures } from './visual-fixtures.mjs';
import { fixtureFolder } from './lib/fixture-folder.mjs';
// Each frame is taken with the pointer parked and hit-testing off, and quick open on its first hit (backlog 140).
import { holdFrame, releaseFrame } from './visual-still.mjs';
const require=createRequire(import.meta.url),{PNG}=require('pngjs'),{GIFEncoder,quantize,applyPalette}=require('gifenc');
const run=new Date().toISOString().replace(/[:.]/g,'-'),dir=`docs/visual/runs/${run}`;fs.mkdirSync(safe(dir),{recursive:true});
const profile=fixtureFolder('barkdown-visual-');
const app=await electron.launch({executablePath:require('electron'),args:[path.join(root,'app'), '--legacy',`--user-data=${profile}`],env:{...process.env,ANTHROPIC_API_KEY:'',ANTHROPIC_AUTH_TOKEN:'',BARKDOWN_PROVIDER:'api'}});
const errors=[],shots=[],hashes={};
try{
 let p=await app.firstWindow();p.on('pageerror',e=>errors.push(e.message));await p.waitForFunction(()=>window.__barkdown?.state.loaded);await p.setViewportSize({width:1100,height:740});
 // Initial sign-in notices are delayed; let them appear and expire rather than masking UI.
 await p.waitForTimeout(1000);await p.locator('.bw-toast').waitFor({state:'hidden',timeout:15000});
 await app.evaluate(({ipcMain})=>{ipcMain.removeHandler('agent:start');ipcMain.handle('agent:start',()=>{throw Error('Visual fixtures must not invoke providers');});});
 // Stable fixture values, never machine login status or a random temporary path in pictures.
 const fixtures=async()=>{await p.evaluate(pinFixtures,FIXTURE);};
 await fixtures();
 await p.emulateMedia({colorScheme:'dark',reducedMotion:'reduce'});
 const settled=async()=>{await p.evaluate(()=>document.fonts.ready);await p.waitForTimeout(250);};
 const tour=async(area,caption,actions)=>{
  const frames=[];for(const [step,act] of actions){await act();await holdFrame(p);await settled();const file=`${dir}/${area}-${frames.length}.png`;
   const geometry=await p.evaluate(()=>[...document.querySelectorAll('button,input,textarea,[role="separator"],.bw-sidebar,.bw-side-chat')].filter(e=>e.getBoundingClientRect().width&&e.getBoundingClientRect().height).map(e=>{const r=e.getBoundingClientRect();return {tag:e.tagName,id:e.id,label:e.getAttribute('aria-label')||e.getAttribute('title')||e.textContent.trim().slice(0,60),box:[r.x,r.y,r.width,r.height].map(Math.round)};}));
   await refuseMachineText(p);await p.screenshot({path:safe(file),animations:'disabled',caret:'hide'});await releaseFrame(p);hashes[file]=hash(fs.readFileSync(safe(file)));frames.push({file,step,geometry});
  }
  const gif=GIFEncoder();for(const f of frames){const png=PNG.sync.read(fs.readFileSync(safe(f.file)));
   // A narrow viewport is letterboxed, not composited over stale pixels from the wide view.
   const width=1100,height=740,data=Buffer.alloc(width*height*4,235);for(let i=3;i<data.length;i+=4)data[i]=255;
   for(let y=0;y<png.height;y++)png.data.copy(data,y*width*4,y*png.width*4,(y+1)*png.width*4);
   const palette=quantize(data,256,{format:'rgba4444'});gif.writeFrame(applyPalette(data,palette,'rgba4444'),width,height,{palette,delay:1300,repeat:0});}gif.finish();
  const file=`${dir}/${area}.gif`;fs.writeFileSync(safe(file),Buffer.from(gif.bytes()));hashes[file]=hash(fs.readFileSync(safe(file)));shots.push({area,caption,file,frames});
 };
 await tour('workspace','Real desktop navigation with disposable local notes; no cloud or provider.',[
  ['default',async()=>{}],['quick-open',()=>p.keyboard.press(`${MOD}+k`)],['dismiss',()=>p.keyboard.press('Escape')],
  ['narrow',()=>p.setViewportSize({width:740,height:740})],['restore',()=>p.setViewportSize({width:1100,height:740})]
 ]);
 await tour('chat','Shared main composer: draft, provider chooser and model chooser. No message is sent.',[
  ['draft',()=>p.locator('#bw-prompt').fill('Help me think through this note.')],['assistant',()=>p.locator('#bw-assistant').click()],['ready',()=>p.keyboard.press('Escape')]
 ]);
 await tour('side-chat','A real saved side conversation and its independent composer, using disposable fixture state.',[
  ['open',async()=>{await p.locator('#bw-open-work').click();await p.locator('[data-new="chat"]').click();await p.locator('.bw-side-chat').waitFor();}],
  ['draft',()=>p.locator('.bw-side-chat textarea').fill('Explore this separately.')],['assistant',()=>p.locator('.bw-side-chat [data-composer="assistant"]').click()],['ready',()=>p.keyboard.press('Escape')]
 ]);
 await tour('documents','Read-only legacy document viewer. The light frame is a theme-contrast comparison; no Paper server or editing is used.',[
  ['open',async()=>{await p.locator('#bw-pages .bw-page-row').first().click();}],['dark',()=>p.emulateMedia({colorScheme:'dark'})],['light',()=>p.emulateMedia({colorScheme:'light'})]
 ]);
 await p.emulateMedia({colorScheme:'dark'});
 // A selected profile (main/migration-selection.js): legacy notes are retained read-only. The
 // journal is a fixture written into the disposable profile and removed again afterwards.
 // The journal is written beside the disposable profile's workspace.json from this process.
 const storeDirs=()=>{const found=[];const walk=d=>{for(const name of fs.readdirSync(d,{withFileTypes:true})){const f=path.join(d,name.name);if(name.isDirectory()){if(!['node_modules','Cache','GPUCache','blob_storage','Session Storage','Local Storage','IndexedDB'].includes(name.name))walk(f);}else if(name.name==='workspace.json')found.push(d);}};walk(profile);return found;};
 const selection=async value=>{for(const dir of storeDirs()){const f=path.join(dir,'selection.json');if(value)fs.writeFileSync(f,JSON.stringify(value)+'\n');else fs.rmSync(f,{force:true});}
  await p.reload();await p.waitForFunction(()=>window.__barkdown?.state.loaded);await p.waitForTimeout(600);await p.locator('.bw-toast').waitFor({state:'hidden',timeout:15000}).catch(()=>{});await fixtures();await p.emulateMedia({colorScheme:'dark',reducedMotion:'reduce'});await settled();};
 await selection({version:1,profileId:'fixture',operationId:'00000000-0000-4000-8000-000000000000',phase:'selected',seal:{generation:1},reportHash:'fixture',workspaceBefore:'fixture',workspaceAfter:'fixture'});
 await tour('retained','After the library switch the legacy notes are retained read-only. Dark by default; the light frame compares theme contrast. Fixture journal; no Paper server.',[
  ['badge',async()=>{await p.locator('#bw-pages .bw-page-row').first().hover();}],['open',async()=>{await p.locator('#bw-pages .bw-page-row').first().click();}],['dark',()=>p.emulateMedia({colorScheme:'dark'})],['light',()=>p.emulateMedia({colorScheme:'light'})],
  ['interrupted',async()=>{await selection({version:1,profileId:'fixture',operationId:'00000000-0000-4000-8000-000000000000',phase:'replacing',retained:true,seal:{generation:1},reportHash:'fixture',workspaceBefore:'fixture',workspaceAfter:'fixture'});await p.locator('.bw-switch-notice').waitFor();}]
 ]);
 await selection(null);
 await tour('settings','Real Settings navigation and the approval choice at a narrow width. No server connection or credential is configured.',[
  ['general',()=>p.locator('#bw-settings').click()],['assistant',()=>p.locator('.bw-settings-nav [data-pane="assistant"]').click()],['barkpark',()=>p.locator('.bw-settings-nav [data-pane="barkpark"]').click()],['library-switch',async()=>{await p.locator('[data-act="switch-paper"]').scrollIntoViewIfNeeded();await p.locator('#bp-switch-status').waitFor();}],['shortcuts',()=>p.locator('.bw-settings-nav [data-pane="shortcuts"]').click()],
  ['approvals-narrow',async()=>{
   await p.setViewportSize({width:390,height:740});
   await p.locator('.bw-settings-nav [data-pane="assistant"]').click();
   await p.locator('#approvals [data-value="ask"]').click();
   await p.locator('#approvals [data-value="ask"][aria-checked="true"]').waitFor();
  }]
 ]);
 await p.setViewportSize({width:1100,height:740});
 await p.keyboard.press('Escape');
 await tour('goals','Goal component with explicitly injected fixture snapshots and providers blocked. Saved worker chats use the ordinary composer; this is not live scheduler/provider proof.',[
  ['new-goal',async()=>{await p.evaluate(()=>window.__barkdown.openGoalView({owner:{profileId:'11111111-1111-4111-8111-111111111111',chatId:window.__barkdown.state.current,generation:1},service:{list:async()=>[],create:async()=>{throw Error('Visual fixture creation disabled');}},openChat:()=>{}}));await p.locator('[data-create]').waitFor();await p.locator('[name="objective"]').fill('Fixture: inspect three independent inputs and review their evidence.');}],
  ['new-goal-narrow',()=>p.setViewportSize({width:390,height:740})],
  ['new-goal-restore',()=>p.setViewportSize({width:1100,height:740})],
  ['planned',async()=>{await p.keyboard.press('Escape');await p.evaluate(()=>{
   const ui=window.__barkdown,parent=ui.state.current,profileId='11111111-1111-4111-8111-111111111111';
   const workers=[1,2,3].map(n=>{const chat=ui.createChat({title:`Fixture worker ${n}`});Object.assign(chat,{side:true,parent,parentTitle:ui.state.chats[parent].title,provider:'api'});return chat;});ui.switchChat(parent);
   const goal={id:'fixture-goal',objective:'Fixture: review a bounded delivery',status:'planned',deadline:Date.parse('2026-09-22T10:00:00Z'),tasks:workers.map((chat,i)=>({id:`task-${i+1}`,title:chat.title,chatId:chat.id,prompt:['Inspect ownership boundaries','Exercise interrupted work','Review the resulting evidence'][i],dependsOn:[],status:'pending',context:{provider:'api',folder:null,model:null,effort:null},attempts:[]}))};
   const service={list:async()=>structuredClone([goal]),create:async()=>{throw Error('Visual fixture creation disabled');},command:async(_owner,_id,action)=>{if(action==='start'){goal.status='active';goal.tasks.forEach(t=>{t.status='running';t.attempts=[{id:'fixture-'+t.id,status:'running',progress:{text:'Fixture event; provider calls are blocked.'}}];});}else if(action==='pause'){goal.status='paused';goal.tasks.forEach(t=>{t.status='interrupted';Object.assign(t.attempts[0],{status:'interrupted',stoppedAt:1,reason:'Fixture provider stopped; inspect effects before retry.'});});}}};
   ui.openGoalView({owner:{profileId,chatId:parent,generation:1},service,openChat:(_owner,id)=>ui.switchChat(id)});
  });await p.locator('.bw-goal-card').waitFor();}],
  ['running',()=>p.locator('.bw-goals [data-command="start"]').click()],
  ['paused',()=>p.locator('.bw-goals [data-command="pause"]').click()],
  ['narrow',()=>p.setViewportSize({width:390,height:740})],
  ['restore',()=>p.setViewportSize({width:1100,height:740})],
  ['worker-chat',()=>p.locator('.bw-goals [data-chat]').first().click()]
 ]);
 await app.evaluate(({ipcMain})=>{
  ipcMain.removeHandler('profiles:status');
  ipcMain.handle('profiles:status',()=>({ok:true,value:{enabled:true,profileId:'11111111-1111-4111-8111-111111111111',generation:'fixture',profiles:[{id:'11111111-1111-4111-8111-111111111111',name:'Personal'},{id:'22222222-2222-4222-8222-222222222222',name:'Research'}]}}));
 });
 await tour('profiles','Profile Settings controls with injected stable registry names. This tour makes no profile switch; real switching and Paper save protection have separate integration evidence.',[
  ['settings',async()=>{await p.keyboard.press('Control+,');await p.locator('#profile-choice').waitFor();}],
  ['new-name',()=>p.locator('#profile-name').fill('Writing')],
  ['narrow',()=>p.setViewportSize({width:740,height:740})],
  ['restore',()=>p.setViewportSize({width:1100,height:740})]
 ]);
 const mainPage=p;
 const recoveryWindow=app.waitForEvent('window');
 await app.evaluate(({app})=>{global.visualRecovery=process.getBuiltinModule('module').createRequire(app.getAppPath()+'/main/main.js')('./adoption-window').createAdoptionWindow();global.visualRecovery.choose({status:'none',actions:['prepare','quit']});});
 p=await recoveryWindow;p.on('pageerror',e=>errors.push(e.message));await p.setViewportSize({width:1100,height:740});await p.emulateMedia({colorScheme:'dark',reducedMotion:'reduce'});
 await tour('adoption','Real recovery window with explicit fixture states; no migration is performed in this visual tour. Actual transaction/restart proof is separate.',[
  ['confirm',()=>p.getByRole('button',{name:'Adopt existing library'}).waitFor()],
  ['busy',async()=>{await p.getByRole('button',{name:'Adopt existing library'}).click();await p.getByRole('heading',{name:'Preparing your library'}).waitFor();}],
  ['interrupted',async()=>{await app.evaluate(()=>{global.visualRecovery.choose({status:'staged',actions:['resume','quit'],error:'Preparation was interrupted. The original library and verified backup are retained.'});});await p.getByRole('button',{name:'Resume preparation'}).waitFor();}],
  ['narrow',()=>p.setViewportSize({width:420,height:740})],
  ['blocked',async()=>{await p.getByRole('button',{name:'Resume preparation'}).click();await app.evaluate(()=>{global.visualRecovery.choose({status:'blocked',actions:['quit'],error:'The registry does not match this recovery record. No library has been opened.'});});await p.getByRole('button',{name:'Quit'}).waitFor();}],
  ['restore',()=>p.setViewportSize({width:1100,height:740})],
  ['disk-repair',async()=>{await p.getByRole('button',{name:'Quit'}).click();await app.evaluate(()=>{global.visualRecovery.choose({status:'repairable',actions:['repair-writer','quit']});});await p.getByRole('button',{name:'Repair and open library'}).waitFor();}],
  ['disk-repair-narrow',()=>p.setViewportSize({width:400,height:380})]
 ]);
 await app.evaluate(()=>{global.visualRecovery.close();delete global.visualRecovery;});p=mainPage;
 if(errors.length)throw Error(errors.join('\n'));
 const environment={platform:process.platform,osRelease:os.release(),arch:process.arch,font:await p.evaluate(()=>getComputedStyle(document.body).fontFamily),electron:await app.evaluate(()=>process.versions.electron),viewport:'1100x740, workspace narrow 740x740',scale:await p.evaluate(()=>devicePixelRatio),fixture:'temporary seeded local profile; providers blocked; reduced motion; caret hidden'};
 write(`${dir}/manifest.json`,{version:1,commit:execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim(),capturedAt:new Date().toISOString(),environment,sourceDirty:execFileSync('git',['status','--porcelain','--','app','scripts','package.json','package-lock.json'],{cwd:root,encoding:'utf8'}).trim()!=='',inputs:inputs(),shots,hashes});write('docs/visual/pending.json',{run});console.log(`Captured ${dir}; run npm run visual:compare. Not approved.`);
}finally{await app.close();/* Keep isolated profile in OS temp for recovery; never delete user data. */}
