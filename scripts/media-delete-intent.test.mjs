import assert from 'node:assert/strict';
import test from 'node:test';
import { validateMediaDeleteIntent, prepareMediaDeleteIntentSql, parsePreparedMediaDeleteIntent,
  mediaDeleteIntentMigrationSql } from './media-delete-intent.mjs';

const input = { version: 1, operationId: '00000000-0000-4000-8000-000000000001',
  mediaId: '00000000-0000-4000-8000-000000000002', expectedKey: '2026/10/original.png',
  root: { path: "C:\\Owned Chø 日本語's data\\media", device: '12', inode: '34' },
  file: { bytes: 1004, sha256: 'a'.repeat(64), device: '12', inode: '56', links: 1,
    observedAt: '2026-10-11T00:00:00.000Z' } };
const copy = () => structuredClone(input);
assert.deepEqual(validateMediaDeleteIntent(copy()), input);
for (const mutate of [r=>r.version=2,r=>r.extra=true,r=>r.mediaId='bad',r=>r.operationId=r.operationId.toUpperCase()+'A',
  r=>r.expectedKey='../outside',r=>r.expectedKey='日本語.png',r=>r.expectedKey='COM1.txt',r=>r.root.path='C:\\foo\\..\\bar',
  r=>r.root.path='c:\\media',r=>r.root.path='\\\\server\\media',r=>r.root.path='C:\\media:stream',
  r=>r.root.inode='0',r=>r.root.device='18446744073709551616',r=>r.root.device='4294967296',r=>r.file.device='13',r=>r.file.links=2,
  r=>r.file.bytes=-1,r=>r.file.bytes=67108865,r=>r.file.sha256='A'.repeat(64),r=>r.file.observedAt='yesterday',
  r=>r.file.observedAt='2026-02-31T00:00:00.000Z',r=>r.file.extra=true,r=>r.mediaId=[r.mediaId],r=>r.file.sha256=[r.file.sha256]]) {
  const bad=copy();mutate(bad);assert.throws(()=>prepareMediaDeleteIntentSql(bad));
}
const sql=prepareMediaDeleteIntentSql(input);
assert.match(sql,/^SELECT public\.barkdown_prepare_media_delete_v1\(/);
assert.ok(!sql.includes(input.root.path));
const payload=sql.match(/decode\('([0-9a-f]+)'/)[1];
assert.deepEqual(JSON.parse(Buffer.from(payload,'hex').toString('utf8')),input);
assert.doesNotMatch(sql,/BEGIN|COMMIT|DELETE|DROP|UPDATE/);
assert.doesNotMatch(mediaDeleteIntentMigrationSql,/DELETE FROM|DROP TABLE|UPDATE public\.media_files/i);
const rawRow={id:input.mediaId,filename:'original.png',original_name:'Chø日本語.png',path:input.expectedKey,
  mime_type:'image/png',size:1004,dataset:'production',inserted_at:'2026-10-11T00:00:00',updated_at:'2026-10-11T00:00:00',
  workspace_id:null,project_id:null,dataset_id:null,object_key:null};
const receipt={version:1,state:'prepared',operationId:input.operationId,mediaId:input.mediaId,request:copy(),rawRow,
  preparedAt:'2026-10-11T01:00:00.000Z',rowStillPresent:true};
const parsed=parsePreparedMediaDeleteIntent(receipt,input);
for(const key of ['logicalDeletionCommitted','physicalDeletionSettled','deletionAllowed','recoveryAllowed','reservationComplete'])assert.equal(parsed[key],false);
assert.equal(parsePreparedMediaDeleteIntent({...receipt,rowStillPresent:false},input).logicalDeletionCommitted,false);
for(const mutate of [r=>r.state='settled',r=>r.operationId=input.mediaId,r=>r.request.file.sha256='b'.repeat(64),
  r=>r.rawRow.object_key='2026/10/replacement.png',r=>r.rawRow.size=1,r=>r.rawRow.workspace_id='bad',
  r=>r.rawRow.hidden=true,r=>r.rowStillPresent='true',r=>r.preparedAt='bad',r=>r.deletionAllowed=true]) {
  const bad=structuredClone(receipt);mutate(bad);assert.throws(()=>parsePreparedMediaDeleteIntent(bad,input));
}
console.log('Prepared intent: strict request/receipt binding, encoded SQL data and no deletion/settlement/reservation authority passed.');

test('intent timestamps are exact ISO text and invalid dates stay validation errors', () => {
  for (const preparedAt of [['2026-10-11T01:00:00.000Z'], '2026-99-11T00:00:00.000Z', '2026-02-30T00:00:00.000Z']) {
    assert.throws(() => parsePreparedMediaDeleteIntent({ ...receipt, preparedAt }, input), /Intent receipt binding differs/);
  }
  for (const observedAt of ['2026-99-11T00:00:00.000Z', '2026-02-30T00:00:00.000Z']) {
    assert.throws(() => validateMediaDeleteIntent({ ...input, file: { ...input.file, observedAt } }), /Unsupported file observation/);
  }
});

test('a device name with spaces before its extension is refused in the key and the root', () => {
  for (const expectedKey of ['2026/10/NUL .png', 'con  .txt', '2026/Lpt1 .tar.gz']) {
    assert.throws(() => validateMediaDeleteIntent({ ...input, expectedKey }), /Unsafe physical key/, expectedKey);
  }
  for (const path of ['C:\\media\\aux .d', 'C:\\COM¹ .x\\media']) {
    assert.throws(() => validateMediaDeleteIntent({ ...input, root: { ...input.root, path } }), /Unsupported root path/, path);
  }
  for (const expectedKey of ['2026/10/nullable .png', '2026/com10 .png']) assert.equal(validateMediaDeleteIntent({ ...input, expectedKey }).expectedKey, expectedKey);
  // The server-side checks refuse the same names.
  assert.match(mediaDeleteIntentMigrationSql, /lpt\[1-9¹²³\]\) \*\(\[\.\]\|\$\)'\) OR/);
  assert.match(mediaDeleteIntentMigrationSql, /lpt\[1-9¹²³\]\) \*\(\[\.\]\|\$\)'\)\n/);
});

test('every SQL device-name check refuses the same names as the JS check, superscript digits included', () => {
  const patterns = [...mediaDeleteIntentMigrationSql.matchAll(/s ~\* '([^']+)'/g)].map(m => m[1]);
  assert.equal(patterns.length, 2, 'one check for root path segments, one for key segments');
  const names = ['COM¹', 'COM²', 'COM³', 'LPT¹', 'LPT²', 'LPT³', 'com¹ .png', 'lpt³.txt', 'COM² .tar.gz',
    'NUL', 'com1', 'LPT9 .x', 'com10', 'nullable', 'com⁴', 'lpt0'];
  const js = name => validateMediaDeleteIntent({ ...input, root: { ...input.root, path: `C:\\${name}\\media` } }) && false;
  for (const pattern of patterns) {
    const sqlCheck = new RegExp(pattern, 'i');
    for (const name of names) {
      let jsRefuses = false;
      try { js(name); } catch { jsRefuses = true; }
      assert.equal(sqlCheck.test(name), jsRefuses, `${pattern} vs JS on ${name}`);
    }
  }
});

test('year 0000 is refused, since PostgreSQL has no year 0 and the server check would fail', () => {
  for (const observedAt of ['0000-01-01T00:00:00.000Z', '0000-12-31T23:59:59.999Z']) {
    assert.throws(() => validateMediaDeleteIntent({ ...input, file: { ...input.file, observedAt } }), /Unsupported file observation/, observedAt);
    assert.throws(() => prepareMediaDeleteIntentSql({ ...input, file: { ...input.file, observedAt } }), /Unsupported file observation/, observedAt);
  }
  assert.throws(() => parsePreparedMediaDeleteIntent({ ...receipt, preparedAt: '0000-06-01T00:00:00.000Z' }, input), /Intent receipt binding differs/);
  const first = '0001-01-01T00:00:00.000Z';
  assert.equal(validateMediaDeleteIntent({ ...input, file: { ...input.file, observedAt: first } }).file.observedAt, first);
});
