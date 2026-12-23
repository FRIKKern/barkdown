// The way back to the profiles from before an update (scripts/profiles-way-back.sh), on libraries made by the real
// registry and writer admission, which know a library by the folder it was made in.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { fixtureFolder } from './lib/fixture-folder.mjs';
const require = createRequire(import.meta.url);
const { createStore } = require('../main/store'), { createProfileRegistry } = require('../main/profile-registry'), { controller, writerForStore } = require('../main/writer-admission'), { createUpdateCopy } = require('../main/update-copy');
const script = fileURLToPath(new URL('../../scripts/profiles-way-back.sh', import.meta.url)), mac = { skip: process.platform !== 'darwin' };
function library(t) {
  const data = fixtureFolder('bd-way-back-'), registry = createProfileRegistry(path.join(data, 'profile-data')); t.after(() => fs.rmSync(data, { recursive: true, force: true }));
  // Made and changed within one second: putting back a folder's time must not move the day it was made.
  const add = async (name, note) => { const p = registry.createProfile({ name }), dir = registry.storeFor(p.id).storeDir; writerForStore(createStore(dir, { create: false })).run('test:first', () => fs.writeFileSync(path.join(dir, 'note'), note)); return { id: p.id, dir }; };
  const opens = p => { controller(createStore(p.dir, { create: false })).prepareStartup(() => {}); return fs.readFileSync(path.join(p.dir, 'note'), 'utf8'); };
  const run = (...args) => { const r = spawnSync('/bin/bash', [script, ...args], { encoding: 'utf8' }); return { code: r.status, said: r.stdout + r.stderr, aside: /checked: (.*)/.exec(r.stdout)?.[1] }; };
  return { data, registry, add, opens, run, copy: createUpdateCopy({ userData: () => data, profiles: () => registry.root }) };
}
test('back and undo: every profile opens, also one made after the update', mac, async t => {
  const f = library(t), one = await f.add('Personal', 'before'), marker = await f.copy.take({ from: '1', to: '2' });
  fs.writeFileSync(path.join(one.dir, 'note'), 'after!'); fs.writeFileSync(path.join(one.dir, 'new'), 'x'); const two = await f.add('Made later', 'later'); f.registry.selectProfile(two.id);
  const back = f.run('back', f.data, marker.folder); assert.equal(back.code, 0, back.said); assert.equal(f.opens(one), 'before'); assert.ok(!fs.existsSync(path.join(one.dir, 'new')));
  assert.deepEqual(f.registry.load().profiles.map(p => p.id), [one.id], 'the older version sees its own profiles'); assert.equal(f.registry.load().selectedProfileId, one.id);
  const undo = f.run('undo', f.data, back.aside); assert.equal(undo.code, 0, undo.said); assert.equal(f.registry.load().selectedProfileId, two.id); assert.equal(f.opens(two), 'later'); assert.equal(f.opens(one), 'after!');
});
test('only a profile made later is let through; anything else that differs is a refusal', mac, async t => {
  const f = library(t), one = await f.add('Personal', 'before'), marker = await f.copy.take({ from: '1', to: '2' });
  fs.writeFileSync(path.join(one.dir, 'note'), 'after!'); fs.chmodSync(path.join(marker.folder, 'profiles', one.id, 'note'), 0); // the copy cannot be read whole
  const back = f.run('back', f.data, marker.folder); assert.equal(back.code, 1); assert.match(back.said, /The profiles are as they were/); assert.equal(f.opens(one), 'after!');
});
test('undo costs nothing either: what was written after back is kept, also when undo is given the wrong folder', mac, async t => {
  const f = library(t), one = await f.add('Personal', 'before'), marker = await f.copy.take({ from: '1', to: '2' }); fs.writeFileSync(path.join(one.dir, 'note'), 'after!');
  const holds = words => fs.readdirSync(f.data).filter(name => name.startsWith('profile-data')).some(name => { try { return fs.readFileSync(path.join(f.data, name, 'profiles', one.id, 'extra'), 'utf8') === words; } catch { return false; } });
  const back = f.run('back', f.data, marker.folder); fs.writeFileSync(path.join(one.dir, 'extra'), 'written in the older version'); const made = await f.add('Made in the older version', 'older');
  const undo = f.run('undo', f.data, back.aside); assert.equal(undo.code, 0, undo.said); assert.equal(f.opens(one), 'after!'); assert.ok(!fs.existsSync(path.join(one.dir, 'extra'))); assert.ok(holds('written in the older version')); assert.equal(f.opens(made), 'older');
  await new Promise(r => setTimeout(r, 1100)); fs.writeFileSync(path.join(one.dir, 'extra'), 'only here'); const wrong = f.run('undo', f.data, marker.folder); assert.equal(wrong.code, 0, wrong.said); assert.ok(holds('only here'));
  await new Promise(r => setTimeout(r, 1100)); assert.equal(f.run('undo', f.data, wrong.aside).code, 0); assert.equal(fs.readFileSync(path.join(one.dir, 'extra'), 'utf8'), 'only here'); assert.equal(f.opens(one), 'after!');
});
test('Barkdown opened while everything is copied aside: nothing is put in its place', mac, async t => {
  const f = library(t), one = await f.add('Personal', 'before'), marker = await f.copy.take({ from: '1', to: '2' }); fs.writeFileSync(path.join(one.dir, 'note'), 'after!');
  // A stand-in for pgrep: closed at the start, open from the second question on.
  const bin = path.join(f.data, 'bin'), asked = path.join(f.data, 'asked'); fs.mkdirSync(bin); fs.writeFileSync(path.join(bin, 'pgrep'), `#!/bin/sh\n[ -e "${asked}" ] && exit 0\ntouch "${asked}"; exit 1\n`, { mode: 0o755 });
  const copy = path.join(f.data, 'way-back.sh'); fs.writeFileSync(copy, fs.readFileSync(script, 'utf8').replace('export PATH=', `export PATH="${bin}":`));
  const r = spawnSync('/bin/bash', [copy, 'back', f.data, marker.folder], { encoding: 'utf8' }); assert.equal(r.status, 1, r.stdout); assert.match(r.stderr, /Barkdown is open/); assert.equal(f.opens(one), 'after!');
});
