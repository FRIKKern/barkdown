// The agents' browser tools (main/browser-tools.js) with fakes, and the stdio MCP child (main/browser-mcp.js)
// end to end through the bridge: the accessibility tree becomes lines with refs, key chords become
// DevTools key events, tabs are the chat's own, and every tool name the models know is served.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { tempFolder } from './lib/temp-folder.mjs';
const require = createRequire(import.meta.url);
const { PNG } = require('pngjs');
const screenshotFixture = PNG.sync.write({ width: 3, height: 1, data: Buffer.from([0,0,0,0, 0,0,0,128, 10,20,30,255]) }).toString('base64');
const { createBrowserTools, createBrowserBridge, flattenTree, parseKey, sensitivity, siteAllowed } = require('../main/browser-tools');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');
const { COMMANDS } = require('../shared/control-commands');

// --- the tree
{
  const nodes = [
    { nodeId: '1', role: { value: 'RootWebArea' }, name: { value: 'Shop' }, childIds: ['2', '3', '6'], backendDOMNodeId: 1 },
    { nodeId: '2', role: { value: 'heading' }, name: { value: 'Welcome' }, properties: [{ name: 'level', value: { value: 1 } }], childIds: [], backendDOMNodeId: 2 },
    { nodeId: '3', role: { value: 'generic' }, childIds: ['4', '5'], backendDOMNodeId: 3, parentId: '1' },
    { nodeId: '4', role: { value: 'textbox' }, name: { value: 'Search' }, value: { value: 'shoes' }, properties: [{ name: 'focusable', value: { value: true } }], childIds: [], backendDOMNodeId: 4, parentId: '3' },
    { nodeId: '5', role: { value: 'button' }, name: { value: 'Go' }, properties: [{ name: 'focusable', value: { value: true } }, { name: 'disabled', value: { value: true } }], childIds: [], backendDOMNodeId: 5, parentId: '3' },
    { nodeId: '6', role: { value: 'link' }, name: { value: 'Sign in' }, properties: [{ name: 'url', value: { value: 'https://shop.example/login' } }], childIds: ['7'], backendDOMNodeId: 6, parentId: '1' },
    { nodeId: '7', role: { value: 'InlineTextBox' }, name: { value: 'Sign in' }, childIds: [], backendDOMNodeId: 7, parentId: '6' },
  ];
  const all = flattenTree(nodes);
  assert.deepEqual(all.lines, ['[ref_1] RootWebArea "Shop"', '  [ref_2] heading "Welcome" level=1', '  [ref_3] textbox "Search" value="shoes"', '  [ref_4] button "Go" disabled', '  [ref_5] link "Sign in" href="https://shop.example/login"']);
  assert.equal(all.refs.get('ref_3'), 4, 'refs map to DOM nodes'); assert.equal(all.refs.get('ref_5'), 6);
  const interactive = flattenTree(nodes, { interactive: true });
  assert.deepEqual(interactive.lines.map(l => l.trim()), ['[ref_1] textbox "Search" value="shoes"', '[ref_2] button "Go" disabled', '[ref_3] link "Sign in" href="https://shop.example/login"']);
}
// --- keys
assert.deepEqual(parseKey('Return'), { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, modifiers: 0, text: '\r', commands: undefined }, 'Enter carries its character so forms submit');
assert.equal(parseKey('Tab').text, undefined); assert.equal(parseKey('space').text, ' ');
assert.deepEqual(parseKey('a'), { key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 0, text: 'a', commands: undefined });
assert.deepEqual(parseKey('shift+a'), { key: 'A', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 8, text: 'A', commands: undefined }, 'shift on a letter types the capital');
assert.equal(parseKey('cmd+shift+a').key, 'a');
assert.deepEqual(parseKey('cmd+a'), { key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 4, text: undefined, commands: ['selectAll'] });
assert.deepEqual(parseKey('shift+Tab').modifiers, 8); assert.equal(parseKey('ctrl+alt+Delete').modifiers, 3); assert.equal(parseKey('ArrowDown').key, 'ArrowDown');
assert.throws(() => parseKey(''), /Name a key/);
assert.equal(parseKey('F5').windowsVirtualKeyCode, 116); assert.equal(parseKey('f12').key, 'F12');
assert.equal(parseKey('cmd++').key, '+'); assert.equal(parseKey('cmd++').modifiers, 4); assert.equal(parseKey('+').text, '+'); assert.equal(parseKey('shift+plus').key, '+');

// --- the tools with fakes: inventory, refusals, open flow
function fakeContents(id, url = 'https://a.example/') {
  const listeners = {}; const commands = [];
  return { id, listeners, commands, destroyed: false, isDestroyed() { return this.destroyed; }, getURL: () => url, getTitle: () => 'Page ' + id,
    on(event, fn) { (listeners[event] ||= []).push(fn); }, removeListener(event, fn) { listeners[event] = (listeners[event] || []).filter(f => f !== fn); },
    loadURL: async next => { url = next; setTimeout(() => (listeners['did-finish-load'] || []).forEach(fn => fn()), 5); },
    debugger: { attached: false, listeners: [], isAttached() { return this.attached; }, attach() { this.attached = true; }, on(event, fn) { if (event === 'message') this.listeners.push(fn); }, emit(method, params) { for (const fn of this.listeners) fn({}, method, params); }, async sendCommand(method, params) { commands.push([method, params]); if (method === 'Runtime.evaluate') return { result: { value: params.expression.includes('innerText') ? 'hello world' : { width: 800, height: 600, scrollX: 0, scrollY: 0, url, title: 'Page ' + id } } }; if (method === 'Accessibility.getFullAXTree') return { nodes: [{ nodeId: '1', role: { value: 'RootWebArea' }, name: { value: 'T' }, childIds: ['2'], backendDOMNodeId: 1 }, { nodeId: '2', role: { value: 'button' }, name: { value: 'Buy now' }, properties: [{ name: 'focusable', value: { value: true } }], childIds: [], backendDOMNodeId: 9, parentId: '1' }] }; if (method === 'DOM.getBoxModel') return { model: { content: [10, 10, 50, 10, 50, 30, 10, 30] } }; if (method === 'DOM.getNodeForLocation') return { backendNodeId: 9 }; if (method === 'DOM.resolveNode') return { object: { objectId: 'o' + params.backendNodeId } }; if (method === 'Runtime.callFunctionOn') return { result: { value: params.functionDeclaration.includes('password') ? this.password === true : (this.formAnswer || 'value set') } }; if (method === 'Page.captureScreenshot') return { data: screenshotFixture }; return {}; } } };
}
{
  const sent = [], contents = new Map([[101, fakeContents(101)]]);
  const tools = createBrowserTools({ webContentsFromId: id => contents.get(id), send: (channel, detail) => sent.push([channel, detail]), sleep: async () => {} });
  await assert.rejects(tools.call('read_page', { chatId: 'c1' }), { code: 'browser_no_tabs' });
  tools.setTabs('c1', [{ id: 't1', webContentsId: 101, url: 'https://a.example/', title: 'A', active: true, agent: false }]);
  assert.match(JSON.parse((await tools.call('tabs_context', { chatId: 'c1' })).content[0].text).tabs[0].tabId, /t1/);
  await assert.rejects(tools.call('navigate', { chatId: 'c1', url: 'javascript:1' }), { code: 'browser_url' });
  const page = await tools.call('read_page', { chatId: 'c1', filter: 'interactive' });
  assert.match(page.content[0].text, /\[ref_1\] button "Buy now"/);
  const found = await tools.call('find', { chatId: 'c1', query: 'the buy button' });
  assert.match(found.content[0].text, /^\[ref_1\] button "Buy now"/, 'the same node keeps its ref across read_page and find');
  assert.match((await tools.call('read_page', { chatId: 'c1' })).content[0].text, /\[ref_2\] RootWebArea "T"\n  \[ref_1\] button "Buy now"/, 'new nodes get new numbers, known nodes keep theirs');
  const clicked = await tools.call('computer', { chatId: 'c1', action: 'left_click', ref: 'ref_1' });
  assert.match(clicked.content[0].text, /left click at 30,20 \(ref_1\)/);
  const pressed = contents.get(101).commands.filter(([m]) => m === 'Input.dispatchMouseEvent').map(([, p]) => p.type);
  assert.deepEqual(pressed.slice(-3), ['mouseMoved', 'mousePressed', 'mouseReleased']);
  await assert.rejects(tools.call('computer', { chatId: 'c1', action: 'left_click', ref: 'ref_99' }), { code: 'browser_ref' });
  const shot = await tools.call('computer', { chatId: 'c1', action: 'screenshot' });
  assert.deepEqual([...PNG.sync.read(Buffer.from(shot.content[1].data, 'base64')).data], [255,255,255,255, 127,127,127,255, 10,20,30,255], 'transparent and partial-alpha pixels match the white webview backdrop; opaque content stays exact');
  assert.equal(shot.content[1].type, 'image'); assert.match(shot.content[0].text, /viewport 800×600/);
  const typed = await tools.call('computer', { chatId: 'c1', action: 'type', text: 'hi' });
  assert.match(typed.content[0].text, /typed 2 characters/);
  await tools.call('computer', { chatId: 'c1', action: 'key', text: 'cmd+a Return' });
  const keys = contents.get(101).commands.filter(([m]) => m === 'Input.dispatchKeyEvent').map(([, p]) => [p.type, p.key, p.commands]);
  assert.deepEqual(keys, [['rawKeyDown', 'a', ['selectAll']], ['keyUp', 'a', undefined], ['keyDown', 'Enter', undefined], ['keyUp', 'Enter', undefined]]);
  assert.match((await tools.call('get_page_text', { chatId: 'c1' })).content[0].text, /hello world/);
  await assert.rejects(tools.call('computer', { chatId: 'c1', action: 'fly' }), { code: 'browser_action' });
  const wheels = () => contents.get(101).commands.filter(([m, p]) => m === 'Input.dispatchMouseEvent' && p.type === 'mouseWheel').length, wheelsBefore = wheels();
  await assert.rejects(tools.call('computer', { chatId: 'c1', action: 'scroll', scroll_direction: 'sideways' }), { code: 'browser_action', message: 'Scroll up, down, left or right' });
  assert.equal(wheels(), wheelsBefore, 'an unknown scroll direction sends no wheel event');
  for (const name of ['read_console_messages', 'read_network_requests']) await assert.rejects(tools.call(name, { chatId: 'c1', pattern: '(' }), { code: 'browser_pattern', message: /^Not a valid pattern: / }, `${name} names a bad pattern plainly`);
  contents.get(101).debugger.emit('Runtime.consoleAPICalled', { type: 'log', args: [{ value: 'hello' }] });
  const missed = (await tools.call('read_console_messages', { chatId: 'c1', pattern: 'nomatch' })).content[0].text;
  assert.match(missed, /No console messages match nomatch \(1 kept\)/, 'a pattern with no hits is a miss, not an empty log'); assert.doesNotMatch(missed, /No console messages since/);
  assert.match((await tools.call('read_console_messages', { chatId: 'c1', pattern: 'hel' })).content[0].text, /\[log\] hello/);
  contents.get(101).debugger.formAnswer = 'no option x';
  await assert.rejects(tools.call('form_input', { chatId: 'c1', ref: 'ref_1', value: 'x' }), { code: 'browser_form', message: 'no option x' }, 'a missing option is a tool error, not a result');
  delete contents.get(101).debugger.formAnswer;
  assert.match((await tools.call('form_input', { chatId: 'c1', ref: 'ref_1', value: 'x' })).content[0].text, /value set/);
  for (const url of ['example.com', 'file:///x']) {
    const before = sent.length;
    await assert.rejects(tools.call('tabs_create', { chatId: 'c1', url }), { code: 'browser_url' }, `tabs_create refuses ${url}`);
    assert.equal(sent.length, before, 'a refused address opens no tab');
  }
  // Opening a tab: the window is asked, answers with the tab id, and the tab's contents arrive with the inventory.
  const opening = tools.call('tabs_create', { chatId: 'c1', url: 'https://b.example/' });
  await new Promise(r => setTimeout(r, 5));
  const [channel, detail] = sent.at(-1); assert.equal(channel, 'browser:agent-open'); assert.equal(detail.url, 'https://b.example/');
  contents.set(102, fakeContents(102, 'https://b.example/'));
  tools.opened({ requestId: detail.requestId, tabId: 't2' });
  tools.setTabs('c1', [{ id: 't1', webContentsId: 101, url: 'https://a.example/', active: false }, { id: 't2', webContentsId: 102, url: 'https://b.example/', active: true, agent: true }]);
  const created = JSON.parse((await opening).content[0].text);
  assert.equal(created.tab.tabId, 't2'); assert.equal(created.tab.openedByYou, true);
  await tools.call('tabs_close', { chatId: 'c1', tabId: 't2' });
  assert.deepEqual(sent.at(-1), ['browser:agent-close', { chatId: 'c1', tabId: 't2' }]);
  // Another chat's tabs are not this chat's.
  await assert.rejects(tools.call('read_page', { chatId: 'c2' }), { code: 'browser_no_tabs' });
  tools.clearInventory();
  assert.deepEqual(tools.tabsOf('c1'), [], 'Profile selection drops old inventories, including matching chat IDs');
  await assert.rejects(tools.call('read_page', { chatId: 'c1' }), { code: 'browser_no_tabs' });
}
// --- resize_window sets and clears the emulated viewport and refuses a size out of range
{
  const tab = fakeContents(301), base = tab.debugger.sendCommand.bind(tab.debugger); let size = null;
  // The fake page reports the emulated size, as Chromium does once the override is in force.
  tab.debugger.sendCommand = async (method, params) => {
    const r = await base(method, params);
    if (method === 'Emulation.setDeviceMetricsOverride') size = { width: params.width, height: params.height };
    if (method === 'Emulation.clearDeviceMetricsOverride') size = null;
    if (method === 'Runtime.evaluate' && size && r.result?.value && typeof r.result.value === 'object') r.result.value = { ...r.result.value, ...size };
    return r;
  };
  const tools = createBrowserTools({ webContentsFromId: id => (id === 301 ? tab : null), send: () => {}, sleep: async () => {} });
  tools.setTabs('c3', [{ id: 't3', webContentsId: 301, url: 'https://a.example/', active: true }]);
  const emulation = () => tab.commands.filter(([m]) => m.startsWith('Emulation.'));
  assert.match((await tools.call('resize_window', { chatId: 'c3', width: 390, height: 844 })).content[0].text, /Emulating: tab t3 is now 390×844 CSS px/);
  assert.deepEqual(emulation().at(-1), ['Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 0, mobile: false }]);
  const shot = await tools.call('computer', { chatId: 'c3', action: 'screenshot' });
  assert.match(shot.content[0].text, /viewport 390×844/);
  assert.equal(tab.commands.filter(([m]) => m === 'Page.captureScreenshot').at(-1)[1].clip.width, 390, 'the screenshot is taken at the emulated width');
  for (const [width, height] of [[199, 800], [390, 4001], ['wide', 800], [undefined, undefined]]) {
    const before = emulation().length;
    await assert.rejects(tools.call('resize_window', { chatId: 'c3', width, height }), { code: 'browser_size', message: /between 200 and 4000 CSS pixels/ });
    assert.equal(emulation().length, before, 'a refused size changes nothing');
  }
  assert.match((await tools.call('resize_window', { chatId: 'c3', reset: true })).content[0].text, /Back to the tab's own size: tab t3 is now 800×600 CSS px/);
  assert.equal(emulation().at(-1)[0], 'Emulation.clearDeviceMetricsOverride');
}
// --- the bridge and the MCP child: every tool name, round trip, refusal as a tool error
{
  const calls = [];
  const fakeTools = { names: ['tabs_context'], call: async (name, args) => { calls.push([name, args]); if (name === 'navigate') throw Object.assign(new Error('Only http(s) addresses can be opened'), { code: 'browser_url' }); return { content: [{ type: 'text', text: `${name} ok for ${args.chatId}` }] }; } };
  const bridge = createBrowserBridge(fakeTools);
  const spec = bridge.serverSpec('chat-7');
  const client = new Client({ name: 'test', version: '0' });
  await client.connect(new StdioClientTransport({ command: spec.command, args: spec.args, env: { ...process.env, ...spec.env }, stderr: 'pipe' }));
  const listed = (await client.listTools()).tools.map(t => t.name).sort();
  assert.deepEqual(listed, ['app', 'app_commands', 'computer', 'file_upload', 'find', 'form_input', 'get_page_text', 'javascript', 'navigate', 'read_console_messages', 'read_network_requests', 'read_page', 'resize_window', 'tabs_close', 'tabs_context', 'tabs_create'].sort());
  // app_commands names every command group of the catalogue, goal and paper among them.
  const groupHelp = (await client.listTools()).tools.find(t => t.name === 'app_commands').inputSchema.properties.group.description;
  for (const group of new Set(COMMANDS.filter(c => c.name.includes('.')).map(c => c.name.split('.')[0]))) assert.match(groupHelp, new RegExp(`\\b${group}\\b`), group);
  const result = await client.callTool({ name: 'read_page', arguments: { filter: 'interactive' } });
  assert.equal(result.content[0].text, 'read_page ok for chat-7');
  assert.deepEqual(calls.at(-1), ['read_page', { filter: 'interactive', chatId: 'chat-7' }]);
  const refused = await client.callTool({ name: 'navigate', arguments: { url: 'ftp://x' } });
  assert.equal(refused.isError, true); assert.match(refused.content[0].text, /Only http\(s\)/);
  // A wrong token is refused before any tool runs.
  const net = await import('node:net');
  const answer = await new Promise(resolve => { const s = net.createConnection(bridge.socketPath, () => s.write(JSON.stringify({ id: 1, token: 'nope', chatId: 'x', tool: 'tabs_context' }) + '\n')); s.once('data', d => { resolve(JSON.parse(d.toString().trim())); s.end(); }); });
  assert.deepEqual(answer, { id: 1, ok: false, error: 'refused' });
  // A refused line does not stop the bridge from answering the lines after it in the same chunk.
  const both = await new Promise(resolve => { const got = []; let rest = ''; const s = net.createConnection(bridge.socketPath, () => s.write(JSON.stringify({ id: 2, token: 'nope', tool: 'tabs_context' }) + '\n' + JSON.stringify({ id: 3, token: spec.env.BARKDOWN_BROWSER_TOKEN, tool: 'tabs_context' }) + '\n')); s.on('data', d => { rest += d.toString(); const lines = rest.split('\n'); rest = lines.pop(); got.push(...lines.filter(Boolean).map(l => JSON.parse(l))); if (got.length === 2) { resolve(got); s.end(); } }); });
  assert.deepEqual(both.map(m => [m.id, m.ok]), [[2, false], [3, true]]);
  await client.close(); bridge.close();
}
// --- slice C: sensitivity, the allow-list, pauses, dialogs
assert.equal(sensitivity({ name: 'Buy now', role: 'button' }), 'a purchase or payment');
assert.equal(sensitivity({ name: 'Place your order', role: 'button' }), 'a purchase or payment');
assert.equal(sensitivity({ name: 'Send', role: 'button' }), 'sending or publishing');
assert.equal(sensitivity({ name: 'Delete account', role: 'link' }), 'a deletion');
assert.equal(sensitivity({ name: 'Change password', role: 'link' }), 'an account change');
assert.equal(sensitivity({ name: 'Password', role: 'textbox', password: true }), 'a password');
assert.equal(sensitivity({ name: 'Search', role: 'textbox' }), null); assert.equal(sensitivity({ name: 'Read more', role: 'link' }), null);
assert.equal(siteAllowed({ mode: 'all' }, 'https://x.example/'), true);
assert.equal(siteAllowed({ mode: 'list', list: ['example.com', 'https://docs.other.org/x'] }, 'https://shop.example.com/cart'), true);
assert.equal(siteAllowed({ mode: 'list', list: ['example.com'] }, 'https://notexample.com/'), false);
assert.equal(siteAllowed({ mode: 'list', list: ['docs.other.org'] }, 'https://docs.other.org/'), true);
const wildcardAndPort = { mode: 'list', list: ['*.example.com', 'localhost:3000'] };
assert.equal(siteAllowed(wildcardAndPort, 'https://shop.example.com/'), true);
assert.equal(siteAllowed(wildcardAndPort, 'http://localhost:3000/'), true);
assert.equal(siteAllowed(wildcardAndPort, 'https://notexample.com/'), false);
// A bare leading dot, '.example.com', covers the site and its subdomains like '*.example.com' does.
assert.equal(siteAllowed({ mode: 'list', list: ['.example.com'] }, 'https://www.example.com/'), true);
assert.equal(siteAllowed({ mode: 'list', list: ['.example.com'] }, 'https://example.com/'), true);
assert.equal(siteAllowed({ mode: 'list', list: ['.example.com'] }, 'https://notexample.com/'), false);
// An entry with a port lets the browser in on that port only; an entry without one keeps matching every port.
assert.equal(siteAllowed({ mode: 'list', list: ['localhost:3000'] }, 'http://localhost:3000/'), true);
assert.equal(siteAllowed({ mode: 'list', list: ['localhost:3000'] }, 'http://localhost:3001/'), false);
assert.equal(siteAllowed({ mode: 'list', list: ['localhost:3000'] }, 'http://localhost:4000/'), false);
assert.equal(siteAllowed({ mode: 'list', list: ['localhost:3000'] }, 'http://localhost/'), false);
assert.equal(siteAllowed({ mode: 'list', list: ['example.com:443'] }, 'https://example.com/'), true);
assert.equal(siteAllowed({ mode: 'list', list: ['example.com:443'] }, 'http://example.com/'), false);
assert.equal(siteAllowed({ mode: 'list', list: ['localhost'] }, 'http://localhost:3001/'), true);
assert.equal(siteAllowed({ mode: 'list', list: ['localhost'] }, 'http://localhost/'), true);
assert.equal(siteAllowed({ mode: 'list', list: ['[::1]:3000'] }, 'http://[::1]:3000/'), true);
assert.equal(siteAllowed({ mode: 'list', list: ['[::1]:3000'] }, 'http://[::1]:3001/'), false);
// Ad-blocking allow entries go through the same matcher, so '*.example.com' allows the site and its subdomains.
assert.equal(siteAllowed({ mode: 'list', list: ['*.example.com'] }, 'https://www.example.com'), true);
assert.equal(siteAllowed({ mode: 'list', list: ['*.example.com'] }, 'https://example.com/'), true);
{
  const source = require('node:fs').readFileSync(new URL('../main/main.js', import.meta.url), 'utf8');
  const blocking = source.slice(source.indexOf('function attachBlocking('), source.indexOf('blocker().then(', source.indexOf('function attachBlocking(')));
  assert.match(blocking, /siteAllowed\(\{ mode: 'list', list: policy\.allow \|\| \[\] \}, page\)/, 'attachBlocking matches allow entries with siteAllowed');
}
{
  const asked = []; let answer = false; let mode = 'auto', sites = { mode: 'all', list: [] };
  const contents = new Map([[201, fakeContents(201, 'https://shop.example/cart')]]);
  const tools = createBrowserTools({ webContentsFromId: id => contents.get(id), send: () => {}, sleep: async () => {}, ask: async request => { asked.push(request); return answer; }, policy: () => ({ mode, sites }) });
  tools.setTabs('c9', [{ id: 't9', webContentsId: 201, url: 'https://shop.example/cart', active: true }]);
  await tools.call('read_page', { chatId: 'c9', filter: 'interactive' }); // ref_1 is the Buy now button
  // The Buy now button pauses; a refusal is a tool error naming the reason.
  await assert.rejects(tools.call('computer', { chatId: 'c9', action: 'left_click', ref: 'ref_1' }), { code: 'browser_declined' });
  assert.equal(asked.length, 1); assert.equal(asked[0].reason, 'a purchase or payment'); assert.match(asked[0].target, /button "Buy now"/); assert.equal(asked[0].url, 'https://shop.example/cart');
  answer = true; await tools.call('computer', { chatId: 'c9', action: 'left_click', ref: 'ref_1' }); assert.equal(asked.length, 2, 'allowed once, asked again next time');
  // A click by coordinate resolves the element under the point and pauses the same way.
  answer = false; await assert.rejects(tools.call('computer', { chatId: 'c9', action: 'left_click', coordinate: [30, 20] }), { code: 'browser_declined' });
  // A password field pauses on type; a plain field does not.
  contents.get(201).debugger.password = true; answer = false;
  await assert.rejects(tools.call('computer', { chatId: 'c9', action: 'type', ref: 'ref_1', text: 'hunter2' }), /declined a password/);
  contents.get(201).debugger.password = false; const before = asked.length;
  await tools.call('form_input', { chatId: 'c9', ref: 'ref_1', value: 'x' }).catch(() => {}); // the fake's node is a button: form_input asks because the name is "Buy now"
  assert.equal(asked.length, before + 1);
  // Ask mode: everything that changes something pauses, reads do not.
  mode = 'ask'; answer = true; const n = asked.length;
  await tools.call('get_page_text', { chatId: 'c9' }); assert.equal(asked.length, n, 'reading is free');
  await tools.call('computer', { chatId: 'c9', action: 'key', text: 'Return' }); assert.equal(asked.length, n + 1); assert.match(asked.at(-1).reason, /ask-before-every-action/);
  // Typing with no ref or coordinate still asks first; a refusal sends no text.
  answer = false; const inserts = () => contents.get(201).commands.filter(([m]) => m === 'Input.insertText').length, insertsBefore = inserts();
  await assert.rejects(tools.call('computer', { chatId: 'c9', action: 'type', text: 'hi' }), { code: 'browser_declined' });
  assert.equal(asked.length, n + 2); assert.equal(inserts(), insertsBefore, 'declined untargeted typing sends no Input.insertText');
  answer = true; mode = 'auto';
  // The allow-list: a site off the list asks; a listed one does not.
  sites = { mode: 'list', list: ['shop.example'] }; const m = asked.length;
  await tools.call('navigate', { chatId: 'c9', url: 'https://shop.example/checkout' }); assert.equal(asked.length, m);
  answer = false; await assert.rejects(tools.call('navigate', { chatId: 'c9', url: 'https://elsewhere.example/' }), /declined opening elsewhere\.example/);
  sites = { mode: 'all', list: [] };
  // A dialog the page raised is dismissed and reported with the next result.
  contents.get(201).debugger.emit('Page.javascriptDialogOpening', { type: 'alert', message: 'Are you sure?' });
  const after = await tools.call('get_page_text', { chatId: 'c9' });
  assert.match(after.content[0].text, /^An alert dialog said "Are you sure\?" and was dismissed\. /);
  assert.ok(contents.get(201).commands.some(([m]) => m === 'Page.handleJavaScriptDialog'));
  // Scroll, hover and wait report a dismissed dialog too.
  contents.get(201).debugger.emit('Page.javascriptDialogOpening', { type: 'confirm', message: 'Leave page?' });
  const scrolled = await tools.call('computer', { chatId: 'c9', action: 'scroll', coordinate: [10, 10] });
  assert.match(scrolled.content[0].text, /^A confirm dialog said "Leave page\?" and was dismissed\. scrolled down/);
  // javascript and form_input dismiss and report it before they touch the page.
  await tools.call('read_page', { chatId: 'c9', filter: 'interactive' }); // navigating cleared the refs
  for (const [tool, args] of [['javascript', { code: '1 + 1' }], ['form_input', { ref: 'ref_1', value: 'x' }]]) {
    answer = true; const sentBefore = contents.get(201).commands.filter(([m]) => m === 'Page.handleJavaScriptDialog').length;
    contents.get(201).debugger.emit('Page.javascriptDialogOpening', { type: 'alert', message: 'Saved' });
    const result = await tools.call(tool, { chatId: 'c9', ...args });
    assert.match(result.content[0].text, /^An alert dialog said "Saved" and was dismissed\. /, tool);
    assert.equal(contents.get(201).commands.filter(([m]) => m === 'Page.handleJavaScriptDialog').length, sentBefore + 1, tool);
  }
}
// navigate back and forward move through the tab history and refuse at its ends
{
  const asked = []; let mode = 'auto';
  const c = fakeContents(301, 'https://search.example/results'); let url = 'https://search.example/results';
  const entries = ['https://search.example/results'], at = { i: 0 };
  const land = () => { url = entries[at.i]; setTimeout(() => (c.listeners['did-finish-load'] || []).forEach(fn => fn()), 5); };
  c.getURL = () => url; c.getTitle = () => 'Title of ' + url;
  c.loadURL = async next => { entries.splice(at.i + 1, Infinity, next); at.i = entries.length - 1; land(); };
  c.navigationHistory = { canGoBack: () => at.i > 0, canGoForward: () => at.i < entries.length - 1, getActiveIndex: () => at.i, getEntryAtIndex: i => (entries[i] ? { url: entries[i] } : null), goBack() { at.i--; land(); }, goForward() { at.i++; land(); } };
  const tools = createBrowserTools({ webContentsFromId: id => (id === 301 ? c : null), send: () => {}, sleep: async () => {}, ask: async request => { asked.push(request); return true; }, policy: () => ({ mode, sites: { mode: 'all', list: [] } }) });
  tools.setTabs('c7', [{ id: 't7', webContentsId: 301, active: true }]);
  await assert.rejects(tools.call('navigate', { chatId: 'c7', url: 'back' }), { code: 'browser_history', message: 'There is no earlier page in this tab.' });
  await tools.call('navigate', { chatId: 'c7', url: 'https://shop.example/item' });
  await tools.call('read_page', { chatId: 'c7', filter: 'interactive' }); // ref_1 exists before the step
  const back = JSON.parse((await tools.call('navigate', { chatId: 'c7', url: 'back' })).content[0].text);
  assert.deepEqual(back.tab, { tabId: 't7', url: 'https://search.example/results', title: 'Title of https://search.example/results' }, 'back returns to the results page');
  await assert.rejects(tools.call('computer', { chatId: 'c7', action: 'left_click', ref: 'ref_1' }), { code: 'browser_ref' }, 'refs are cleared as after any navigation');
  mode = 'ask';
  const forward = JSON.parse((await tools.call('navigate', { chatId: 'c7', url: 'forward' })).content[0].text);
  assert.equal(forward.tab.url, 'https://shop.example/item');
  assert.equal(asked.length, 1, 'ask mode asks before a step as before any navigation'); assert.equal(asked[0].action, 'navigate'); assert.equal(asked[0].url, 'https://shop.example/item');
  await assert.rejects(tools.call('navigate', { chatId: 'c7', url: 'forward' }), { code: 'browser_history', message: 'There is no later page in this tab.' });
}
// file_upload asks first, sets the files on a file input and refuses a ref that is not one
{
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const dir = tempFolder('barkdown-upload-'), report = path.join(dir, 'report.pdf'); fs.writeFileSync(report, 'pdf');
  const asked = []; let answer = false;
  const c = fakeContents(401, 'https://forms.example/apply');
  const tools = createBrowserTools({ webContentsFromId: id => (id === 401 ? c : null), send: () => {}, sleep: async () => {}, ask: async request => { asked.push(request); return answer; }, policy: () => ({ mode: 'auto', sites: { mode: 'all', list: [] } }) });
  tools.setTabs('c4', [{ id: 't4', webContentsId: 401, active: true }]);
  await tools.call('read_page', { chatId: 'c4', filter: 'interactive' }); // ref_1 is the fake's node
  const setFiles = () => c.commands.filter(([m]) => m === 'DOM.setFileInputFiles');
  c.debugger.formAnswer = 'button';
  await assert.rejects(tools.call('file_upload', { chatId: 'c4', ref: 'ref_1', paths: [report] }), { code: 'browser_file_input', message: /ref_1 is not a file upload field/ });
  c.debugger.formAnswer = 'file';
  await assert.rejects(tools.call('file_upload', { chatId: 'c4', ref: 'ref_1', paths: [path.join(dir, 'missing.pdf')] }), { code: 'browser_file', message: /is not an existing file/ });
  await assert.rejects(tools.call('file_upload', { chatId: 'c4', ref: 'ref_1', paths: [dir] }), { code: 'browser_file', message: /is not an existing file/ }, 'a folder is not a file');
  await assert.rejects(tools.call('file_upload', { chatId: 'c4', ref: 'ref_1', paths: ['report.pdf'] }), { code: 'browser_file', message: /is not an absolute path/ });
  await assert.rejects(tools.call('file_upload', { chatId: 'c4', ref: 'ref_9', paths: [report] }), { code: 'browser_ref' });
  assert.equal(asked.length, 0, 'a refused call asks nothing');
  // Asked even in auto mode, naming the file and the page; a refusal sets nothing.
  await assert.rejects(tools.call('file_upload', { chatId: 'c4', ref: 'ref_1', paths: [report] }), { code: 'browser_declined' });
  assert.equal(asked.length, 1); assert.equal(asked[0].reason, 'sending a local file'); assert.equal(asked[0].action, 'file_upload');
  assert.equal(asked[0].value, report); assert.equal(asked[0].url, 'https://forms.example/apply');
  assert.equal(setFiles().length, 0, 'a declined upload sets no file');
  answer = true;
  assert.match((await tools.call('file_upload', { chatId: 'c4', ref: 'ref_1', paths: [report] })).content[0].text, /attached report\.pdf to ref_1/);
  assert.deepEqual(setFiles().at(-1)[1], { files: [report], backendNodeId: 9 });
  fs.rmSync(dir, { recursive: true, force: true });
}
// left_click_drag presses, moves and releases; scroll_to scrolls the ref into view
{
  const asked = []; let answer = false;
  const c = fakeContents(501, 'https://shop.example/range');
  const tools = createBrowserTools({ webContentsFromId: id => (id === 501 ? c : null), send: () => {}, sleep: async () => {}, ask: async request => { asked.push(request); return answer; }, policy: () => ({ mode: 'auto', sites: { mode: 'all', list: [] } }) });
  tools.setTabs('c5', [{ id: 't5', webContentsId: 501, active: true }]);
  await tools.call('read_page', { chatId: 'c5', filter: 'interactive' }); // ref_1 is the fake's "Buy now" node
  const moves = () => c.commands.filter(([m]) => m === 'Input.dispatchMouseEvent').map(([, p]) => p);
  await assert.rejects(tools.call('computer', { chatId: 'c5', action: 'left_click_drag', ref: 'ref_1' }), { code: 'browser_target' }, 'a drag needs where to end');
  await assert.rejects(tools.call('computer', { chatId: 'c5', action: 'left_click_drag', coordinate: [200, 20] }), { code: 'browser_target' }, 'a drag needs where to start');
  // The drag is asked through the same allow() as a click: grabbing "Buy now" is sensitive, and a refusal presses nothing.
  await assert.rejects(tools.call('computer', { chatId: 'c5', action: 'left_click_drag', start_coordinate: [30, 20], coordinate: [200, 20] }), { code: 'browser_declined' });
  assert.equal(asked.length, 1); assert.equal(asked[0].action, 'left_click_drag'); assert.match(asked[0].target, /button "Buy now"/);
  assert.equal(moves().length, 0, 'a declined drag sends no mouse event');
  answer = true;
  const dragged = await tools.call('computer', { chatId: 'c5', action: 'left_click_drag', ref: 'ref_1', coordinate: [200, 60] });
  assert.match(dragged.content[0].text, /dragged from 30,20 \(ref_1\) to 200,60/);
  const events = moves();
  assert.deepEqual([events[0].type, events[1].type, events.at(-1).type], ['mouseMoved', 'mousePressed', 'mouseReleased']);
  const between = events.slice(2, -1);
  assert.ok(between.length > 1 && between.every(e => e.type === 'mouseMoved' && e.buttons === 1), 'the pointer moves in several steps with the button held');
  assert.deepEqual([between.at(-1).x, between.at(-1).y, events.at(-1).x, events.at(-1).y], [200, 60, 200, 60], 'it lets go at the target');
  assert.deepEqual([events[1].x, events[1].y], [30, 20], 'it grabs at the ref');
  assert.ok(c.commands.some(([m, p]) => m === 'Runtime.evaluate' && p.expression.includes('__barkdown_cursor') && p.expression.includes("left='200px'")), 'the cursor marker follows the drag');
  // scroll_to: the ref is scrolled into view without a click or a wheel.
  const before = moves().length, scrolls = () => c.commands.filter(([m]) => m === 'DOM.scrollIntoViewIfNeeded');
  await assert.rejects(tools.call('computer', { chatId: 'c5', action: 'scroll_to' }), { code: 'browser_target' });
  await assert.rejects(tools.call('computer', { chatId: 'c5', action: 'scroll_to', ref: 'ref_9' }), { code: 'browser_ref' });
  const n = scrolls().length;
  assert.match((await tools.call('computer', { chatId: 'c5', action: 'scroll_to', ref: 'ref_1' })).content[0].text, /ref_1 is in view at 30,20/);
  assert.equal(scrolls().length, n + 1); assert.deepEqual(scrolls().at(-1)[1], { backendNodeId: 9 });
  assert.equal(moves().length, before, 'scroll_to sends no mouse event');
}
console.log('Browser tools: accessibility lines with refs, key chords, the chat\'s tabs and refusals, the open flow, the MCP child over the bridge with every tool name, sensitive-action pauses, ask mode, the allow-list, dialog dismissal, drag and scroll_to passed.');
