import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
const dom = new JSDOM('<div id="app"><nav id="pages"></nav><div id="bw-toasts"></div></div>', {url:'http://localhost'});
dom.window.addEventListener('error', event => { throw event.error; });
globalThis.window=dom.window; globalThis.document=dom.window.document;
// The page menu opens through menus.js, which places it inside the window.
globalThis.innerWidth=1024; globalThis.innerHeight=768;
window.barkdown={state:{save:async()=>{}}};
const {state,serialise}=await import('../renderer/src/state.js');
const {ensurePages,seedTree,renderPages,addPage}=await import('../renderer/src/pages.js');
const host=document.getElementById('pages');
let opened=null, imported=null;
const deps={isOpen:()=>false,openKey:(id,source)=>{opened={id,source};},onImport:id=>{imported=id;},onNewPage:()=>{},onNewSubpage:()=>{},openBeside:()=>{}};
const render=()=>renderPages(host,deps);
state.settings={barkpark:{enabled:true}};
state.documents=[{id:'mine',title:'My page'}];
state.barkparkDocs=[{id:'alpha',title:'Alpha paper'},{id:'beta',title:'Beta paper'}];
state.pages=null; seedTree(); render();
assert.deepEqual(state.pages.roots,['mine']);
assert.equal(host.querySelector('#bw-cloud-archive'),null,'cloud archive starts collapsed');
host.querySelector('#bw-cloud-archive-toggle').click();
assert.equal(host.querySelectorAll('#bw-cloud-archive .bw-page-row').length,2);
host.querySelector('#bw-cloud-archive [data-open="bp:alpha"]').click();
assert.deepEqual(opened,{id:'alpha',source:'barkpark'});
assert.deepEqual(state.pages.roots,['mine'],'opening never places a paper');
host.querySelector('#bw-cloud-archive [data-place="bp:alpha"]').click();
assert.deepEqual(state.pages.roots,['mine','bp:alpha']);
addPage('bp:beta','mine');render();
assert.deepEqual(state.pages.children.mine,['bp:beta']);
state.barkparkDocs.push({id:'gamma',title:'Gamma paper'});render();
assert.deepEqual(state.pages.roots,['mine','bp:alpha'],'discovery never changes arranged roots');
assert.deepEqual(state.pages.children.mine,['bp:beta']);
const saved=structuredClone(serialise().pages);state.pages=saved;render();
assert.deepEqual(state.pages.roots,['mine','bp:alpha'],'placements survive persistence');
state.barkparkDocs=[];state.settings.barkpark.enabled=false;render();
assert.deepEqual(state.pages.roots,['mine','bp:alpha'],'disconnect preserves placed papers');
assert.deepEqual(state.pages.children.mine,['bp:beta']);
state.settings.barkpark.enabled=true;state.barkparkDocs=[{id:'gamma',title:'Gamma paper'}];render();
host.querySelector('#bw-cloud-archive [data-more="bp:gamma"]').click();
document.querySelector('[data-act="import"]').click();
assert.equal(imported,'gamma');assert.ok(!state.pages.roots.includes('bp:gamma'),'import action does not place cloud original');
state.pages={roots:['mine','bp:loose','bp:group'],children:{mine:['bp:nested'],'bp:group':['bp:child']},expanded:{mine:true,'bp:group':true},seeded:true};
ensurePages();
assert.deepEqual(state.pages.roots,['mine','bp:group']);
assert.deepEqual(state.pages.children,{mine:['bp:nested'],'bp:group':['bp:child']});
assert.deepEqual(state.pages.cloudLayoutMigration.previousRoots,['mine','bp:loose','bp:group']);
addPage('bp:loose');ensurePages();assert.ok(state.pages.roots.includes('bp:loose'),'migration runs only once');
console.log('Page organization checks passed: archive discovery, browse, placement, nesting, refresh, persistence, disconnect, import routing and recoverable migration.');

// Same-slug Pages and bookmarks must keep distinct durable owners.
const {pageKey,splitKey}=await import('../renderer/src/pages.js');
const {tabToTarget,favoriteKey}=await import('../renderer/src/state.js');
const ownerA='a'.repeat(64),ownerB='b'.repeat(64),keyA=pageKey('same','barkpark',ownerA),keyB=pageKey('same','barkpark',ownerB);
state.barkparkDocs=[{id:'same',title:'Original title',paperOwner:ownerA}];state.pages={layoutVersion:2,roots:['mine','bp:old'],children:{'bp:old':['bp:nested']},expanded:{'bp:old':true},seeded:true};addPage(keyA);render();assert.equal(host.querySelector(`[data-open="${keyA}"] .bw-page-title`).textContent,'Original title');
state.barkparkDocs=[{id:'same',title:'Foreign title',paperOwner:ownerB}];addPage(keyB);render();assert.equal(host.querySelector(`[data-open="${keyA}"] .bw-page-title`).textContent,'Original title');assert.equal(host.querySelector(`[data-open="${keyB}"] .bw-page-title`).textContent,'Foreign title');assert.deepEqual(state.pages.children['bp:old'],['bp:nested']);assert.deepEqual(splitKey(keyA),{id:'same',source:'barkpark',paperOwner:ownerA});assert.equal(splitKey('bp:old').paperOwner,null);
const targetA=tabToTarget({type:'doc',path:['same'],source:'barkpark',paperOwner:ownerA,title:'Original'}),targetB={...targetA,paperOwner:ownerB};assert.notEqual(favoriteKey(targetA),favoriteKey(targetB));assert.equal(tabToTarget({type:'doc',path:['same'],source:'barkpark'}).paperOwner,null);assert.deepEqual(serialise().pages.roots,['mine','bp:old',keyA,keyB]);console.log('PASS owner-qualified Pages, preserved legacy nesting, original labels and distinct favorites');

// Managed Paper discovery belongs to Archive; a foreign profile claim stays cloud.
state.profileId='11111111-1111-4111-8111-111111111111';
state.settings.barkpark.catalogKind='local';
state.pages={layoutVersion:2,roots:['mine'],children:{},expanded:{},seeded:true,archiveOpen:true,cloudArchiveOpen:true};
state.barkparkDocs=[{id:'owned',title:'Owned paper',paperOwner:ownerA,paperOrigin:{kind:'local',profileId:state.profileId}},{id:'foreign',title:'Foreign paper',paperOwner:ownerB,paperOrigin:{kind:'local',profileId:'22222222-2222-4222-8222-222222222222'}},{id:'unknown',title:'Unknown paper',paperOrigin:{kind:'local',profileId:state.profileId}}];
render();
assert.equal(host.querySelectorAll('#bw-archive .bw-page-row').length,1);
assert.equal(host.querySelectorAll('#bw-cloud-archive .bw-page-row').length,2);
assert(host.querySelector('#bw-archive [data-more]'),'owned Paper retains its options without a legacy delete action');
const ownedKey=pageKey('owned','barkpark',ownerA);
host.querySelector('#bw-archive [data-place]').click();
assert.deepEqual(state.pages.roots,['mine',ownedKey]);
addPage(ownedKey,'mine');
const before=structuredClone(serialise().pages);
state.barkparkDocs=[];state.barkparkLibraryError='fixture unavailable';render();
assert.match(host.querySelector('#bw-archive-toggle').textContent,/—/);
assert(!host.querySelector('#bw-cloud-archive-toggle').textContent.includes('—'));
assert.equal(host.querySelector(`[data-open="${ownedKey}"] .bw-page-title`).textContent,'Owned paper');
assert.deepEqual(state.pages.roots,before.roots);assert.deepEqual(state.pages.children,before.children);
state.pages=structuredClone(before);state.barkparkLibraryError=null;render();
assert.deepEqual(state.pages.children.mine,[ownedKey]);
console.log('PASS managed Archive, foreign/unknown Cloud archive, options, human nesting, unavailable count and restored labels');

// The tree from the keyboard and for a screen reader: expand state on the row, arrow keys between rows,
// the page menu through menus.js (focus in, Escape back), and focus that survives every rebuild.
{
  const {installMenuDismissal,hideMenus}=await import('../renderer/src/menus.js');
  installMenuDismissal();
  const key=(node,k,extra={})=>node.dispatchEvent(new window.KeyboardEvent('keydown',{key:k,bubbles:true,cancelable:true,...extra}));
  const rowOf=k=>[...host.querySelectorAll('#bw-pages [data-open]')].find(n=>n.dataset.open===k);
  const focused=()=>document.activeElement;
  // A control elsewhere that owns its aria-expanded, like the Pages drawer button on a phone.
  const drawer=document.createElement('button');drawer.id='bw-pages-toggle';drawer.setAttribute('aria-expanded','true');document.getElementById('app').append(drawer);
  state.profileId=null;state.settings={barkpark:{enabled:true}};state.barkparkLibraryError=null;
  state.documents=[{id:'one',title:'One'},{id:'two',title:'Two'},{id:'three',title:'Three'}];
  state.barkparkDocs=[{id:'kid',title:'Kid paper'},{id:'loose',title:'Loose paper'}];
  state.pages={layoutVersion:2,roots:['one','two','three'],children:{one:['bp:kid']},expanded:{},seeded:true,cloudArchiveOpen:true};
  render();
  assert.equal(rowOf('one').getAttribute('aria-expanded'),'false','a page with sub-pages says it is collapsed');
  assert.equal(rowOf('two').hasAttribute('aria-expanded'),false,'a page without sub-pages has no expand state');
  assert.equal(rowOf('one').querySelector('[data-toggle]').getAttribute('aria-hidden'),'true','the chevron is not read as its own word');
  assert.match(document.getElementById(rowOf('one').getAttribute('aria-describedby')).textContent,/Shift\+F10/);
  const archived=host.querySelector('#bw-cloud-archive [data-open="bp:loose"]');
  assert.match(document.getElementById(archived.getAttribute('aria-describedby')).textContent,/Up and Down/);

  rowOf('one').focus();
  key(focused(),'ArrowDown');assert.equal(focused(),rowOf('two'),'Down goes to the next page');
  key(focused(),'End');assert.equal(focused(),rowOf('three'),'End goes to the last page');
  key(focused(),'ArrowDown');assert.equal(focused(),rowOf('three'),'Down on the last page stays');
  key(focused(),'Home');assert.equal(focused(),rowOf('one'),'Home goes to the first page');
  key(focused(),'ArrowRight');
  assert.equal(state.pages.expanded.one,true,'Right shows the sub-pages');
  assert.equal(focused(),rowOf('one'),'focus stays on the page after the rebuild');
  assert.equal(focused().getAttribute('aria-expanded'),'true');
  key(focused(),'ArrowRight');assert.equal(focused(),rowOf('bp:kid'),'Right on an open page enters its first sub-page');
  key(focused(),'ArrowDown');assert.equal(focused(),rowOf('two'),'Down leaves the sub-pages in reading order');
  key(focused(),'ArrowUp');key(focused(),'ArrowLeft');assert.equal(focused(),rowOf('one'),'Left on a sub-page goes to its parent');
  key(focused(),'ArrowLeft');
  assert.equal(state.pages.expanded.one,false,'Left hides the sub-pages');
  assert.equal(focused(),rowOf('one'));assert.equal(focused().getAttribute('aria-expanded'),'false');
  assert.equal(rowOf('bp:kid'),undefined);
  rowOf('one').querySelector('[data-toggle]').click();
  assert.equal(state.pages.expanded.one,true,'the chevron still toggles with a click');

  // A library refresh rebuilds the list under the focused page; focus stays on that page.
  rowOf('two').focus();render();
  assert.equal(focused(),rowOf('two'),'a rebuild keeps focus on the page');

  // Shift+F10 opens the page actions as a menu, focus inside; Escape closes it and goes back to the page.
  rowOf('one').focus();key(focused(),'F10',{shiftKey:true});
  const menu=document.querySelector('.bw-page-menu');
  assert(menu&&!menu.hidden,'Shift+F10 opens the page menu');
  assert.equal(menu.getAttribute('role'),'menu');assert.equal(menu.getAttribute('aria-label'),'Actions for One');
  assert.equal(focused(),menu.querySelector('[role="menuitem"]'),'focus moves to the first action');
  assert.equal(rowOf('one').getAttribute('aria-expanded'),'true','opening the menu does not mark the page collapsed');
  key(focused(),'ArrowDown');assert.equal(focused().dataset.act,'archive','Down moves through the actions');
  render();
  assert(!menu.hidden&&menu.isConnected,'a rebuild keeps the menu open beside its page');
  assert(menu.contains(focused()),'and keeps focus in it');
  // The phone-width drawer closes on Escape while capturing on the document; the open menu goes first.
  let drawerSawEscape=0;const drawerEscape=e=>{if(e.key==='Escape')drawerSawEscape++;};document.addEventListener('keydown',drawerEscape,true);
  key(focused(),'Escape');
  document.removeEventListener('keydown',drawerEscape,true);
  assert(!menu.isConnected||menu.hidden,'Escape closes the menu');
  assert.equal(drawerSawEscape,0,'the Escape that closes the menu does not also close the Pages drawer');
  assert.equal(focused(),rowOf('one'),'Escape returns focus to the rebuilt page row');
  assert.equal(rowOf('one').getAttribute('aria-expanded'),'true','closing the menu leaves the page expanded');
  assert.equal(drawer.getAttribute('aria-expanded'),'true','closing a menu leaves other controls’ expand state alone');
  hideMenus();assert.equal(drawer.getAttribute('aria-expanded'),'true');

  // An action that removes the page from the list puts focus on its neighbour, never on the body.
  rowOf('two').focus();key(focused(),'ContextMenu');
  document.querySelector('.bw-page-menu [data-act="archive"]').click();
  assert.deepEqual(state.pages.roots,['one','three']);
  assert.equal(focused(),rowOf('three'),'Move to archive leaves focus on the next page');
  // Add to pages from an archive row follows the page into Pages.
  const loose=host.querySelector('#bw-cloud-archive [data-open="bp:loose"]');loose.focus();key(loose,'F10',{shiftKey:true});
  document.querySelector('.bw-page-menu [data-act="place"]').click();
  assert.equal(focused(),rowOf('bp:loose'),'Add to pages moves focus with the page');
  assert.equal(document.querySelectorAll('.bw-page-menu').length,0,'a used menu is gone');
  // The mouse path still opens the same menu and a click on the row closes it.
  rowOf('one').querySelector('[data-more]').click();
  assert(!document.querySelector('.bw-page-menu').hidden);
  rowOf('three').click();
  assert.equal(document.querySelectorAll('.bw-page-menu').length,0,'opening a page closes its menu');
  drawer.remove();
  console.log('PASS Pages keyboard: expand state, arrow keys, Shift+F10 menu with Escape, focus kept across rebuilds and moves, other expand states untouched');
}
