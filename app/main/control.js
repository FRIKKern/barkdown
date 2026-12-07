// Barkdown's control surface (C094). The running app listens on a private local socket; the `barkdown`
// CLI and the assistant's `app` tool send it commands from one catalogue (shared/control-commands.js).
// This module is the gate: it knows what each command is allowed to do and decides before anything runs.
//
//   barkdown CLI ─┐                          ┌─ main handlers (settings, profiles, status)
//                 ├─► socket + token ─► gate ┤
//   app tool ─────┘   (this file)            └─ the window: the same functions a person's click reaches
//
// Rules the gate holds, whatever the caller:
//   - an admin command (settings, profiles, deletions) runs in No approvals mode;
//   - approval mode changes, quitting and restarting belong to the person;
//   - secrets and the local runtime source are managed in the window.
const net = require('node:net');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { COMMANDS, FORBIDDEN, APPROVAL_SETTINGS, SETTINGS_NEVER, find } = require('../shared/control-commands');
const { controlRefusal } = require('./cli-spawn');

const POINTER_DIR = path.join(os.homedir(), '.barkdown', 'control');
const fail = (code, message) => Object.assign(new Error(message), { code });
const FULL_YOLO_NEEDED = 'This command needs No approvals (Full YOLO). A person can change the approval mode in the composer or Settings › Assistant.';

function createControl({ userDataDir, appVersion = '', fullYolo, cliLibrary = () => true, mainHandlers = {}, toWindow, docChannel = null, cliScript = path.join(__dirname, 'cli', 'barkdown.js'), execPath = process.execPath, pointerDir = POINTER_DIR, log = () => {} }) {
  const token = crypto.randomBytes(24).toString('hex');
  // A socket path has a short length limit, so it lives in the system's short temp folder, not in user data.
  const socketPath = process.platform === 'win32' ? `\\\\.\\pipe\\barkdown-control-${process.pid}-${crypto.randomBytes(4).toString('hex')}` : path.join(fs.mkdtempSync(path.join(fs.existsSync('/tmp') ? '/tmp' : os.tmpdir(), 'barkdown-')), 'control.sock');
  const auditFile = path.join(userDataDir, 'control-log.jsonl');
  const short = value => { try { const text = JSON.stringify(value); return text.length > 300 ? text.slice(0, 300) + '…' : text; } catch { return '…'; } };
  const audit = entry => { try { fs.appendFileSync(auditFile, JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n'); } catch {} };

  function describe(command, yolo) {
    return { name: command.name, ...(command.aliases ? { aliases: command.aliases } : {}), tier: command.tier, summary: command.summary, args: command.args, example: command.example, available: command.tier !== 'admin' || yolo, ...(command.tier === 'admin' && !yolo ? { needs: 'No approvals (Settings › Assistant)' } : {}) };
  }
  // Fill positionals, check what is required, and coerce the simple types.
  function prepare(command, raw = {}) {
    const args = { ...raw }, positional = Array.isArray(args._) ? args._ : []; delete args._;
    const names = Object.entries(command.args).filter(([, spec]) => spec.positional).map(([name]) => name);
    // A name already given as a flag is skipped, so `tab rename --tab 2 Docs` fills title rather than dropping Docs.
    const open = names.filter(name => args[name] === undefined);
    positional.forEach((value, index) => { const name = open[index]; if (!name) throw fail('usage', `${command.name} takes ${names.length ? `${names.length} word${names.length === 1 ? '' : 's'} (${names.join(', ')})` : 'no words'} after its name; "${value}" is extra`); args[name] = value; });
    // A misspelt flag is named before any missing-argument message, so the typo is what the person sees.
    // Own names only: an inherited name like constructor or toString is not an argument.
    for (const name of Object.keys(args)) if (!Object.hasOwn(command.args, name)) throw fail('usage', `${command.name} has no argument "${name}". It takes: ${Object.keys(command.args).join(', ') || 'nothing'}`);
    for (const [name, spec] of Object.entries(command.args)) {
      if (args[name] === undefined) { if (spec.required) throw fail('usage', `${command.name} needs ${name}: ${spec.help}. Example: ${command.example}`); continue; }
      // A bare flag (--limit with nothing after it) arrives as true; only a yes/no or JSON argument can mean that.
      if (spec.type !== 'boolean' && spec.type !== 'json' && [].concat(args[name]).includes(true)) throw fail('usage', `${name} needs a value`);
      // An empty --rev= or --minutes= would read as 0 through Number(''), so it needs a value too.
      if (spec.type === 'number' && typeof args[name] === 'string' && !args[name].trim()) throw fail('usage', `${name} needs a value`);
      if (spec.type === 'number') { const n = Number(args[name]); if (!Number.isFinite(n)) throw fail('usage', `${name} must be a number`); args[name] = n; }
      if (spec.type === 'boolean') {
        // A misspelled value (--wait=sure, --start=ture) is refused rather than quietly read as no.
        const word = String(args[name]);
        if (/^(1|true|yes|on)$/i.test(word)) args[name] = true;
        else if (/^(0|false|no|off)$/i.test(word)) args[name] = false;
        else throw fail('usage', `${name} must be yes or no (1/true/yes/on or 0/false/no/off), not "${word}"`);
      }
      if (spec.type === 'paths') { const list = (Array.isArray(args[name]) ? args[name] : [args[name]]).map(String).filter(Boolean); if (!list.length) throw fail('usage', `${name} needs a file path`); args[name] = list; }
      if (spec.type === 'json' && typeof args[name] === 'string') { try { args[name] = JSON.parse(args[name]); } catch { /* a bare word is a string */ } }
    }
    return args;
  }

  // Counts the log and the window turn into slice(-n).
  const COUNT_ARGS = { log: 'limit', 'chat.read': 'last', 'terminal.read': 'lines' };
  async function invoke(name, rawArgs = {}, origin = 'cli', context = {}) {
    const key = String(name || '').toLowerCase();
    if (FORBIDDEN[key]) throw fail('forbidden', FORBIDDEN[key]);
    const command = find(key);
    if (!command) throw fail('unknown_command', `There is no command "${name}". Run "barkdown commands" to see what there is.`);
    // The dev app's fence (app/main/cli-spawn.js), decided from main's own state and its read of the setting now.
    const refusal = controlRefusal(command.name, Boolean(cliLibrary()));
    if (refusal) throw fail('dev_cli_library', refusal);
    const yolo = Boolean(fullYolo());
    if (command.tier === 'admin' && !yolo) throw fail('full_yolo_required', FULL_YOLO_NEEDED);
    const args = prepare(command, rawArgs);
    if (command.name === 'settings.set') {
      const settingKey = String(args.key);
      if (APPROVAL_SETTINGS.test(settingKey)) throw fail('forbidden', FORBIDDEN['fullyolo.set']);
      if (SETTINGS_NEVER.some(rule => rule.test(settingKey))) throw fail('forbidden', `Change the protected setting "${settingKey}" in the Barkdown window.`);
    }
    if (command.name === 'commands') {
      const group = args.group ? String(args.group).toLowerCase() : '';
      // A name without a dot (status, commands, log) belongs to group "app", as the CLI overview shows it.
      const headOf = c => c.name.includes('.') ? c.name.split('.')[0] : 'app';
      const listed = COMMANDS.filter(c => !group || headOf(c) === group || c.name === group);
      // A misspelt group ("chats") is a usage mistake, not an empty catalogue.
      if (group && !listed.length) throw fail('usage', `There is no command group "${args.group}". Groups: ${[...new Set(COMMANDS.map(headOf))].join(', ')}`);
      return listed.map(c => describe(c, yolo));
    }
    // slice(-0) is everything and slice(-(-5)) drops the first five, so only a positive whole number is a count.
    const countArg = COUNT_ARGS[command.name];
    if (countArg && args[countArg] !== undefined && !(Number.isInteger(args[countArg]) && args[countArg] > 0)) throw fail('usage', `${countArg} must be a positive whole number, not ${args[countArg]}`);
    if (command.name === 'log') {
      let lines = []; try { lines = fs.readFileSync(auditFile, 'utf8').trim().split('\n').filter(Boolean); } catch {} return lines.slice(-(args.limit ?? 20)).map(line => { try { return JSON.parse(line); } catch { return { raw: line }; } });
    }
    const started = Date.now();
    try {
      const result = command.where === 'main' ? await mainHandlers[command.name](args) : await toWindow(command.name, args, command.timeoutMs || 30000, context);
      if (command.tier !== 'read') audit({ origin, command: command.name, args: short(args), ok: true, ms: Date.now() - started });
      return result;
    } catch (error) { audit({ origin, command: command.name, args: short(args), ok: false, error: String(error.message).slice(0, 200) }); throw error; }
  }

  const server = net.createServer(socket => {
    let buffer = '';
    socket.on('data', chunk => {
      buffer += chunk.toString('utf8'); let index;
      while ((index = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, index); buffer = buffer.slice(index + 1); if (!line.trim()) continue;
        let message; try { message = JSON.parse(line); if (!message || typeof message !== 'object' || Array.isArray(message)) throw new Error('not an object'); } catch { socket.write(JSON.stringify({ id: null, ok: false, error: { code: 'bad_request', message: 'bad json' } }) + '\n'); continue; }
        const reply = value => { try { socket.write(JSON.stringify({ id: message.id, ...value }) + '\n'); } catch {} };
        // A line that is not a JSON object (null, a number, an array) is answered as bad JSON above.
        // A document-server read (doc-channel.js) is served only by its own token and never becomes a command.
        if ('docToken' in message) {
          if (!docChannel) { reply({ ok: false, error: { code: 'refused', message: 'refused' } }); continue; }
          docChannel.serve(message).then(result => reply({ ok: true, result }), error => reply({ ok: false, error: { code: error.code || 'failed', message: error.message } }));
          continue;
        }
        const given = Buffer.from(String(message.token || '')), expected = Buffer.from(token);
        if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) { reply({ ok: false, error: { code: 'refused', message: 'refused' } }); continue; }
        invoke(message.command, message.args || {}, 'cli').then(result => reply({ ok: true, result }), error => reply({ ok: false, error: { code: error.code || 'failed', message: error.message } }));
      }
    });
    socket.on('error', () => {});
  });
  server.on('error', error => log('[control] ' + error.message));
  server.listen(socketPath);

  // Where a client finds this app: one pointer in user data, one in a well-known folder so a plain
  // `barkdown` in any terminal finds the running app. Both are readable by the person only.
  const pointer = { version: 1, pid: process.pid, socket: socketPath, token, userData: userDataDir, appVersion, startedAt: new Date().toISOString() };
  const pointerFiles = [path.join(userDataDir, 'control.json'), path.join(pointerDir, `${process.pid}.json`)];
  for (const file of pointerFiles) { try { fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 }); fs.writeFileSync(file, JSON.stringify(pointer, null, 2) + '\n', { mode: 0o600 }); } catch (error) { log('[control] pointer: ' + error.message); } }

  // The command itself: a small launcher that runs the CLI on this app's own runtime, so it works where no
  // Node is installed. It is written beside the user data (the app's terminal tabs get that folder on their
  // PATH) and into a stable bin folder beside the pointer folder (by default ~/.barkdown/bin), which a person
  // adds to PATH once for every terminal. The CLI finds the app through the pointers, so whichever app wrote
  // the stable launcher last does not matter; write-then-rename leaves a whole file when two start at once.
  const binDir = path.join(userDataDir, 'bin');
  const stableBinDir = path.join(path.dirname(pointerDir), 'bin');
  const electron = Boolean(process.versions.electron);
  const launchers = {
    barkdown: { text: `#!/bin/sh\n# Barkdown's command line (written by the app at start; do not edit).\n${electron ? 'ELECTRON_RUN_AS_NODE=1 ' : ''}exec "${execPath}" "${cliScript}" "$@"\n`, mode: 0o755 },
    'barkdown.cmd': { text: `@echo off\r\nrem Barkdown's command line (written by the app at start; do not edit).\r\n${electron ? 'set ELECTRON_RUN_AS_NODE=1\r\n' : ''}"${execPath}" "${cliScript}" %*\r\n` },
  };
  for (const dir of [binDir, stableBinDir]) {
    try {
      fs.mkdirSync(dir, { recursive: true });
      for (const [name, { text, mode }] of Object.entries(launchers)) {
        const file = path.join(dir, name), temp = `${file}.${process.pid}-${crypto.randomBytes(4).toString('hex')}.tmp`;
        try { fs.writeFileSync(temp, text, mode ? { mode } : undefined); fs.renameSync(temp, file); } catch (error) { try { fs.unlinkSync(temp); } catch {} throw error; }
      }
    } catch (error) { log('[control] launcher: ' + error.message); }
  }

  const env = () => ({ BARKDOWN_CONTROL: pointerFiles[0], BARKDOWN_BIN: binDir });
  function close() { try { server.close(); } catch {} for (const file of pointerFiles) { try { fs.unlinkSync(file); } catch {} } if (process.platform !== 'win32') { try { fs.rmSync(path.dirname(socketPath), { recursive: true, force: true }); } catch {} } }
  return Object.freeze({ invoke, env, close, socketPath, pointerFile: pointerFiles[0], binDir, stableBinDir, command: path.join(binDir, process.platform === 'win32' ? 'barkdown.cmd' : 'barkdown') });
}

module.exports = { createControl, POINTER_DIR, FULL_YOLO_NEEDED };
