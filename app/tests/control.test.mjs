// Barkdown controlling itself (C094): the gate (main/control.js), the client and the `barkdown` CLI, without
// Electron. The window is a recorder here; what the window does with a command is the live tour's to prove.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const { createControl } = require('../main/control');
const { findInstance, listInstances, call, resolveUserData } = require('../main/control-client');
const { COMMANDS, FORBIDDEN } = require('../shared/control-commands');
const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cli = path.join(appRoot, 'main', 'cli', 'barkdown.js');

test('the app and the CLI read --user-data=~/folder as a folder in the home folder', () => {
  assert.equal(resolveUserData('~/x'), path.join(os.homedir(), 'x'));
  assert.equal(resolveUserData('~'), os.homedir());
  assert.equal(resolveUserData('rel'), path.resolve('rel'));
  assert.equal(resolveUserData('a~/b'), path.resolve('a~/b'), 'only a leading ~ is the home folder');
});

function exec(file, argv, env = process.env) {
  return new Promise(resolve => { const child = spawn(file, argv, { env }); let out = '', err = ''; child.stdout.on('data', d => { out += d; }); child.stderr.on('data', d => { err += d; }); child.on('close', code => resolve({ code, out, err })); child.stdin.end('from stdin\n'); });
}
function setup() {
  const userDataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'bd-control-'))), pointerDir = path.join(userDataDir, 'pointers');
  const seen = []; const state = { yolo: true };
  const control = createControl({ userDataDir, pointerDir, appVersion: 'test', execPath: process.execPath, fullYolo: () => state.yolo,
    mainHandlers: { status: () => ({ app: 'Barkdown', fullYolo: state.yolo }), 'settings.get': ({ key }) => ({ theme: 'dark' })[key] ?? { theme: 'dark' }, 'profile.list': () => [], 'library.status': () => ({}), 'provider.status': () => ({}), 'updates.status': () => ({}) },
    toWindow: async (command, args, timeoutMs, context) => { seen.push({ command, args, context }); return { command, args }; } });
  // Asynchronous on purpose: the app's side of the socket lives in this process and must keep answering.
  const run = (...argv) => exec(process.execPath, [cli, '--user-data', userDataDir, ...argv]);
  return { control, userDataDir, pointerDir, seen, state, run, pointer: () => findInstance({ userData: userDataDir }) };
}
const refused = async (promise, code) => { await assert.rejects(promise, error => { assert.equal(error.code, code, error.message); return true; }); };

test('a client finds the app through its pointer and is refused without the token', async () => {
  const t = setup();
  try {
    const pointer = t.pointer();
    assert.equal((await call(pointer, 'status')).app, 'Barkdown');
    if (process.platform !== 'win32') for (const file of [path.join(t.userDataDir, 'control.json'), path.join(t.pointerDir, `${process.pid}.json`)]) assert.equal(fs.statSync(file).mode & 0o777, 0o600, 'pointer is the person\'s alone');
    await refused(call({ ...pointer, token: 'x'.repeat(48) }, 'status'), 'refused');
    await refused(call({ ...pointer, token: '' }, 'status'), 'refused');
    assert.equal(findInstance({ pointerDir: t.pointerDir, env: {} }).pid, process.pid, 'the only running app is found without naming it');
    // The temp folder is rarely under the real home folder, so point the home folder at its parent for this check.
    const home = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
    try {
      process.env.HOME = process.env.USERPROFILE = path.dirname(t.userDataDir);
      assert.equal(findInstance({ userData: '~/' + path.basename(t.userDataDir) }).socket, pointer.socket, '--user-data=~/folder finds the app in the home folder');
    } finally { for (const [key, value] of Object.entries(home)) if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    assert.equal(findInstance({ pointerDir: path.join(t.userDataDir, 'none'), env: { BARKDOWN_CONTROL: pointer.file } }).pid, process.pid, 'a shell the app started finds it through BARKDOWN_CONTROL');
    if (process.platform !== 'win32') {
      fs.writeFileSync(path.join(t.pointerDir, 'stale.json'), JSON.stringify({ version: 1, pid: process.pid, socket: path.join(t.userDataDir, 'gone.sock'), token: 'x'.repeat(48), userData: 'stale' }));
      assert.equal(findInstance({ pointerDir: t.pointerDir, env: {} }).socket, pointer.socket, 'a leftover pointer with a live pid but no socket is not counted');
    }
  } finally { t.control.close(); }
  assert.throws(() => findInstance({ userData: t.userDataDir }), /No Barkdown is running/);
  assert.equal(fs.existsSync(path.join(t.userDataDir, 'control.json')), false, 'closing removes the pointer');
});

test('BARKDOWN_USER_DATA in the environment picks that app and --instance still wins', async () => {
  const t = setup(), none = path.join(t.userDataDir, 'none'), elsewhere = path.join(t.userDataDir, 'elsewhere');
  try {
    const pointer = t.pointer();
    assert.equal(findInstance({ pointerDir: none, env: { BARKDOWN_USER_DATA: t.userDataDir } }).socket, pointer.socket, 'the folder in the environment names the app');
    assert.equal(findInstance({ pointerDir: t.pointerDir, env: { BARKDOWN_INSTANCE: String(process.pid) } }).socket, pointer.socket, 'the pid in the environment names the app');
    assert.throws(() => findInstance({ pointerDir: none, env: { BARKDOWN_USER_DATA: elsewhere, BARKDOWN_CONTROL: pointer.file } }), error => error.message === `No Barkdown is running on ${elsewhere}.`, 'the environment is read before BARKDOWN_CONTROL, with the flag\'s words');
    assert.equal(findInstance({ instance: process.pid, pointerDir: t.pointerDir, env: { BARKDOWN_USER_DATA: elsewhere } }).socket, pointer.socket, '--instance wins over the environment');
    assert.equal(findInstance({ userData: t.userDataDir, pointerDir: none, env: { BARKDOWN_INSTANCE: '1' } }).socket, pointer.socket, '--user-data wins over the environment');
    assert.equal(findInstance({ pointerDir: none, env: { BARKDOWN_USER_DATA: ' ', BARKDOWN_INSTANCE: '', BARKDOWN_CONTROL: pointer.file } }).socket, pointer.socket, 'blank variables are ignored');
    const env = { ...process.env, BARKDOWN_USER_DATA: t.userDataDir }; delete env.BARKDOWN_CONTROL; delete env.BARKDOWN_INSTANCE;
    const r = await exec(process.execPath, [cli, 'status', '--json'], env);
    assert.equal(r.code, 0, r.err); assert.equal(JSON.parse(r.out).result.app, 'Barkdown', 'barkdown status answers without --user-data');
  } finally { t.control.close(); }
});

test('a call that times out under a second names the milliseconds, never a zero wait', async () => {
  const dir = fs.mkdtempSync(path.join(fs.existsSync('/tmp') ? '/tmp' : os.tmpdir(), 'bd-silent-'));
  const socket = process.platform === 'win32' ? `\\\\.\\pipe\\bd-silent-${process.pid}` : path.join(dir, 's.sock');
  const server = net.createServer(() => {}); await new Promise(resolve => server.listen(socket, resolve));
  try {
    await assert.rejects(call({ socket, token: 'x' }, 'status', {}, { timeoutMs: 400 }), error => {
      assert.equal(error.code, 'timeout'); assert.match(error.message, /within 400 ms/); assert.doesNotMatch(error.message, /within 0 s/); return true;
    });
  } finally { server.close(); }
});

test('administrative commands run by default and Ask first blocks them before they reach the window', async () => {
  const t = setup();
  try {
    const pointer = t.pointer(), admin = COMMANDS.filter(c => c.tier === 'admin');
    assert.ok(admin.some(c => c.name === 'settings.set') && admin.some(c => c.name === 'profile.switch') && admin.some(c => c.name === 'chat.delete'));
    const listed = await call(pointer, 'commands');
    assert.deepEqual((await call(pointer, 'commands', { group: 'app' })).map(c => c.name), ['status', 'commands', 'log']);
    assert.equal(listed.find(c => c.name === 'settings.set').available, true);
    assert.equal(listed.find(c => c.name === 'chat.new').available, true);
    assert.deepEqual((await call(pointer, 'settings.set', { _: ['theme', 'dark'] })).args, { key: 'theme', value: 'dark' });
    t.state.yolo = false;
    for (const command of admin) await refused(call(pointer, command.name, { _: ['a', 'b'] }), 'full_yolo_required');
    assert.equal(t.seen.length, 1, 'Ask first keeps every later administrative command out of the window');
    assert.equal((await call(pointer, 'commands')).find(c => c.name === 'settings.set').available, false);
  } finally { t.control.close(); }
});

test('approval policy, quitting and restarting are never commands, with either approval choice', async () => {
  const t = setup();
  try {
    const pointer = t.pointer();
    for (const yolo of [false, true]) {
      t.state.yolo = yolo;
      for (const name of Object.keys(FORBIDDEN)) await refused(call(pointer, name, {}), 'forbidden');
      for (const name of ['FullYolo.On', 'APP.QUIT']) await refused(call(pointer, name, {}), 'forbidden');
    }
    // No approvals is active here: commands still cannot change the approval choice or write secrets.
    t.state.yolo = true;
    for (const key of ['approvals', 'control.fullYolo', 'control', 'apiKey', 'apiKeyEncrypted', 'barkpark.token', 'barkpark.tokenEncrypted', 'barkpark.local.source']) await refused(call(pointer, 'settings.set', { key, value: true }), 'forbidden');
    assert.equal(t.seen.length, 0);
    assert.ok(!COMMANDS.some(c => /quit|relaunch|restart|install|yolo|approval/i.test(c.name)), 'the catalogue holds no command that changes Barkdown lifecycle or approval policy');
    await refused(t.control.invoke('fullyolo.on', {}, 'assistant', { chatId: 'c1' }), 'forbidden');
  } finally { t.control.close(); }
});

test('arguments: positionals, types, aliases, what is missing and what is unknown', async () => {
  const t = setup();
  try {
    const pointer = t.pointer();
    assert.deepEqual((await call(pointer, 'agent.add', { _: ['Research'], message: 'go', wait: 'true' })), { command: 'chat.new', args: { title: 'Research', message: 'go', wait: true } });
    assert.deepEqual((await call(pointer, 'chat.read', { last: '3' })).args, { last: 3 });
    await refused(call(pointer, 'chat.send', {}), 'usage');
    await refused(call(pointer, 'chat.read', { nope: 1 }), 'usage');
    for (const [name, args] of [['chat.read', { last: true }], ['chat.set', { model: true }], ['log', { limit: true }], ['chat.send', { message: 'hi', image: [true] }]]) await assert.rejects(call(pointer, name, args), error => error.code === 'usage' && new RegExp(`${Object.keys(args).at(-1)} needs a value`).test(error.message));
    // An empty --rev= or a blank --minutes= is refused rather than read as 0 through Number('').
    for (const [name, args] of [['note.edit', { note: 'a', markdown: 'b', rev: '' }], ['goal.new', { objective: 'x', minutes: ' ' }]]) await assert.rejects(call(pointer, name, args), error => error.code === 'usage' && new RegExp(`${Object.keys(args).at(-1)} needs a value`).test(error.message));
    await refused(call(pointer, 'chat.open', { _: ['a', 'b'] }), 'usage');
    // A misspelt flag is named, not hidden behind the missing argument it was meant to fill.
    await assert.rejects(call(pointer, 'chat.open', { chatt: 'x' }), error => error.code === 'usage' && /no argument "chatt"/.test(error.message));
    // Inherited names are not arguments either.
    for (const name of ['constructor', 'toString']) await assert.rejects(call(pointer, 'status', { [name]: 'x' }), error => error.code === 'usage' && new RegExp(`no argument "${name}"`).test(error.message));
    await refused(call(pointer, 'chat.frobnicate', {}), 'unknown_command');
    // What changed something is logged; reads are not.
    const log = await call(pointer, 'log', { limit: 10 });
    assert.deepEqual(log.map(entry => entry.command), ['chat.new']);
    assert.equal(log[0].origin, 'cli');
    // A limit of zero, below zero or with a fraction is refused, not read as the default or the whole log.
    for (const limit of [0, -5, 1.5]) await refused(call(pointer, 'log', { limit }), 'usage');
    // The window's counts slice the same way.
    for (const last of [0, -3, 1.5]) await assert.rejects(call(pointer, 'chat.read', { last }), error => error.code === 'usage' && /last must be a positive whole number/.test(error.message));
    for (const lines of [0, -3, 1.5]) await assert.rejects(call(pointer, 'terminal.read', { lines }), error => error.code === 'usage' && /lines must be a positive whole number/.test(error.message));
    // An assistant's command carries its chat, so "this chat" means its own.
    await t.control.invoke('tab.list', {}, 'assistant', { chatId: 'c9' });
    assert.deepEqual(t.seen.at(-1).context, { chatId: 'c9' });
    // A positional after a flag that named the first argument fills the next one.
    assert.deepEqual((await call(pointer, 'tab.rename', { tab: '2', _: ['Docs'] })).args, { tab: '2', title: 'Docs' });
    await refused(call(pointer, 'tab.rename', { tab: '2', _: ['Docs', 'extra'] }), 'usage');
  } finally { t.control.close(); }
});

test('the barkdown CLI: words to commands, flags, standard input, exit codes, help', async () => {
  const t = setup();
  try {
    let r = await t.run('chat', 'send', 'hello there', '--wait', '--json');
    assert.equal(r.code, 0, r.err); assert.deepEqual(JSON.parse(r.out).result, { command: 'chat.send', args: { message: 'hello there', wait: true } });
    r = await t.run('chat.send', '-', '--chat', 'Research', '--json');
    assert.deepEqual(JSON.parse(r.out).result.args, { message: 'from stdin\n', chat: 'Research' });
    r = await t.run('agent', 'add', 'Helper', '--folder', '.', '--json');
    assert.equal(JSON.parse(r.out).result.args.folder, process.cwd());
    r = await t.run('chat', 'new', '--folder', 'C:\\new\\notes', '--message', 'a\\nb', '--json');
    assert.equal(JSON.parse(r.out).result.args.folder, path.resolve('C:\\new\\notes'), 'a path keeps its backslashes');
    assert.equal(JSON.parse(r.out).result.args.message, 'a\nb', 'text still turns \\n into a line break');
    r = await t.run('profile', 'export', 'backups', '--json');
    assert.equal(r.code, 0, r.out + r.err); assert.equal(JSON.parse(r.out).result.args.folder, path.resolve('backups'), 'a folder given as a word is resolved here');
    r = await t.run('profile', 'import', 'C:\\new\\x', '--json');
    assert.equal(JSON.parse(r.out).result.args.folder, path.resolve('C:\\new\\x'), 'a folder given as a word keeps its backslashes');
    r = await t.run('note', 'edit', 'Standup', '- a\\n- b', '--json');
    assert.equal(JSON.parse(r.out).result.args.markdown, '- a\n- b', 'a later word turns \\n into a line break too');
    r = await t.run('status'); assert.equal(r.code, 0); assert.match(r.out, /app: Barkdown/);
    r = await t.run('status', '--json=no'); assert.equal(r.code, 0, r.err); assert.match(r.out, /app: Barkdown/, '--json=no prints plain text');
    r = await t.run('status', '--json=sure'); assert.equal(r.code, 2); assert.match(r.err, /--json must be yes or no/);
    r = await t.run('--version=off', 'status'); assert.equal(r.code, 0, r.err); assert.match(r.out, /app: Barkdown/, '--version=off runs the command');
    r = await t.run('status', '--help=maybe'); assert.equal(r.code, 2); assert.match(r.err, /--help must be yes or no/);
    r = await t.run('--version'); assert.equal(r.code, 0, r.err); assert.equal(r.out, 'test\n', 'the running app\'s version from its pointer');
    r = await t.run('--version', '--json'); assert.deepEqual(JSON.parse(r.out), { version: 'test', pid: process.pid });
    r = await t.run('commands', 'chat'); assert.equal(r.code, 0); assert.match(r.out, /chat\.send/); assert.doesNotMatch(r.out, /note\.new/);
    r = await t.run('commands', 'chats'); assert.equal(r.code, 2); assert.match(r.err, /no command group "chats"\. Groups: .*\bchat\b/);
    assert.match(r.err, /Groups: app,/); assert.doesNotMatch(r.err, /\bstatus\b/, 'a command without a dot is listed as group app');
    r = await t.run('commands', 'app'); assert.equal(r.code, 0, r.err); assert.match(r.out, /status/); assert.match(r.out, /log/); assert.doesNotMatch(r.out, /chat\.send/);
    r = await t.run('settings', 'set', 'theme', 'dark'); assert.equal(r.code, 0, r.err);
    r = await t.run('settings', 'set', 'approvals', 'ask'); assert.equal(r.code, 4); assert.match(r.err, /only be changed in the Barkdown window/);
    t.state.yolo = false;
    r = await t.run('settings', 'set', 'theme', 'dark'); assert.equal(r.code, 4); assert.match(r.err, /Full YOLO/);
    r = await t.run('fullyolo', 'on'); assert.equal(r.code, 4); assert.match(r.err, /approval mode.*Barkdown window/i);
    r = await t.run('app', 'quit'); assert.equal(r.code, 4); assert.match(r.err, /does not turn itself off/);
    r = await t.run('chat', 'send'); assert.equal(r.code, 2); assert.match(r.err, /needs message/);
    r = await t.run('chat', 'frobnicate'); assert.equal(r.code, 2, 'an unknown command is a usage mistake'); assert.match(r.err, /no command "chat frobnicate".*barkdown commands chat/);
    r = await t.run('help', 'chat', 'frobnicate'); assert.equal(r.code, 2); assert.match(r.err, /no command "chat frobnicate".*barkdown commands chat/);
    r = await t.run('status', '--timeout', 'abc'); assert.equal(r.code, 2); assert.match(r.err, /--timeout needs a positive number/);
    r = await t.run('status', '--timeout', '3000000'); assert.equal(r.code, 2); assert.match(r.err, /--timeout needs at most 2147483 seconds/);
    r = await t.run('chat', 'send', 'hi', '--wait=sure'); assert.equal(r.code, 2); assert.match(r.err, /wait must be yes or no/);
    r = await t.run('chat', 'send', 'hi', '--wait=off', '--json'); assert.equal(r.code, 0, r.err); assert.equal(JSON.parse(r.out).result.args.wait, false);
    r = await t.run('help', 'chat', 'send'); assert.equal(r.code, 0); assert.match(r.out, /barkdown chat send <message>/); assert.match(r.out, /--wait/);
    r = await t.run('chat', '--help'); assert.equal(r.code, 0, r.err); assert.match(r.out, /chat send/); assert.doesNotMatch(r.out, /note new/);
    r = await t.run('chat'); assert.equal(r.code, 2); assert.match(r.err, /chat send/); assert.doesNotMatch(r.err, /note new/);
    r = await t.run('help', 'settings', 'set'); assert.match(r.out, /Needs No approvals/);
    r = await t.run('settings', '--help'); assert.equal(r.code, 0, r.err); assert.match(r.out, /settings set .*\[needs No approvals\]/);
    r = await t.run(); assert.equal(r.code, 0); assert.match(r.out, /settings set .*\[needs No approvals\]/);
    // The launcher the app writes runs the same CLI on the app's own runtime.
    if (process.platform !== 'win32') { const launched = await exec(t.control.command, ['status', '--json'], { ...process.env, BARKDOWN_CONTROL: t.control.pointerFile }); assert.equal(launched.code, 0, launched.err); assert.equal(JSON.parse(launched.out).result.app, 'Barkdown'); }
  } finally { t.control.close(); }
  let r = await t.run('status'); assert.equal(r.code, 3); assert.match(r.err, /No Barkdown is running/);
  r = await t.run('--version'); assert.equal(r.code, 3); assert.match(r.err, /No Barkdown is running/);
});

test('every command in the catalogue has someone to carry it out', () => {
  const windowSource = fs.readFileSync(path.join(appRoot, 'renderer', 'src', 'control.js'), 'utf8'), mainSource = fs.readFileSync(path.join(appRoot, 'main', 'main.js'), 'utf8');
  for (const command of COMMANDS) {
    if (['commands', 'log'].includes(command.name)) continue;
    const source = command.where === 'renderer' ? windowSource : mainSource;
    assert.ok(source.includes(`'${command.name}': `) || source.includes(`    ${command.name}: `), `${command.name} (${command.where}) has no handler`);
    assert.ok(command.summary && command.example.startsWith('barkdown '), `${command.name} is described with an example`);
  }
  assert.doesNotMatch(windowSource, /setFullYolo/, 'the window\'s command handlers cannot reach the Full YOLO switch');
});

// C095: the wider catalogue rides the same gate.
test('the wider catalogue: what needs No approvals, what stays a person\'s, and files given more than once', async () => {
  const t = setup();
  try {
    const pointer = t.pointer(), tier = name => COMMANDS.find(c => c.name === name)?.tier;
    for (const name of ['note.delete', 'profile.export', 'profile.import', 'profile.discard', 'paper.switch', 'paper.rollback', 'paper.reconcile', 'provider.login']) assert.equal(tier(name), 'admin', name);
    for (const name of ['note.edit', 'note.undo', 'note.recover', 'goal.new', 'goal.start', 'goal.pause', 'goal.cancel', 'goal.open', 'provider.cancel']) assert.equal(tier(name), 'act', name);
    for (const name of ['note.deleted', 'profile.portable', 'paper.status', 'paper.compare', 'provider.check', 'goal.list']) assert.equal(tier(name), 'read', name);
    // A person's attestations and the restart after an export are never commands, in either approval mode.
    t.state.yolo = true;
    for (const name of ['goal.review', 'goal.accept', 'goal.complete', 'goal.reconcile', 'profile.restart', 'provider.logout']) await refused(call(pointer, name, {}), 'forbidden');
    assert.ok(!COMMANDS.some(c => /review|accept|complete|logout|signout/i.test(c.name)), 'no command attests a worker\'s result or signs out');
    assert.equal(t.seen.length, 0);
    // Required arguments.
    await refused(call(pointer, 'goal.new', { _: ['Ship it'] }), 'usage');
    await refused(call(pointer, 'note.edit', { _: ['Plan'] }), 'usage');
    await refused(call(pointer, 'paper.reconcile', { _: ['drafts.a'] }), 'usage');
    assert.deepEqual((await call(pointer, 'goal.new', { _: ['Ship it'], minutes: '30', start: 'false' })).args, { objective: 'Ship it', minutes: 30, start: false });
    assert.deepEqual((await call(pointer, 'note.edit', { _: ['Plan', '- one more'], rev: '4', mode: 'replace' })).args, { note: 'Plan', markdown: '- one more', rev: 4, mode: 'replace' });
    // A list of files: one becomes a list of one; an empty one is refused.
    assert.deepEqual((await call(pointer, 'chat.send', { _: ['look'], image: '/tmp/a.png' })).args.image, ['/tmp/a.png']);
    await refused(call(pointer, 'chat.send', { _: ['look'], image: [] }), 'usage');
    const r = await t.run('chat', 'send', 'look at these', '--image', 'a.png', '--image', '~/b.png', '--json');
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(JSON.parse(r.out).result.args, { message: 'look at these', image: [path.join(process.cwd(), 'a.png'), path.join(os.homedir(), 'b.png')] });
    const help = await t.run('help', 'note', 'edit'); assert.match(help.out, /--rev/); assert.match(help.out, /required for replace/);
  } finally { t.control.close(); }
});

test('regressions: empty --instance and --user-data, an @ folder, a stray word and a socket line that is not an object', async () => {
  const t = setup();
  try {
    let r = await t.run('status', '--instance'); assert.equal(r.code, 2, r.err); assert.match(r.err, /--instance needs a value/);
    r = await t.run('status', '--user-data='); assert.equal(r.code, 2, r.err); assert.match(r.err, /--user-data needs a value/);
    r = await t.run('chat', 'new', '--folder', '@archive', '--json'); assert.equal(r.code, 0, r.err);
    assert.equal(JSON.parse(r.out).result.args.folder, path.join(process.cwd(), '@archive'), 'a folder named @archive is not a file read');
    await assert.rejects(call(t.pointer(), 'status', { _: ['now'] }), error => error.code === 'usage' && /"now" is extra/.test(error.message));
    const pointer = t.pointer(), socket = net.connect(pointer.socket);
    const lines = await new Promise((resolve, reject) => {
      let buffer = ''; socket.on('error', reject);
      socket.on('data', chunk => { buffer += chunk; const got = buffer.split('\n').filter(Boolean); if (got.length >= 2) resolve(got.map(line => JSON.parse(line))); });
      socket.write('null\n' + JSON.stringify({ id: 2, token: pointer.token, command: 'status', args: {} }) + '\n');
    });
    socket.destroy();
    assert.deepEqual([lines[0].ok, lines[0].error.code], [false, 'bad_request']);
    assert.deepEqual([lines[1].id, lines[1].ok, lines[1].result.app], [2, true, 'Barkdown'], 'the connection keeps answering after a null line');
  } finally { t.control.close(); }
});

test('barkdown --csv prints a header and escaped rows and refuses --json with it', async () => {
  const { csv } = require('../main/cli/barkdown.js');
  const long = 'x'.repeat(80);
  assert.equal(csv([{ title: 'Plain', id: 1 }, { title: 'A, "quoted"\nline', id: 2, tags: ['a'] }, { title: long, id: null }]),
    `title,id\r\nPlain,1\r\n"A, ""quoted""\nline",2\r\n${long},\r\n`, 'commas, quotes and line breaks are quoted whole; a long cell is not cut');
  assert.equal(csv([{ title: '=1+1' }, { title: '@SUM(A1)' }, { n: -3 }]), "title,n\r\n'=1+1,\r\n'@SUM(A1),\r\n,-3\r\n",
    'a text cell that a spreadsheet would run as a formula gets a leading quote; a negative number stays a number');
  assert.equal(csv([]), '', 'an empty list prints nothing');
  assert.throws(() => csv({ app: 'Barkdown' }), /only a list answer prints as CSV/);
  const t = setup();
  try {
    let r = await t.run('status', '--csv'); assert.equal(r.code, 2); assert.match(r.err, /only a list answer prints as CSV/); assert.equal(r.out, '');
    r = await t.run('profile', 'list', '--csv'); assert.equal(r.code, 0, r.err); assert.equal(r.out, '');
    r = await t.run('profile', 'list', '--csv', '--json'); assert.equal(r.code, 2); assert.match(r.err, /--csv and --json cannot be used together/);
    r = await t.run('status', '--csv=maybe'); assert.equal(r.code, 2); assert.match(r.err, /--csv must be yes or no/);
    r = await t.run('status', '--csv=no'); assert.equal(r.code, 0, r.err); assert.match(r.out, /app: Barkdown/);
  } finally { t.control.close(); }
});

test('barkdown help all lists every catalogue command with its usage and example', async () => {
  // No app is running for this folder: the reference is the catalogue's.
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bd-help-all-'));
  const r = await exec(process.execPath, [cli, '--user-data', userDataDir, 'help', 'all']);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^# barkdown command reference\n/);
  const { helpFor } = require('../main/cli/barkdown.js');
  for (const command of COMMANDS) {
    const usage = helpFor(command).split('\n')[0];
    assert.ok(r.out.includes(`### ${command.name.replace('.', ' ')}\n\n\`${usage}\``), `${command.name} has a section with its usage`);
    assert.ok(r.out.includes(`Example: \`${command.example}\``), `${command.name} has its example`);
    for (const [name, spec] of Object.entries(command.args)) if (spec.required && spec.positional) assert.ok(r.out.includes(`- \`<${name}>\` ${spec.help} (required)`), `${command.name} marks <${name}> required`);
  }
  for (const group of new Set(COMMANDS.map(command => command.name.includes('.') ? command.name.split('.')[0] : 'app'))) assert.match(r.out, new RegExp(`^## ${group}$`, 'm'));
  assert.match(r.out, /Also: `barkdown agent add`/);
  assert.match(r.out, /Needs No approvals/);
});

test('barkdown wait exits 0 when an app appears and 3 when none does in time', async () => {
  const userDataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'bd-wait-'))), pointerDir = path.join(userDataDir, 'pointers');
  const run = (...argv) => exec(process.execPath, [cli, '--user-data', userDataDir, ...argv]);
  let r = await run('wait', 'abc'); assert.equal(r.code, 2); assert.match(r.err, /wait needs a positive number of seconds.*barkdown wait \[seconds\]/);
  r = await run('wait', '0'); assert.equal(r.code, 2);
  const started = Date.now();
  r = await run('wait', '1'); assert.equal(r.code, 3, r.err); assert.match(r.err, /Barkdown did not start within 1 s/);
  assert.ok(Date.now() - started >= 900, 'it waited the whole second');
  // The app starts while the CLI is already waiting for it.
  const waiting = run('wait', '10');
  await new Promise(resolve => setTimeout(resolve, 600));
  const control = createControl({ userDataDir, pointerDir, appVersion: 'test', execPath: process.execPath, fullYolo: () => true, mainHandlers: { status: () => ({ app: 'Barkdown' }) }, toWindow: async () => ({}) });
  try {
    r = await waiting; assert.equal(r.code, 0, r.err);
    r = await run('wait', '--json'); assert.equal(r.code, 0, r.err); assert.equal(JSON.parse(r.out).pid, process.pid, 'a running app answers at once');
  } finally { control.close(); }
});

test('the app writes a runnable launcher in the bin folder beside the pointer folder', async () => {
  const userDataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'bd-bin-'))), home = path.join(userDataDir, 'home'), pointerDir = path.join(home, '.barkdown', 'control');
  const control = createControl({ userDataDir, pointerDir, appVersion: 'test', execPath: process.execPath, fullYolo: () => true, mainHandlers: { status: () => ({ app: 'Barkdown' }) }, toWindow: async () => ({}) });
  try {
    assert.equal(control.stableBinDir, path.join(home, '.barkdown', 'bin'));
    for (const name of ['barkdown', 'barkdown.cmd']) assert.equal(fs.readFileSync(path.join(control.stableBinDir, name), 'utf8'), fs.readFileSync(path.join(control.binDir, name), 'utf8'), `${name} matches the profile's launcher`);
    assert.deepEqual(fs.readdirSync(control.stableBinDir).sort(), ['barkdown', 'barkdown.cmd'], 'no temporary file is left behind');
    if (process.platform !== 'win32') {
      const env = { ...process.env }; delete env.BARKDOWN_CONTROL;
      const r = await exec(path.join(control.stableBinDir, 'barkdown'), [], env);
      assert.equal(r.code, 0, r.err); assert.match(r.out, /settings set/, 'a plain terminal gets the command overview');
    }
  } finally { control.close(); }
});

test('barkdown instances lists live apps and marks a stale pointer', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'bd-instances-'))), pointerDir = path.join(root, 'pointers');
  assert.deepEqual(listInstances({ pointerDir }), [], 'no pointer folder is no app, not an error');
  fs.mkdirSync(pointerDir);
  const socket = path.join(root, 'live.sock'); fs.writeFileSync(socket, '');
  const dead = spawnSync(process.execPath, ['-e', '']).pid;
  const token = 'x'.repeat(48);
  fs.writeFileSync(path.join(pointerDir, `${process.pid}.json`), JSON.stringify({ version: 1, pid: process.pid, socket, token, userData: path.join(root, 'one'), appVersion: '1.2.3', startedAt: '2026-12-01T08:00:00.000Z' }));
  fs.writeFileSync(path.join(pointerDir, `${dead}.json`), JSON.stringify({ version: 1, pid: dead, socket: path.join(root, 'gone.sock'), token, userData: path.join(root, 'two'), appVersion: '1.2.2', startedAt: '2026-11-30T08:00:00.000Z' }));
  fs.writeFileSync(path.join(pointerDir, 'broken.json'), '{');
  const list = listInstances({ pointerDir });
  assert.equal(list.length, 2, 'an unreadable pointer is skipped');
  assert.deepEqual(list.find(row => row.pid === process.pid), { pid: process.pid, folder: path.join(root, 'one'), version: '1.2.3', started: '2026-12-01T08:00:00.000Z', state: 'running' });
  assert.equal(list.find(row => row.pid === dead).state, 'stale', 'a pointer whose app is gone is marked stale');
  assert.ok(list.every(row => !('token' in row) && !('socket' in row)), 'the list never shows the token');
});
