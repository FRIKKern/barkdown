// .github/workflows/status-shots.yml: hand-started only, GitHub's own Mac, no secrets, no push, and a ref that is
// read from the environment and must be on a branch of this repository. The ref step is run here against a small
// local repository; the capture itself runs only on GitHub.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const text = fs.readFileSync(new URL('../.github/workflows/status-shots.yml', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const code = text.split('\n').filter(line => !/^\s*#/.test(line)).join('\n');

// The shell text of the named step.
function script(name) {
  const lines = text.split('\n');
  const from = lines.indexOf(`      - name: ${name}`), run = lines.indexOf('        run: |', from);
  assert.ok(from > 0 && run > from, name);
  const body = [];
  for (const line of lines.slice(run + 1)) { if (line && !line.startsWith('          ')) break; body.push(line.slice(10)); }
  return body.join('\n');
}

test('only a person starts it, one at a time, on macos-15, with a short limit', () => {
  assert.match(code, /^on:\n  workflow_dispatch:\n    inputs:\n      ref:\n/m);
  assert.doesNotMatch(code, /^  (?:pull_request|pull_request_target|push|schedule|workflow_run|workflow_call|issue_comment|repository_dispatch):/m);
  assert.deepEqual(code.match(/runs-on: .*/g), ['runs-on: macos-15']);
  assert.ok(Number(/timeout-minutes: (\d+)/.exec(code)[1]) <= 30);
  assert.match(code, /^concurrency:\n  group: status-shots\n  cancel-in-progress: false$/m);
});

test('it reads the repository and nothing more: no secret, no token, no push', () => {
  assert.match(code, /^permissions:\n  contents: read\nconcurrency:$/m);
  assert.equal(code.match(/permissions:/g).length, 1);
  assert.doesNotMatch(code, /secrets\.|github\.token|GITHUB_TOKEN|GH_TOKEN|secrets: inherit/);
  assert.doesNotMatch(code, /git (?:push|commit)|\bgh (?:api|pr|release)\b|actions\/cache/);
  assert.match(code, /persist-credentials: false/);
});

test('no expression reaches a shell: values come through env', () => {
  const allowed = [/^ {10}(?:REF|SHA): \$\{\{ (?:inputs\.ref|steps\.commit\.outputs\.sha) \}\}$/, /^ {10}(?:ref|name|path|go-version-file): .*\$\{\{ (?:steps\.commit\.outputs\.sha|runner\.temp) \}\}/];
  for (const line of code.split('\n').filter(line => line.includes('${{'))) assert.ok(allowed.some(rule => rule.test(line)), line);
  assert.equal(code.match(/inputs\.ref/g).length, 1);
});

test('the first step stops every runner that is not a Mac GitHub owns', { skip: process.platform === 'win32' }, () => {
  assert.equal(code.indexOf('- name: '), code.indexOf("- name: Only on GitHub's own Mac"));
  const run = env => spawnSync('bash', ['-eo', 'pipefail', '-c', script("Only on GitHub's own Mac")], { env: { PATH: process.env.PATH, ...env }, encoding: 'utf8' }).status;
  assert.equal(run({ RUNNER_ENVIRONMENT: 'github-hosted', RUNNER_OS: 'macOS' }), 0);
  for (const env of [{}, { RUNNER_ENVIRONMENT: 'self-hosted', RUNNER_OS: 'macOS', GITHUB_ACTIONS: 'true' }, { RUNNER_OS: 'macOS' }, { RUNNER_ENVIRONMENT: 'github-hosted', RUNNER_OS: 'Linux' }]) assert.equal(run(env), 1, JSON.stringify(env));
});

test('a branch or a commit on a branch is taken; everything else is refused', { skip: process.platform === 'win32' }, t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'status-shots-ref-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const base = { PATH: process.env.PATH, HOME: dir, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
  const repo = path.join(dir, 'owner', 'repo.git');
  const git = (...args) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { env: base, encoding: 'utf8' }).trim();
  fs.mkdirSync(repo, { recursive: true });
  git('init', '-q', '-b', 'main');
  git('commit', '-q', '--allow-empty', '-m', 'one'); const first = git('rev-parse', 'HEAD');
  git('commit', '-q', '--allow-empty', '-m', 'two'); const second = git('rev-parse', 'HEAD');
  git('branch', 'o3/topic', first);
  // What GitHub keeps for a pull request from outside: a commit no branch holds.
  const outside = git('commit-tree', '-p', second, '-m', 'outside', second + '^{tree}');
  git('update-ref', 'refs/pull/1/head', outside);
  let n = 0;
  const run = ref => {
    const temp = path.join(dir, `run-${n++}`), output = path.join(temp, 'output');
    fs.mkdirSync(temp); fs.writeFileSync(output, '');
    const r = spawnSync('bash', ['-eo', 'pipefail', '-c', script('The commit to picture')], { cwd: temp, encoding: 'utf8',
      env: { ...base, REF: ref, RUNNER_TEMP: temp, GITHUB_OUTPUT: output, GITHUB_SERVER_URL: 'file://' + dir, GITHUB_REPOSITORY: 'owner/repo' } });
    return { status: r.status, out: fs.readFileSync(output, 'utf8'), stdout: r.stdout, files: fs.readdirSync(temp).sort() };
  };
  for (const [ref, sha] of [['main', second], ['o3/topic', first], [first, first], [second, second]]) assert.deepEqual([run(ref).status, run(ref).out], [0, `sha=${sha}\n`], ref);
  for (const ref of ['', 'nope', outside, 'f'.repeat(40), first.slice(0, 12), 'refs/pull/1/head', 'pull/1/head', '--upload-pack=x', 'main..o3/topic', 'main^{commit}', '$(touch owned)', '`touch owned`', 'main; touch owned', 'main\nsha=x', '"; touch owned; "']) {
    const r = run(ref);
    assert.equal(r.status, 1, JSON.stringify(ref));
    assert.equal(r.out, '', JSON.stringify(ref));
    assert.ok(!r.files.includes('owned'), JSON.stringify(ref));
    assert.match(r.stdout, /::error::/, JSON.stringify(ref));
  }
});
