// Measurement only, on its own branch: repeats the row's first typed save (tests/paper-why.mjs), each time in a
// new app window, and reports how often the marker was missing at the first read and what came after.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';

const BUDGET = 20 * 60 * 1000, started = Date.now();
const LOG = 'test-results/parity-why.log';
fs.mkdirSync('test-results', { recursive: true });
fs.writeFileSync(LOG, '');
const results = [];
const note = (name, ok) => results.push({ name, ok });

function once(group, env) {
  const r = spawnSync(process.execPath, ['tests/paper-why.mjs'], { encoding: 'utf8', maxBuffer: 64e6, timeout: 120000, killSignal: 'SIGKILL', env: { ...process.env, ...env } });
  const end = Date.now(), out = (r.stdout || '') + (r.stderr || '');
  fs.appendFileSync(LOG, `=== ${group} ${JSON.stringify(env)} exit ${r.status} end ${end}\n${out}\n`);
  const said = out.split('\n').filter(l => l.startsWith('WHY ')).map(l => JSON.parse(l.slice(4)));
  const find = kind => said.find(s => s.kind === kind), marker = find('marker');
  const landed = said.find(s => s.kind === 'step' && s.name.startsWith('typed text'))?.ok ?? null;
  const looks = said.filter(s => s.kind === 'look');
  return { group, marker: marker?.marker, toEnd: marker ? end - marker.at : null, landed, first: looks[0], last: looks.at(-1), arrived: looks.find(l => l.held)?.second ?? null, window: find('window') };
}
const brief = t => `${t.marker}: first read ${t.landed ? 'has it' : `lacks it ("${(t.first?.server || '').slice(-22)}")`}; ` +
  (t.landed ? '' : t.arrived !== null ? `arrived after ${t.arrived} s; ` : `never in 30 s, server "${(t.last?.server || '').slice(-18)}", window "${(t.last?.window || '').slice(-18)}", pending ${t.last?.pending}; `) +
  `longest key gap ${t.window?.longestKeyGap} ms, batches ${t.window?.batches.length}`;

// 1. The row's exact steps with a marker that holds digit-x-digit: marker to process end, to compare with a failed run.
const plain = ['live-my1n1x5k', 'live-my1n1x0a', 'live-my1n1x99', 'live-my1n1x5k', 'live-my1n1x0a', 'live-my1n1x99'].map(m => once('plain', { WHY_PLAIN: '1', WHY_MARKER: m }));
note(`plain digit-x-digit: ${plain.filter(t => t.landed === false).length}/${plain.length} missing at the first read; marker to process end ms: ${plain.map(t => t.toEnd).join(' ')}`, true);
const control = ['live-my1n1xak', 'live-my1n1qlc', 'live-my1n1y5k'].map(m => once('control', { WHY_PLAIN: '1', WHY_MARKER: m }));
note(`plain without digit-x-digit: ${control.filter(t => t.landed === false).length}/${control.length} missing; marker to process end ms: ${control.map(t => t.toEnd).join(' ')}`, true);
// 2. The same marker, recorded for 30 seconds; and a pause longer than the editor's save delay halfway through one.
for (const t of [once('forced', { WHY_MARKER: 'live-my1n1x5k' }), once('forced', { WHY_MARKER: 'live-my1n1x0a' })]) note('forced ' + brief(t), true);
for (let i = 0; i < 3; i++) note('paused 600 ms ' + brief(once('paused', { WHY_MARKER: `live-my1n1ya${i}`, WHY_PAUSE: '600' })), true);
// 3. The row's own marker, as often as the time allows.
const natural = [];
while (Date.now() - started < BUDGET) natural.push(once('natural', {}));
const done = natural.filter(t => t.landed !== null), missing = done.filter(t => !t.landed);
const gaps = done.map(t => t.window?.longestKeyGap).filter(Number.isFinite).sort((a, b) => a - b);
note(`natural: ${done.length - missing.length} landed, ${missing.length} missing, ${natural.length - done.length} did not get that far`, missing.length === 0);
note(`natural longest key gap ms: median ${gaps[gaps.length >> 1]}, highest ${gaps.slice(-5).join(' ')}; saves sent as more than one batch: ${done.filter(t => t.window?.batches.length > 1).length}`, true);
note(`natural markers with digit-x-digit: ${done.filter(t => /\dx\d/.test(t.marker)).map(t => `${t.marker} ${t.landed ? 'landed' : 'missing'}`).join(', ') || 'none'}`, true);
for (const t of missing.slice(0, 20)) note('natural ' + brief(t), false);
console.log(JSON.stringify({ results, errors: [] }, null, 1));
// Red on purpose, so the job log prints the lines above.
process.exit(1);
