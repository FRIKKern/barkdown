#!/usr/bin/env node
// `barkdown`: the command line of the running Barkdown app (C094).
//
//   barkdown <group> <action> [arguments] [--flag value]     barkdown chat send "Summarise the tabs" --wait
//   barkdown commands [group]                                what there is, and what may run now
//   barkdown help <command>                                  one command in full
//   barkdown help all                                        every command in full, as one Markdown page
//
// It carries nothing out itself: it finds the running app (main/control-client.js) and sends one command.
// What may run is decided by the app (main/control.js), so this file holds no rule that matters.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { findInstance, listInstances, call } = require('../control-client');
const { COMMANDS, FORBIDDEN, find } = require('../../shared/control-commands');

// An unknown command and a choice between running apps are usage mistakes, as in `barkdown help`.
const EXIT = { ok: 0, failed: 1, usage: 2, unknown_command: 2, ambiguous: 2, not_running: 3, full_yolo_required: 4, forbidden: 4 };
const GLOBAL = new Set(['json', 'csv', 'instance', 'user-data', 'timeout', 'help', 'version']);

// "chat send hello" and "chat.send hello" name the same command; the longest match wins, so "commands chat"
// is the command `commands` with one argument.
function resolve(words) {
  for (const take of [2, 1]) { if (words.length < take) continue; const name = words.slice(0, take).join('.').toLowerCase(); if (find(name) || FORBIDDEN[name]) return { name, rest: words.slice(take) }; }
  return { name: (words[0] || '').toLowerCase(), rest: words.slice(1) };
}
function parse(argv) {
  const words = [], flags = {}, globals = {};
  for (let i = 0; i < argv.length; i++) {
    const item = argv[i];
    if (item === '--') { words.push(...argv.slice(i + 1)); break; }
    if (item.startsWith('--') && item.length > 2) {
      let [key, value] = item.slice(2).split(/=(.*)/s, 2);
      const negated = key.startsWith('no-') && value === undefined; if (negated) key = key.slice(3);
      if (value === undefined) value = negated ? false : (i + 1 < argv.length && !/^--./.test(argv[i + 1]) && !(GLOBAL.has(key) && ['json', 'csv', 'help', 'version'].includes(key)) && takesValue(key, words) ? argv[++i] : true);
      const name = key.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      // A flag that takes several files (--image a.png --image b.png) collects them.
      if (!GLOBAL.has(key) && find(resolve(words).name)?.args[name]?.type === 'paths') (flags[name] ||= []).push(value);
      else (GLOBAL.has(key) ? globals : flags)[name] = value;
    } else if (item === '-h') globals.help = true;
    else words.push(item);
  }
  return { words, flags, globals };
}
// A flag swallows the next word unless the command says it is a yes/no flag.
function takesValue(key, words) {
  if (['json', 'csv', 'help', 'version'].includes(key)) return false;
  const command = find(resolve(words).name); const spec = command?.args[key.replace(/-([a-z])/g, (_, c) => c.toUpperCase())];
  return !spec || spec.type !== 'boolean';
}
// "-" is standard input and "@file" is a file, for text that does not fit a command line.
// A path is taken as written: "@archive" and "-" are folder names, not reads.
function expand(value, literal = false) {
  if (literal) return value;
  if (value === '-') return fs.readFileSync(0, 'utf8');
  if (typeof value === 'string' && value.startsWith('@') && value.length > 1) { try { return fs.readFileSync(value.slice(1), 'utf8'); } catch (error) { throw Object.assign(new Error(`Could not read ${value.slice(1)}: ${error.message}`), { code: 'usage' }); } }
  return typeof value === 'string' && !literal ? value.replace(/\\n/g, '\n') : value;
}
// A folder is named the way a shell names it: relative to here, or from the home folder; "none" stays a word.
const resolvePath = (value, word = 'none') => typeof value !== 'string' || value === word ? value : path.resolve(value.replace(/^~(?=$|[\\/])/, os.homedir()));

const usageOf = command => `barkdown ${command.name.replace('.', ' ')}${Object.entries(command.args).map(([name, spec]) => spec.positional ? (spec.required ? ` <${name}>` : ` [${name}]`) : '').join('')}${Object.entries(command.args).some(([, spec]) => !spec.positional) ? ' [flags]' : ''}`;
function helpFor(command) {
  const lines = [usageOf(command), '', '  ' + command.summary, ''];
  for (const [name, spec] of Object.entries(command.args)) lines.push(`  ${(spec.positional ? `<${name}>` : `--${name.replace(/[A-Z]/g, c => '-' + c.toLowerCase())}`).padEnd(14)} ${spec.help}${spec.required ? ' (required)' : ''}`);
  if (command.aliases) lines.push('', '  Also: ' + command.aliases.map(a => 'barkdown ' + a.replace('.', ' ')).join(', '));
  if (command.tier === 'admin') lines.push('', '  Needs No approvals (Full YOLO). Change the approval mode in the composer or Settings › Assistant.');
  lines.push('', '  Example: ' + command.example);
  return lines.join('\n');
}
const headOf = command => command.name.includes('.') ? command.name.split('.')[0] : 'app';
// `barkdown help all`: every command's full help as one Markdown page, from the catalogue, so it needs no app
// and cannot drift. A code span is fenced with more backticks than it holds, as Markdown asks.
const codeSpan = text => { const fence = '`'.repeat(Math.max(0, ...(String(text).match(/`+/g) || []).map(run => run.length)) + 1); return fence.length > 1 ? `${fence} ${text} ${fence}` : `\`${text}\``; };
function reference() {
  const groups = new Map();
  for (const command of COMMANDS) (groups.get(headOf(command)) || groups.set(headOf(command), []).get(headOf(command))).push(command);
  const lines = ['# barkdown command reference', '', 'Every command of the running Barkdown app, from its catalogue. Text arguments take `-` for standard input and `@file` for a file; every command also takes `--json`, `--instance <pid>`, `--user-data <dir>` and `--timeout <seconds>`.'];
  for (const [group, commands] of groups) {
    lines.push('', `## ${group}`);
    for (const command of commands) {
      lines.push('', `### ${command.name.replace('.', ' ')}`, '', codeSpan(usageOf(command)), '', command.summary);
      const args = Object.entries(command.args);
      if (args.length) lines.push('', ...args.map(([name, spec]) => `- ${codeSpan(spec.positional ? `<${name}>` : `--${name.replace(/[A-Z]/g, c => '-' + c.toLowerCase())}`)} ${spec.help}${spec.required ? ' (required)' : ''}`));
      if (command.aliases) lines.push('', 'Also: ' + command.aliases.map(a => codeSpan('barkdown ' + a.replace('.', ' '))).join(', '));
      if (command.tier === 'admin') lines.push('', 'Needs No approvals (Full YOLO). Change the approval mode in the composer or Settings › Assistant.');
      lines.push('', 'Example: ' + codeSpan(command.example));
    }
  }
  return lines.join('\n');
}
// "barkdown chat" names a group, not a command: it is answered with that group's part of the overview.
const groupNamed = name => !find(name) && !FORBIDDEN[name] && COMMANDS.some(command => headOf(command) === name) ? name : null;
// "chat frobnicate" names a group that exists with an action it lacks: both words are reported, with the group's list.
function unknownIn(name, words) {
  const group = words.length > 1 ? groupNamed(words[0].toLowerCase()) : null;
  const message = group ? `There is no command "${group} ${words[1]}". Run "barkdown commands ${group}".` : `There is no command "${name}". Run "barkdown commands".`;
  return Object.assign(new Error(message), { code: 'usage' });
}
function overview(list = COMMANDS.map(c => ({ ...c, available: true })), only = null) {
  const lines = ['barkdown: control the running Barkdown app', '', `Usage: barkdown ${only || '<group>'} <action> [arguments] [--flag value] [--json]`, ''];
  let group = null;
  for (const command of list) {
    const head = headOf(command);
    if (only && head !== only) continue;
    if (head !== group) { group = head; lines.push(group); }
    lines.push(`  ${command.name.replace('.', ' ').padEnd(20)} ${command.summary}${command.tier === 'admin' ? (command.available ? '  [No approvals]' : '  [needs No approvals]') : ''}`);
  }
  lines.push('', 'Everywhere: --json for the raw answer, --csv for a list answer as CSV (a text cell starting with = + - or @ starts with a single quote so a spreadsheet does not run it as a formula), --instance <pid> or --user-data <dir> to pick an app, --timeout <seconds>, --version for the running app\'s version, and --help or -h for one command or group.', 'Text arguments take "-" for standard input and "@file" for a file.', 'Tab completion: barkdown completion zsh, bash or fish prints a script for that shell.', 'Running apps: barkdown instances lists each one with its folder, version and start time.', 'Approval mode changes, quitting and restarting belong to the person.');
  return lines.join('\n');
}

// `barkdown completion zsh|bash|fish`: tab completion built from the catalogue, so it cannot drift from the app.
// Every name in the catalogue is a plain word (letters, digits, dashes), so it sits unquoted in a shell script.
const SHELLS = ['zsh', 'bash', 'fish'];
const GLOBAL_FLAGS = ['--json', '--csv', '--instance', '--user-data', '--timeout', '--help', '--version'];
function completionWords() {
  const plain = word => /^[a-z0-9-]+$/i.test(word);
  const top = new Set(), groups = new Map(), flags = new Map();
  for (const command of COMMANDS) {
    const own = Object.keys(command.args).map(name => '--' + name.replace(/[A-Z]/g, c => '-' + c.toLowerCase())).filter(flag => plain(flag.slice(2)));
    for (const name of [command.name, ...(command.aliases || [])]) {
      const [head, action] = name.split('.');
      if (!plain(head) || (action !== undefined && !plain(action))) continue;
      top.add(head);
      if (action !== undefined) (groups.get(head) || groups.set(head, []).get(head)).push(action);
      flags.set(action === undefined ? head : `${head} ${action}`, [...own, ...GLOBAL_FLAGS].join(' '));
    }
  }
  const words = [...top].join(' ');
  groups.set('help', [...top]); groups.set('completion', SHELLS);
  return { top: `${words} help completion`, groups: [...groups].map(([group, actions]) => [group, actions.join(' ')]), flags: [...flags].map(([key, list]) => [key, key.includes(' ') ? `'${key}'` : `'${key} '*`, list]) };
}
function completionScript(shell) {
  const { top, groups, flags } = completionWords();
  if (shell === 'zsh') return ['#compdef barkdown', '# barkdown completion zsh: put it on $fpath as _barkdown, or source it.', '_barkdown() {', '  local -a list', '  if [[ ${words[CURRENT]} == -* ]]; then', '    case "${words[2]} ${words[3]}" in',
    ...flags.map(([, pattern, list]) => `      ${pattern}) list=(${list}) ;;`), `      *) list=(${GLOBAL_FLAGS.join(' ')}) ;;`, '    esac', '  elif (( CURRENT == 2 )); then', `    list=(${top})`, '  elif (( CURRENT == 3 )); then', '    case ${words[2]} in',
    ...groups.map(([group, list]) => `      ${group}) list=(${list}) ;;`), '    esac', '  fi', '  if (( ${#list} )); then compadd -- $list; else _files; fi', '}',
    'if [[ ${zsh_eval_context[-1]} == loadautofunc ]]; then _barkdown "$@"; else compdef _barkdown barkdown; fi'].join('\n');
  if (shell === 'bash') return ['# barkdown completion bash: source it, e.g. from ~/.bashrc.', '_barkdown() {', '  local cur=${COMP_WORDS[COMP_CWORD]} list=', '  if [[ $cur == -* ]]; then', '    case "${COMP_WORDS[1]} ${COMP_WORDS[2]}" in',
    ...flags.map(([, pattern, list]) => `      ${pattern}) list='${list}' ;;`), `      *) list='${GLOBAL_FLAGS.join(' ')}' ;;`, '    esac', '  elif (( COMP_CWORD == 1 )); then', `    list='${top}'`, '  elif (( COMP_CWORD == 2 )); then', '    case ${COMP_WORDS[1]} in',
    ...groups.map(([group, list]) => `      ${group}) list='${list}' ;;`), '    esac', '  fi', '  COMPREPLY=()', '  [[ -n $list ]] && COMPREPLY=($(compgen -W "$list" -- "$cur"))', '  return 0', '}', 'complete -o default -F _barkdown barkdown'].join('\n');
  return ['# barkdown completion fish: save it as ~/.config/fish/completions/barkdown.fish.', 'function __barkdown_list', '  set -l w (commandline -opc) \'\' \'\'', '  if string match -q -- \'-*\' (commandline -ct)', '    switch "$w[2] $w[3]"',
    ...flags.map(([, pattern, list]) => `      case ${pattern}\n        printf '%s\\n' ${list}`), `      case '*'\n        printf '%s\\n' ${GLOBAL_FLAGS.join(' ')}`, '    end', '  else if test (count (commandline -opc)) -eq 1', `    printf '%s\\n' ${top}`, '  else if test (count (commandline -opc)) -eq 2', '    switch $w[2]',
    ...groups.map(([group, list]) => `      case ${group}\n        printf '%s\\n' ${list}`), '    end', '  end', 'end', "complete -c barkdown -f -n 'count (__barkdown_list) >/dev/null' -a '(__barkdown_list)'"].join('\n');
}

// What may run now, as the running app says; with no app (or no answer) the bare catalogue stands.
async function available(globals) { try { return await call(findInstance({ instance: globals.instance, userData: globals.userData }), 'commands', {}, { timeoutMs: 5000 }); } catch { return undefined; } }

// Plain text for people; --json for programs. A table shows the fields that hold a plain value in some row.
const columnsOf = rows => [...new Set(rows.flatMap(v => Object.keys(v)))].filter(k => rows.some(v => v[k] != null && typeof v[k] !== 'object'));
const isTable = value => Array.isArray(value) && value.every(v => v && typeof v === 'object' && !Array.isArray(v));
// --csv: a list answer for a spreadsheet, quoted per RFC 4180 (CRLF rows; commas, quotes and line breaks kept whole).
// Titles come from imports, web pages and replies, so a text cell starting with = + - @ tab or CR gets a leading
// single quote and a spreadsheet shows it instead of running it as a formula; numbers stay numbers.
function csv(value) {
  if (!isTable(value)) throw Object.assign(new Error('only a list answer prints as CSV'), { code: 'usage' });
  const keys = columnsOf(value);
  if (!keys.length) return '';
  const cell = v => { let text = v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v); if (typeof v === 'string' && /^[=+\-@\t\r]/.test(text)) text = `'${text}`; return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text; };
  return [keys, ...value.map(v => keys.map(k => v[k]))].map(row => row.map(cell).join(',') + '\r\n').join('');
}
function print(value, indent = '') {
  if (value == null) return '';
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    if (!value.length) return indent + '(none)';
    if (isTable(value)) { const keys = columnsOf(value); const cell = v => v == null ? '' : String(v).replace(/\s+/g, ' ').slice(0, 60); const widths = keys.map(k => Math.max(k.length, ...value.map(v => cell(v[k]).length))); return [keys.map((k, i) => k.toUpperCase().padEnd(widths[i])).join('  '), ...value.map(v => keys.map((k, i) => cell(v[k]).padEnd(widths[i])).join('  ').trimEnd())].map(l => indent + l).join('\n'); }
    return value.map(v => indent + (typeof v === 'object' ? JSON.stringify(v) : String(v))).join('\n');
  }
  if (typeof value === 'object') { if (typeof value.text === 'string' && Object.keys(value).length <= 6 && value.printText !== false) { const meta = Object.entries(value).filter(([k, v]) => k !== 'text' && v != null && typeof v !== 'object').map(([k, v]) => `${k}: ${v}`).join(' · '); return (meta ? indent + meta + '\n\n' : '') + value.text; } return Object.entries(value).map(([k, v]) => v && typeof v === 'object' ? `${indent}${k}:\n${print(v, indent + '  ')}` : `${indent}${k}: ${v}`).join('\n'); }
  return indent + String(value);
}

// --json, --csv, --help and --version are yes/no switches: "--json=no" turns JSON off, and a word that is neither is refused.
function switchOf(value, key) {
  if (value === undefined || typeof value === 'boolean') return Boolean(value);
  if (/^(1|true|yes|on)$/i.test(value)) return true;
  if (/^(0|false|no|off)$/i.test(value)) return false;
  throw Object.assign(new Error(`--${key} must be yes or no (1/true/yes/on or 0/false/no/off), not "${value}".`), { code: 'usage' });
}

async function main(argv) {
  const { words, flags, globals } = parse(argv);
  let json = false, asCsv = false, refused = null;
  try { json = switchOf(globals.json, 'json'); asCsv = switchOf(globals.csv, 'csv'); if (json && asCsv) { json = false; throw Object.assign(new Error('--csv and --json cannot be used together.'), { code: 'usage' }); } for (const key of ['help', 'version']) globals[key] = switchOf(globals[key], key); } catch (error) { refused = error; }
  const done = (value, code = 0) => { if (asCsv) { process.stdout.write(csv(value)); return code; } const text = json ? JSON.stringify(value, null, 2) : print(value); if (text) process.stdout.write(text + '\n'); return code; };
  const failed = error => { const code = EXIT[error.code] ?? 1; if (json) process.stdout.write(JSON.stringify({ ok: false, error: { code: error.code || 'failed', message: error.message } }, null, 2) + '\n'); else process.stderr.write(`barkdown: ${error.message}\n`); return code; };
  try {
    if (refused) throw refused;
    // A bare --instance or --user-data parses as true, and "--instance=" as "": either would pick the wrong app.
    for (const [key, flag] of [['instance', '--instance'], ['userData', '--user-data']]) if (globals[key] !== undefined && (typeof globals[key] !== 'string' || !globals[key].trim())) throw Object.assign(new Error(`${flag} needs a value: ${flag === '--instance' ? 'the process id of a running app' : 'the folder of a running app'}.`), { code: 'usage' });
    // `barkdown wait [seconds]`: a script starts the app, then waits here until it answers status (every 250 ms).
    // Not finding it yet is the normal case and is retried; naming no single app (ambiguous) is not.
    if (words[0] === 'wait') {
      const usage = 'Usage: barkdown wait [seconds] (default 30).';
      if (words.length > 2) throw Object.assign(new Error(`wait takes at most one number of seconds. ${usage}`), { code: 'usage' });
      const seconds = words.length > 1 ? Number(words[1]) : 30;
      if (!Number.isFinite(seconds) || seconds <= 0 || seconds > 2147483) throw Object.assign(new Error(`wait needs a positive number of seconds, not "${words[1]}". ${usage}`), { code: 'usage' });
      const deadline = Date.now() + seconds * 1000;
      for (;;) {
        try {
          const pointer = findInstance({ instance: globals.instance, userData: globals.userData });
          await call(pointer, 'status', {}, { timeoutMs: Math.max(250, Math.min(2000, deadline - Date.now())) });
          return json ? done({ ok: true, pid: pointer.pid }) : 0;
        } catch (error) { if (!['not_running', 'timeout'].includes(error.code)) throw error; }
        if (Date.now() >= deadline) throw Object.assign(new Error(`Barkdown did not start within ${seconds} s.`), { code: 'not_running' });
        await new Promise(resolve => setTimeout(resolve, Math.min(250, Math.max(0, deadline - Date.now()))));
      }
    }
    // Completion is the catalogue's, so it needs no app.
    if (words[0] === 'completion') { if (!SHELLS.includes(words[1])) throw Object.assign(new Error(`completion needs a shell: zsh, bash or fish${words[1] ? `, not "${words[1]}"` : ''}.`), { code: 'usage' }); process.stdout.write(completionScript(words[1]) + '\n'); return 0; }
    // Every running app, from the pointer folder, so it needs no app to answer; none running is an answer too.
    if (words[0] === 'instances') {
      if (words.length > 1) throw Object.assign(new Error('instances takes no arguments. Usage: barkdown instances [--json].'), { code: 'usage' });
      const list = listInstances();
      if (!list.length && !json && !asCsv) { process.stdout.write('No Barkdown is running.\n'); return 0; }
      return done(list);
    }
    // The version is the running app's, as its pointer records it; with no app there is nothing to name.
    if (globals.version) { const pointer = findInstance({ instance: globals.instance, userData: globals.userData }); return done(json ? { version: pointer.appVersion ?? null, pid: pointer.pid } : String(pointer.appVersion ?? 'unknown')); }
    if (!words.length || (words[0] === 'help' && words.length === 1)) {
      // The overview shows what may run now when an app is there, and the bare catalogue when none is.
      process.stdout.write(overview(await available(globals)) + '\n'); return 0;
    }
    if (words[0] === 'help' && words.length === 2 && words[1].toLowerCase() === 'all') { process.stdout.write(reference() + '\n'); return 0; }
    const asked = words[0] === 'help' ? words.slice(1) : words;
    const group = asked.length === 1 ? groupNamed(asked[0].toLowerCase()) : null;
    if (group) { const help = words[0] === 'help' || globals.help; (help ? process.stdout : process.stderr).write(overview(await available(globals), group) + '\n'); return help ? 0 : EXIT.usage; }
    if (words[0] === 'help' || globals.help) { const { name } = resolve(asked); if (FORBIDDEN[name]) return failed(Object.assign(new Error(FORBIDDEN[name]), { code: 'forbidden' })); const command = find(name); if (!command) return failed(unknownIn(name, asked)); process.stdout.write(helpFor(command) + '\n'); return 0; }
    const { name, rest } = resolve(words);
    const command = find(name);
    if (!command && !FORBIDDEN[name] && name === words[0].toLowerCase() && groupNamed(name)) throw unknownIn(name, words);
    const args = { ...flags };
    // A path keeps its backslashes: "C:\new\notes" is a Windows folder, not a line break.
    for (const key of Object.keys(args)) args[key] = Array.isArray(args[key]) ? args[key] : expand(args[key], command?.args[key]?.type === 'path');
    // A word fills the next positional not already given as a flag, as the app does (main/control.js), so a
    // word landing on a folder keeps its backslashes and is resolved here rather than in the app's folder.
    const open = Object.entries(command?.args || {}).filter(([key, spec]) => spec.positional && args[key] === undefined).map(([, spec]) => spec);
    if (rest.length) args._ = rest.map((word, index) => open[index]?.type === 'path' ? resolvePath(expand(word, true)) : expand(word));
    // A folder is named the way a shell names it: relative to here, or from the home folder.
    for (const [key, spec] of Object.entries(command?.args || {})) if (spec.type === 'path' && typeof args[key] === 'string') args[key] = resolvePath(args[key]);
      else if (spec.type === 'paths' && Array.isArray(args[key])) args[key] = args[key].map(file => resolvePath(String(file), null));
    // A timeout that is not a positive number of seconds would expire at once ("within NaN s").
    const seconds = globals.timeout === undefined ? null : Number(globals.timeout);
    if (seconds !== null && (typeof globals.timeout !== 'string' || !Number.isFinite(seconds) || seconds <= 0)) throw Object.assign(new Error(`--timeout needs a positive number of seconds, not "${globals.timeout}".`), { code: 'usage' });
    // A timer cannot wait past 2147483647 ms; a longer one fires at once and reports a false "did not answer".
    if (seconds !== null && seconds > 2147483) throw Object.assign(new Error(`--timeout needs at most 2147483 seconds (about 24 days), not "${globals.timeout}".`), { code: 'usage' });
    const pointer = findInstance({ instance: globals.instance, userData: globals.userData });
    const timeoutMs = seconds !== null ? seconds * 1000 : (command?.timeoutMs || 30000) + 5000;
    const result = await call(pointer, name, args, { timeoutMs });
    return done(json ? { ok: true, result } : result);
  } catch (error) { return failed(error); }
}

if (require.main === module) main(process.argv.slice(2)).then(code => { process.exitCode = code; });
module.exports = { main, parse, resolve, expand, print, csv, helpFor, reference, overview, completionScript, EXIT };
