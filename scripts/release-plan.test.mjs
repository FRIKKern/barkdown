import assert from 'node:assert/strict';
import test from 'node:test';
import { planRelease, nextPatch, isNightlyTag, isStableTag, fixedImages, mergeMacFeeds } from './release-plan.mjs';
const tags = ['v0.6.0-nightly.20261001.2', 'v0.6.0-nightly.20261001.1', 'v0.5.0', 'v0.5.0-nightly.20260930.1', 'archive/old'];
// The first nightly of a day is .1; the third of a day that already has two is .3; notes compare to the newest nightly.
assert.deepEqual(planRelease({ channel: 'nightly', tags: [], manifestVersion: '0.6.0', date: '20261001' }), { channel: 'nightly', version: '0.6.0-nightly.20261001.1', tag: 'v0.6.0-nightly.20261001.1', previousTag: null, fromTag: null, prerelease: true });
const third = planRelease({ channel: 'nightly', tags, manifestVersion: '0.6.0', date: '20261001' });
assert.equal(third.tag, 'v0.6.0-nightly.20261001.3'); assert.equal(third.previousTag, 'v0.6.0-nightly.20261001.2');
assert.equal(planRelease({ channel: 'nightly', tags, manifestVersion: '0.6.0', date: '20261002' }).tag, 'v0.6.0-nightly.20261002.1');
assert.throws(() => planRelease({ channel: 'nightly', tags, manifestVersion: '0.6.0-rc', date: '20261002' }), /X\.Y\.Z/);
// A stable promotes the newest nightly by default, takes its version, and compares to the previous stable.
assert.deepEqual(planRelease({ channel: 'stable', tags, manifestVersion: '0.6.0' }), { channel: 'stable', version: '0.6.0', tag: 'v0.6.0', previousTag: 'v0.5.0', fromTag: 'v0.6.0-nightly.20261001.2', prerelease: false });
assert.equal(planRelease({ channel: 'stable', tags, manifestVersion: '0.6.0', from: 'v0.6.0-nightly.20261001.1' }).fromTag, 'v0.6.0-nightly.20261001.1');
assert.equal(planRelease({ channel: 'stable', tags, manifestVersion: '0.6.0', version: '0.7.0' }).tag, 'v0.7.0');
assert.throws(() => planRelease({ channel: 'stable', tags: ['v0.5.0'], manifestVersion: '0.6.0' }), /no nightly/);
assert.throws(() => planRelease({ channel: 'stable', tags, manifestVersion: '0.6.0', from: 'v0.5.0' }), /not a nightly/);
assert.throws(() => planRelease({ channel: 'stable', tags, manifestVersion: '0.6.0', version: '7' }), /X\.Y\.Z/);
assert.throws(() => planRelease({ channel: 'beta', tags, manifestVersion: '0.6.0' }), /nightly or stable/);
assert.equal(nextPatch('0.6.0'), '0.6.1'); assert.ok(isNightlyTag('v1.2.3-nightly.20260101.9')); assert.ok(!isStableTag('v1.2.3-rc.1')); assert.ok(isStableTag('v1.2.3'));
// A stable carries version-free image names for releases/latest/download; a nightly does not.
const staged = [{ arch: 'arm64', image: 'Barkdown-0.6.0-arm64.dmg' }, { arch: 'x64', image: 'Barkdown-0.6.0-x64.dmg' }];
assert.deepEqual(fixedImages('stable', staged).map(f => f.fixed), ['Barkdown-arm64.dmg', 'Barkdown-x64.dmg']);
assert.deepEqual(fixedImages('nightly', staged), []);
console.log('Release plan: nightly numbering per day, stable promotion of a nightly, previous tag per channel and the refusals passed.');

test('patch suggestions preserve every version digit', () => {
  assert.equal(nextPatch('42949672960000000001.2.9007199254740992'), '42949672960000000001.2.9007199254740993');
  assert.throws(() => nextPatch('1.2.3-beta'), /X\.Y\.Z/);
});

test('updater feeds reject missing entries, orphan metadata and duplicate quoted URLs', () => {
  const head = 'version: 1.2.3\r\nfiles:\r\n';
  const feed = head + '  - url: Barkdown-arm64.zip\r\n    sha512: digest\r\n    size: 12\r\n';
  const second = feed.replace('Barkdown-arm64.zip', 'Barkdown-x64.zip').replaceAll('\r\n', '\n');
  assert.match(mergeMacFeeds([feed, second]), /Barkdown-x64\.zip/);
  assert.throws(() => mergeMacFeeds([]), /at least one/);
  assert.throws(() => mergeMacFeeds([head]), /Empty or repeated/);
  assert.throws(() => mergeMacFeeds([head + '    sha512: orphan']), /Malformed updater/);
  assert.throws(() => mergeMacFeeds([feed + 'files:\r\n']), /Empty or repeated/);
  assert.throws(() => mergeMacFeeds([feed, feed.replace('Barkdown-arm64.zip', "'Barkdown-arm64.zip'")]), /same file/);
});

test('numbering advances past the highest existing nightly suffix even with gaps', () => {
  const plan = planRelease({
    channel: 'nightly', manifestVersion: '0.6.0', date: '20261001',
    tags: ['v0.6.0-nightly.20261001.3', 'v0.6.0-nightly.20261001.1', 'v0.7.0-nightly.20261001.20'],
  });
  assert.equal(plan.tag, 'v0.6.0-nightly.20261001.4');
});

test('a nightly refuses a version whose stable already shipped', () => {
  // app/package.json names the next stable: after v0.6.0 ships it moves to 0.6.1, and until then no nightly is cut.
  // A 0.6.0 nightly would sort below the v0.6.0 Macs already run, and promoting it would fail on "v0.6.0 already exists".
  const shipped = ['v0.6.0', 'v0.6.0-nightly.20261001.2', 'v0.5.0'];
  assert.throws(() => planRelease({ channel: 'nightly', tags: shipped, manifestVersion: '0.6.0', date: '20261002' }), /v0\.6\.0 already exists; set app\/package\.json to 0\.6\.1/);
  assert.equal(planRelease({ channel: 'nightly', tags: shipped, manifestVersion: '0.6.1', date: '20261002' }).tag, 'v0.6.1-nightly.20261002.1');
});

test('a release refuses a version below the latest stable, in any tag order', () => {
  // The latest stable is the highest version, not the first tag listed: v0.10.0 is above v0.9.0, and it came first here.
  const shipped = ['v0.9.0', 'v0.10.0', 'v0.10.0-nightly.20261001.1', 'v0.9.1-nightly.20261002.1', 'v0.8.0'];
  // A nightly of 0.9.1 sorts below the v0.10.0 Macs run; app/package.json must name the patch after the latest stable.
  assert.throws(() => planRelease({ channel: 'nightly', tags: shipped, manifestVersion: '0.9.1', date: '20261003' }), /0\.9\.1 is below the latest stable v0\.10\.0; set app\/package\.json to 0\.10\.1/);
  assert.equal(planRelease({ channel: 'nightly', tags: shipped, manifestVersion: '0.10.1', date: '20261003' }).tag, 'v0.10.1-nightly.20261003.1');
  // A stable is marked latest, so promoting the 0.9.1 nightly, or naming 0.9.5, would point releases/latest backwards.
  assert.throws(() => planRelease({ channel: 'stable', tags: shipped, manifestVersion: '0.10.1', from: 'v0.9.1-nightly.20261002.1' }), /v0\.9\.1 is below the latest stable v0\.10\.0/);
  assert.throws(() => planRelease({ channel: 'stable', tags: shipped, manifestVersion: '0.10.1', version: '0.9.5' }), /v0\.9\.5 is below the latest stable v0\.10\.0/);
  assert.equal(planRelease({ channel: 'stable', tags: shipped, manifestVersion: '0.10.1', from: 'v0.9.1-nightly.20261002.1', version: '0.10.1' }).tag, 'v0.10.1');
});

test('blank, missing and conflicting release inputs fail closed', () => {
  const nightly = { channel: 'nightly', tags, manifestVersion: '0.6.0', date: '20261001' };
  const stable = { ...nightly, channel: 'stable' };
  for (const date of [undefined, '', ' ', '2026-10-01', '20260229', '20261301']) {
    assert.throws(() => planRelease({ ...nightly, date }), /valid YYYYMMDD date/);
  }
  assert.equal(planRelease({ ...nightly, date: '20240229' }).tag, 'v0.6.0-nightly.20240229.1');
  for (const from of ['', ' ', 'v9.9.9-nightly.20261001.1']) {
    assert.throws(() => planRelease({ ...stable, from }), /not a nightly tag|does not exist/);
  }
  for (const version of ['', ' ', '00.6.0']) {
    assert.throws(() => planRelease({ ...stable, version }), /X\.Y\.Z/);
  }
  assert.throws(() => planRelease({ ...stable, from: undefined }), /--from needs/);
  assert.throws(() => planRelease({ ...stable, version: undefined }), /--version needs/);
  assert.throws(() => planRelease({ ...nightly, from: tags[0] }), /only for stable/);
  assert.throws(() => planRelease({ ...nightly, version: '0.6.0' }), /only for stable/);
  assert.throws(() => planRelease({ ...stable, version: '0.5.0' }), /v0\.5\.0 already exists/);
});
{
  const { nightlyDue, NIGHTLY_GAP_MS } = await import('./release-plan.mjs');
  const now = Date.parse('2026-10-02T12:00:00Z');
  const last = { tag: 'v0.6.0-nightly.20261002.1', sha: 'a'.repeat(40), at: new Date(now - NIGHTLY_GAP_MS - 1000).toISOString() };
  assert.equal(nightlyDue({ lastNightly: null, headSha: 'b'.repeat(40), isAncestor: () => true, now }).due, true);
  assert.equal(nightlyDue({ lastNightly: last, headSha: 'b'.repeat(40), isAncestor: () => true, now }).due, true);
  assert.match(nightlyDue({ lastNightly: { ...last, at: new Date(now - 60000).toISOString() }, headSha: 'b'.repeat(40), isAncestor: () => true, now }).reason, /six hours/);
  assert.match(nightlyDue({ lastNightly: last, headSha: last.sha, isAncestor: () => true, now }).reason, /already shipped/);
  assert.match(nightlyDue({ lastNightly: last, headSha: 'c'.repeat(40), isAncestor: () => false, now }).reason, /not behind/);
  assert.deepEqual(nightlyDue({ lastNightly: { ...last, at: '' }, headSha: 'b'.repeat(40), isAncestor: () => assert.fail('no ancestry check with an invalid timestamp'), now }), {
    due: false, reason: 'the last nightly has no valid timestamp or the clock is invalid',
  });
  console.log('Nightly due: none yet, gap, same commit, not an ancestor, and new commits passed.');
}
{
  const { mergeMacFeeds } = await import('./release-plan.mjs');
  const feed = (arch, extra = '') => `version: 0.6.0-nightly.20261027.1\nfiles:\n  - url: Barkdown-0.6.0-nightly.20261027.1-${arch}.zip\n    sha512: z${arch}==\n    size: 1\n  - url: Barkdown-0.6.0-nightly.20261027.1-${arch}.dmg\n    sha512: d${arch}==\n    size: 2\npath: Barkdown-0.6.0-nightly.20261027.1-${arch}.zip\nsha512: z${arch}==\nreleaseDate: '2026-10-27T20:00:00.000Z'\n${extra}`;
  const merged = mergeMacFeeds([feed('arm64'), feed('x64')]);
  assert.deepEqual(merged.match(/url: .+/g), ['arm64.zip', 'arm64.dmg', 'x64.zip', 'x64.dmg'].map(e => `url: Barkdown-0.6.0-nightly.20261027.1-${e}`));
  assert.match(merged, /^path: Barkdown-0\.6\.0-nightly\.20261027\.1-arm64\.zip\nsha512: zarm64==\nreleaseDate: '2026-10-27T20:00:00\.000Z'\n$/m);
  assert.match(merged, /x64\.dmg\n    sha512: dx64==\n    size: 2\n/);
  assert.throws(() => mergeMacFeeds([feed('arm64'), feed('arm64')]), /same file/);
  assert.throws(() => mergeMacFeeds([feed('arm64'), feed('x64').replace(/20261027\.1/g, '20261027.2')]), /different versions/);
  console.log('Mac feeds: both architectures in one files list, the first feed\'s path kept, duplicates and mixed versions refused.');
}

test('the scheduled nightly gap counts from when the last nightly was tagged, not from its commit', async () => {
  // A nightly cut an hour ago from a commit made ten hours ago is one hour old: a new commit since must wait.
  const { spawnSync, execFileSync } = await import('node:child_process');
  const fs = await import('node:fs'), os = await import('node:os'), path = await import('node:path');
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'release-due-'));
  try {
    const origin = path.join(scratch, 'origin.git'), work = path.join(scratch, 'work'), now = Date.now();
    const at = hoursAgo => new Date(now - hoursAgo * 3600000).toISOString();
    const env = date => ({ ...process.env, GIT_CONFIG_GLOBAL: path.join(scratch, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 'Release test', GIT_AUTHOR_EMAIL: 'release@example.invalid', GIT_COMMITTER_NAME: 'Release test',
      GIT_COMMITTER_EMAIL: 'release@example.invalid', GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date });
    const git = (date, ...args) => execFileSync('git', args, { cwd: work, env: env(date), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    execFileSync('git', ['init', '--quiet', '--bare', origin], { env: env(at(11)) });
    fs.mkdirSync(path.join(work, 'scripts'), { recursive: true }); fs.mkdirSync(path.join(work, 'app'));
    for (const file of ['release.mjs', 'release-plan.mjs']) fs.copyFileSync(new URL(file, import.meta.url), path.join(work, 'scripts', file));
    fs.writeFileSync(path.join(work, 'app', 'package.json'), '{ "version": "0.6.0" }\n');
    git(at(10), 'init', '--quiet', '--initial-branch=main');
    git(at(10), 'add', '.'); git(at(10), 'commit', '--quiet', '--no-gpg-sign', '-m', 'first');
    git(at(1), 'tag', '--no-sign', '-a', 'v0.6.0-nightly.20261219.1', '-m', 'Barkdown 0.6.0-nightly.20261219.1');
    fs.writeFileSync(path.join(work, 'app', 'package.json'), '{ "version": "0.6.0", "next": true }\n');
    git(at(0.5), 'commit', '--quiet', '--no-gpg-sign', '-am', 'second');
    git(at(0.5), 'remote', 'add', 'origin', origin); git(at(0.5), 'push', '--quiet', '--follow-tags', 'origin', 'main');
    const result = spawnSync(process.execPath, [path.join(work, 'scripts', 'release.mjs'), 'nightly', '--if-due', '--due-only'],
      { cwd: work, env: { ...env(at(0)), GITHUB_OUTPUT: '' }, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^release: nightly not due: the last nightly v0\.6\.0-nightly\.20261219\.1 is (?:59|60|61) minutes old; six hours must pass$/m);
  } finally { fs.rmSync(scratch, { recursive: true, force: true }); }
});
