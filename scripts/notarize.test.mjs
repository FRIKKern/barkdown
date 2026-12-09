// scripts/notarize.mjs against a stand-in xcrun: a failed upload is tried again, a dropped connection while
// polling is not a verdict, Accepted returns the id, and a rejection carries Apple's log. No network, no Apple.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { notarize, staple } from './notarize.mjs';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'barkdown-notarize-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const script = path.join(dir, 'replies.json');
fs.writeFileSync(path.join(dir, 'xcrun'), `#!/usr/bin/env node
const fs = require('fs'); const file = ${JSON.stringify(script)};
const replies = JSON.parse(fs.readFileSync(file, 'utf8')); const verb = process.argv[3];
if (process.argv[2] === 'notarytool' && process.argv[6] !== process.env.APPLE_API_KEY) throw new Error('key path argument changed');
const next = replies[verb].shift(); fs.writeFileSync(file, JSON.stringify(replies));
if (next === 'offline') { process.stderr.write('Error: The Internet connection appears to be offline.'); process.exit(1); }
if (next === 'lost') { process.stdout.write('The staple and validate action failed! Error 68.'); process.exit(68); }
if (next === 'stapled') { process.stdout.write('The staple and validate action worked!'); process.exit(0); }
if (next === 'stalled') { setTimeout(() => process.stdout.write('{"status":"Accepted"}'), 2000); return; }
if (next === 'credentials') { process.stdout.write(JSON.stringify([process.env.APPLE_API_KEY, process.env.APPLE_API_KEY_ID, process.env.APPLE_API_ISSUER])); process.exit(1); }
if (next?.exit) { process.stdout.write(JSON.stringify(next.body)); process.exit(next.exit); }
process.stdout.write(typeof next === 'string' ? next : JSON.stringify(next));
`, { mode: 0o755 });
const quiet = { poll: 1, retry: 1, log: () => {} };
process.env.PATH = dir + path.delimiter + process.env.PATH;
for (const name of ['APPLE_ID', 'APPLE_APP_SPECIFIC_PASSWORD', 'APPLE_TEAM_ID', 'APPLE_KEYCHAIN', 'APPLE_KEYCHAIN_PROFILE']) {
  delete process.env[name];
}
const credentials = { APPLE_API_KEY: path.join(dir, 'Fixture Key.p8'), APPLE_API_KEY_ID: 'FIXTUREKEY', APPLE_API_ISSUER: 'fixture-issuer' };
Object.assign(process.env, credentials);
fs.writeFileSync(script, JSON.stringify({ submit: ['offline', { id: 'sub-1' }], info: ['offline', { status: 'In Progress' }, 'offline', { status: 'Accepted' }] }));
assert.equal(await notarize('/tmp/Barkdown.dmg', quiet), 'sub-1');
fs.writeFileSync(script, JSON.stringify({ submit: [{ id: 'sub-2' }], info: [{ status: 'Invalid' }], log: ['{"issues":[{"message":"The binary is not signed."}]}'] }));
await assert.rejects(notarize('/tmp/Barkdown.dmg', quiet), /did not accept Barkdown\.dmg \(Invalid, sub-2\)[\s\S]*not signed/);
fs.writeFileSync(script, JSON.stringify({ submit: ['offline', 'offline', 'offline'], info: [] }));
await assert.rejects(notarize('/tmp/Barkdown.dmg', quiet), /could not submit Barkdown\.dmg/);
fs.writeFileSync(script, JSON.stringify({ submit: [{ id: 'sub-3' }], info: Array(50).fill({ status: 'In Progress' }) }));
await assert.rejects(notarize('/tmp/Barkdown.dmg', { ...quiet, minutes: 0.0005, poll: 5 }), /had not finished Barkdown\.dmg \(sub-3\)/);
fs.writeFileSync(script, JSON.stringify({ staple: ['lost', 'lost', 'stapled'] }));
await staple('/tmp/Barkdown.app', { wait: 1, log: () => {} });
fs.writeFileSync(script, JSON.stringify({ staple: ['lost', 'lost'] }));
await assert.rejects(staple('/tmp/Barkdown.app', { attempts: 2, wait: 1, log: () => {} }), /could not staple Barkdown\.app after 2 tries: .*Error 68/);
console.log('Notarize: a failed upload retried, a dropped connection outlasted, a rejection with its log, the time limit, and a staple retried after a lost connection passed.');

test('invalid credentials stop before calling xcrun', async () => {
  const pending = JSON.stringify({ submit: [{ id: 'unused' }] });
  fs.writeFileSync(script, pending);
  for (const [name, value] of Object.entries(credentials)) {
    for (const bad of [undefined, '', ' \t ']) {
      if (bad === undefined) delete process.env[name];
      else process.env[name] = bad;
      await assert.rejects(notarize('/tmp/Barkdown.dmg', quiet), new RegExp(`missing or blank ${name}`));
    }
    process.env[name] = value;
  }
  process.env.APPLE_ID = 'fixture@example.invalid';
  try {
    await assert.rejects(notarize('/tmp/Barkdown.dmg', quiet), /conflict with APPLE_ID/);
  } finally {
    delete process.env.APPLE_ID;
  }
  assert.equal(fs.readFileSync(script, 'utf8'), pending);
});

test('an ID or acceptance from a failed command never counts', async () => {
  const failedSubmit = { exit: 1, body: { id: 'unconfirmed' } };
  const failedInfo = { exit: 1, body: { status: 'Accepted' } };
  fs.writeFileSync(script, JSON.stringify({ submit: [failedSubmit, null, { id: 'confirmed' }], info: [failedInfo, { status: 'Accepted', id: 'confirmed' }] }));
  assert.equal(await notarize('/tmp/Barkdown.dmg', quiet), 'confirmed');
  assert.deepEqual(JSON.parse(fs.readFileSync(script, 'utf8')), { submit: [], info: [] });
});

test('a verdict for another submission and unbounded retry options are refused', async () => {
  fs.writeFileSync(script, JSON.stringify({ submit: [{ id: 'sub-4' }], info: [{ status: 'Accepted', id: 'different' }] }));
  await assert.rejects(notarize('/tmp/Barkdown.dmg', quiet), /different submission id/);
  await assert.rejects(notarize('/tmp/Barkdown.dmg', { ...quiet, minutes: Infinity }), /invalid polling or retry limits/);
  await assert.rejects(notarize('/tmp/Barkdown.dmg', { ...quiet, poll: 2 ** 31 }), /invalid polling or retry limits/);
  await assert.rejects(staple('/tmp/Barkdown.app', { attempts: 0 }), /invalid retry limits/);
});

test('a stalled info call cannot accept a submission past the polling deadline', async () => {
  fs.writeFileSync(script, JSON.stringify({ submit: [{ id: 'stalled' }], info: ['stalled'] }));
  await assert.rejects(notarize('/tmp/Barkdown.dmg', { ...quiet, minutes: 0.005 }), /had not finished Barkdown\.dmg \(stalled\)/);
});

test('failed commands and the Apple rejection log redact exact credential values', async () => {
  const key = path.join(dir, 'Fixture "Key".p8');
  process.env.APPLE_API_KEY = key;
  const logs = [];
  try {
    fs.writeFileSync(script, JSON.stringify({ submit: ['credentials', { id: 'sub-6' }], info: [{ status: 'Invalid' }], log: ['credentials'] }));
    await assert.rejects(notarize('/tmp/Barkdown.dmg', { ...quiet, log: message => logs.push(message) }), error => {
      assert.match(error.message, /\["<redacted>","<redacted>","<redacted>"\]/);
      return true;
    });
    assert.match(logs[0], /\["<redacted>","<redacted>","<redacted>"\]/);
  } finally { process.env.APPLE_API_KEY = credentials.APPLE_API_KEY; }
});

test('rejection diagnostics hide account names in paths', async () => {
  const fixturePath = '/Users/Fíxture. Person-Test/artifact.zip';
  fs.writeFileSync(script, JSON.stringify({
    submit: [{ id: 'sub-5' }], info: [{ status: 'Invalid' }], log: [{ path: fixturePath }],
  }));
  await assert.rejects(notarize('/tmp/Barkdown.dmg', quiet), error => {
    assert.ok(!error.message.includes(fixturePath));
    assert.match(error.message, /\/Users\/<user>\/artifact\.zip/);
    return true;
  });
});
