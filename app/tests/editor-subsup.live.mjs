// PROOF RUN, never merge. The first Ctrl+, step of the subsup row, repeated on a fresh app each time, with every
// step of the key logged: where focus was when the key arrived, and whether the menu or the page opened Settings.
import { openFixturePaper, connectPaperFixture, publishFixture, para } from './lib/paper-fixture.mjs';
import { _electron as electron } from './lib/playwright.mjs';
import { createRequire } from 'module';
import path from 'path';
import { MOD } from './helpers/keys.mjs';
import { fixtureFolder } from './lib/fixture-folder.mjs';
const require = createRequire(import.meta.url);
const SLUG = 'barkdown-editor-subsup';
publishFixture({ slug: SLUG, title: 'Below and above the line', description: 'Scratch paper for the Barkdown subscript/superscript row: the 2 in H2O goes below the line with Ctrl+, and the 2 in mc2 above it with Ctrl+., the server holds sub and sup wrappers, the reader renders the tags. Rewritten on every run of tests/editor-subsup.live.mjs.', blocks: [{ type: 'heading', level: 1, text: 'Below and above the line' }, para('Water is H2O and energy is mc2 in this line.'), { type: 'paragraph', content: [{ type: 'text', value: 'Already ' }, { type: 'sup', children: [{ type: 'text', value: 'raised' }] }, { type: 'text', value: ' on the server.' }] }] });

const started = Date.now(), results = [];
for (let i = 0; i < 28 && Date.now() - started < 8.5 * 60 * 1000; i++) {
  const wait = i % 2 === 1, throttle = [1, 1, 4, 4][i % 4];
  const userData = fixtureFolder('bd-subsup-');
  const app = await electron.launch({ executablePath: require('electron'), args: [path.resolve('.'), '--legacy', `--user-data=${userData}`], recordVideo: { dir: path.join(userData, 'video'), size: { width: 1400, height: 900 } }, env: { ...process.env, BARKDOWN_PROVIDER: 'api', ANTHROPIC_API_KEY: '' } });
  const run = { name: `run ${i} ${wait ? 'waits for focus' : 'as it was'} cpu/${throttle}`, wait, throttle };
  try {
    const page = await app.firstWindow();
    await app.evaluate(({ nativeTheme, BrowserWindow }) => { nativeTheme.themeSource = 'dark'; const win = BrowserWindow.getAllWindows()[0]; win.setContentSize(1400, 900); win.focus(); });
    await page.waitForSelector('#bw-pages .bw-page-row');
    await page.locator('#bw-prompt').focus();
    await page.keyboard.press(`${MOD}+,`);
    await page.locator('#theme [data-value="dark"]').click();
    await page.locator('.bw-settings [data-act="save"]').click();
    await page.waitForFunction(() => !document.querySelector('.bw-settings'));
    await connectPaperFixture(page);
    await page.waitForFunction(() => window.__barkdown.state.barkparkDocs.length > 0, null, { timeout: 90000 });
    await openFixturePaper(page, SLUG);
    await page.waitForSelector('.bw-paper-pane:not([hidden]) bp-paper-canvas .ProseMirror', { timeout: 60000 });
    await page.waitForFunction(() => (document.querySelector('.bw-paper-pane:not([hidden]) #meta')?.textContent || '').includes('Editing live'), null, { timeout: 30000 });
    if (throttle > 1) { const cdp = await page.context().newCDPSession(page); await cdp.send('Emulation.setCPUThrottlingRate', { rate: throttle }); }
    await app.evaluate(({ BrowserWindow, Menu }) => {
      const log = globalThis.__log = [], win = BrowserWindow.getAllWindows()[0], contents = win.webContents;
      const add = (what, more = {}) => log.push({ t: Date.now(), at: 'main', what, windowFocused: win.isFocused(), ...more });
      contents.on('before-input-event', (_e, input) => add('before-input', { type: input.type, key: input.key, control: input.control }));
      win.on('focus', () => add('window focus')); win.on('blur', () => add('window blur'));
      const item = Menu.getApplicationMenu().items.find(x => x.label === 'File').submenu.items.find(x => x.label === 'Settings…');
      const click = item.click; item.click = (...a) => { add('MENU Settings clicked'); return click(...a); };
    });
    await page.evaluate(() => {
      const log = window.__log = [];
      const name = n => !n ? null : n === document ? 'document' : n === window ? 'window' : n.closest?.('bp-paper-canvas') ? 'PAPER ' + n.tagName : n.tagName + (n.id ? '#' + n.id : '');
      const add = (what, more = {}) => log.push({ t: Date.now(), at: 'page', what, active: name(document.activeElement), docFocus: document.hasFocus(), ...more });
      const selection = () => { const st = document.querySelector('.bw-paper-pane:not([hidden]) bp-paper-canvas')?._editor.state; return st ? { from: st.selection.from, to: st.selection.to, text: st.doc.textBetween(st.selection.from, st.selection.to), dom: String(getSelection()) } : null; };
      const prevent = Event.prototype.preventDefault; Event.prototype.preventDefault = function () { if (this.type === 'keydown') add('keydown stopped', { key: this.key, stack: (new Error().stack || '').split('\n').slice(2, 6).map(x => x.trim().replace(/file:\S*\//, '').slice(0, 90)) }); return prevent.call(this); };
      for (const type of ['keydown', 'keyup']) window.addEventListener(type, e => { add(type, { key: e.key, ctrl: e.ctrlKey, target: name(e.target), selection: selection() }); setTimeout(() => add(type + ' done', { key: e.key, prevented: e.defaultPrevented }), 0); }, true);
      for (const type of ['focusin', 'focusout']) document.addEventListener(type, e => add(type, { target: name(e.target) }), true);
      window.addEventListener('focus', e => { if (e.target === window) add('page focus'); }); window.addEventListener('blur', e => { if (e.target === window) add('page blur'); });
      for (const fn of ['focus', 'blur']) { const orig = HTMLElement.prototype[fn]; HTMLElement.prototype[fn] = function (...a) { add('call ' + fn, { target: name(this), stack: (new Error().stack || '').split('\n').slice(2, 6).map(s => s.trim().replace(/file:\S*\//, '').slice(0, 90)) }); return orig.apply(this, a); }; }
      new MutationObserver(() => { const n = document.querySelectorAll('.bw-settings').length; if (n !== log.sheets) { log.sheets = n; add('settings sheets', { n }); } }).observe(document.body, { childList: true, subtree: true });
    });
    await page.waitForTimeout(500);
    const shape = () => page.evaluate(() => { const ed = document.querySelector('.bw-paper-pane:not([hidden]) bp-paper-canvas')._editor; return JSON.stringify(ed.getJSON().content[1]); });
    const before = await shape();
    const sel = await page.evaluate(() => { const ed = document.querySelector('.bw-paper-pane:not([hidden]) bp-paper-canvas')._editor; let hit = -1; ed.state.doc.descendants((n, pos) => { if (hit >= 0 || !n.isText) return; const at = n.text.indexOf('2'); if (at !== -1) hit = pos + at; }); ed.commands.setTextSelection({ from: hit, to: hit + 1 }); ed.commands.focus(); return Date.now(); });
    if (wait) await page.waitForFunction(() => document.querySelector('.bw-paper-pane:not([hidden]) bp-paper-canvas')?._editor.view.hasFocus());
    const sent = Date.now();
    await app.evaluate(({ BrowserWindow }) => {
      const contents = BrowserWindow.getAllWindows()[0].webContents;
      contents.sendInputEvent({ type: 'keyDown', keyCode: ',', modifiers: ['control'] });
      contents.sendInputEvent({ type: 'keyUp', keyCode: ',', modifiers: ['control'] });
    });
    await page.waitForTimeout(1500);
    const settings = await page.locator('.bw-settings').count();
    const changed = (await shape()) !== before;
    const log = [...await app.evaluate(() => globalThis.__log), ...await page.evaluate(() => [...window.__log])].sort((a, b) => a.t - b.t).map(e => ({ ...e, t: e.t - sel }));
    Object.assign(run, { pass: changed && settings === 0, changed, settings, sentAt: sent - sel, menuClicked: log.some(e => /^MENU/.test(e.what)), keyTarget: log.find(e => e.what === 'keydown')?.target ?? null, log: log.map(e => JSON.stringify(e)) });
  } catch (error) { run.pass = false; run.error = error.message.slice(0, 300); }
  await app.close().catch(() => {});
  results.push(run);
}
const passed = results.filter(r => r.pass).length;
for (const r of results) console.log(`PROOF ${r.name}: pass=${r.pass} changed=${r.changed} settings=${r.settings} menu=${r.menuClicked} target=${r.keyTarget} sentAt=${r.sentAt} ${r.error || ''}`);
console.log(JSON.stringify({ summary: `${passed}/${results.length} green`, results, errors: [] }, null, 1));
process.exitCode = passed === results.length ? 0 : 1;
