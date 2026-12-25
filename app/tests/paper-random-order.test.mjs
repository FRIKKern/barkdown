// Random orders of my words, someone else's, failed reads and saves, answers that are lost, presses, and a close or a quit.
// Nobody's words are replaced without a question, and my words are in the note or the next opening says they are not.
// FROM=1 N=250 node --test tests/paper-random-order.test.mjs for more of them than the suite takes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { disk, lab, open, wait } from './lib/paper-tab.mjs';
const para = (id, value) => ({ id, type: 'paragraph', content: [{ type: 'text', value }] });
const NOTE = () => [{ id: 'h', type: 'heading', level: 1, text: 'Trip' }, para('p1', 'one'), para('p2', 'two'), para('p3', 'three')];
const rng = seed => () => { seed = seed * 1664525 + 1013904223 >>> 0; return seed / 2 ** 32; };
const txt = () => JSON.stringify(lab.library.blocks);
const FROM = Number(process.env.FROM || 1), N = Number(process.env.N || 20);
const stat = { overwritten: 0, asked: 0, silent: [], unsure: [], quiet: 0, posts: 0, landed: 0 };
for (let seed = FROM; seed < FROM + N; seed++) test('order ' + seed, async t => {
  const r = rng(seed * 7919), older = r() < .5, log = [older ? 'older' : 'checks'], others = []; lab.older = older;
  // The three of lib/paper-tab.mjs, and an older one that is updated on the way. Drawn apart, so that each order is as before.
  const q = rng(seed * 104729), textOnly = q() < .4, updated = older && q() < .5 ? 3 + (q() * 8 | 0) : -1; lab.textOnly = textOnly; if (textOnly) log.push('text only'); const alone = q() < .3; if (alone) log.push('alone');
  const env = await open(t, q() < .3 ? [...NOTE(), { id: 'tl', type: 'task-list', query: { status: 'open' } }] : NOTE());
  const real = globalThis.fetch; let getBad = 0, postBad = 0, k = 0; const agreed = new Set(), bad = [], mineTok = [], overBy = new Set();
  t.after(() => { globalThis.fetch = real; });
  globalThis.fetch = async (u, o) => { const post = o?.method === 'POST';
    if (!post) { if (getBad > 0) { getBad--; return new Response('{}', { status: r() < .5 ? 429 : 503 }); } return real(u, o); }
    stat.posts++; if (postBad > 0) { postBad--; if (r() < .5) return new Response('{}', { status: 503 }); const x = await real(u, o); throw new TypeError('fetch failed'); }
    const before = txt().match(/K\d+k/g) || [], a = await real(u, o); if (a.ok) { stat.landed++; const after = txt(); for (const w of before) if (!after.includes(w)) { stat.overwritten++; if (agreed.has(w)) stat.asked++; else bad.push(w); } } return a; };
  const box = () => env.host.querySelector('#conflict');
  const words = { p1: 'one', p2: 'two', p3: 'three' }, ids = Object.keys(words);
  const mine = () => { const id = ids[r() * 3 | 0], w = `M${++k}m`; const e = env.editor(); let at = null, i = 0; e.state.doc.descendants((n, pos) => { if (n.type.name === 'paragraph') { if (ids[i] === id) at = pos + 1 + n.content.size; i++; } }); if (at === null) return; e.view.dispatch(e.state.tr.insertText(' ' + w, at)); mineTok.push(w); log.push('I ' + id + ' ' + w); };
  const theirs = () => { if (alone) return; const id = ids[r() * 3 | 0], w = `K${++k}k`; lab.library.blocks = lab.library.blocks.map(b => { if (b.id !== id) return b; const keep = b.content.map(x => x.value).join(''); return para(id, keep + ' ' + w); }); if (older ? r() < .4 : q() < .6) lab.library.rev++; log.push('other ' + id + ' ' + w); };
  for (let i = 0; i < 14; i++) { const x = r(); if (i === updated) { lab.older = false; log.push('UPDATED'); } if (q() < .3) lab.tasks++;
    if (x < .34) mine(); else if (x < .55) theirs(); else if (x < .63) { getBad = 1 + (r() * 3 | 0); log.push('reads fail ' + getBad); } else if (x < .7) { postBad = 1; log.push('a save fails'); }
    else { const b = [...env.host.querySelectorAll('#conflict [data-act]')].filter(b => ['mine', 'retry', 'read-again'].includes(b.dataset.act))[0]; if (b) { if (b.dataset.act === 'mine') for (const w of box().textContent.match(/K\d+k/g) || []) agreed.add(w); log.push('press ' + b.dataset.act); b.click(); } }
    if (r() < .7) { env.host.querySelector('bp-paper-canvas')?.flushPendingChanges(); }
    await wait(r() < .3 ? 2 : 40); if (alone && /Someone else/.test(box().textContent) && !log.includes('a save fails')) others.push(i); }
  const how = r() < .5 ? 'quit' : 'close'; log.push(how); await wait(5);
  if (how === 'quit') await env.controller.settle({ timeoutMs: 1500 }); else env.controller.destroy();
  await wait(900);
  globalThis.fetch = real; const lost = mineTok.filter(w => !txt().includes(w)), left = Object.values(disk.file?.notes ?? {}).length;
  const again = await open(t), told = again.told(); if (left && !told) stat.quiet++;
  if (!lost.length && told) { stat.unsure.push(seed); assert.match(told, /changed since/, log.join(' | ')); }
  if (lost.length && !told) stat.silent.push(seed);
  assert.ok(told || !lost.length, `not in the note, and not told: ${lost} | ${log.join(' | ')}`);
  assert.deepEqual(others, [], 'written alone, and told that someone else had: ' + log.join(' | '));
  assert.deepEqual(bad, [], 'replaced without a question: ' + log.join(' | '));
});
process.on('exit', () => console.error('ORDERS ' + JSON.stringify(stat)));
