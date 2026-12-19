// tests/lib/paper-fixture.mjs registers the fixture tags against a Barkpark that asks the publisher to review a
// publish (Barkpark docs/contracts/publish-approval.md). The CLI here is a stub on PATH that answers the tag
// publish as the server would; a loopback listener plays the run's own Barkpark for the review and the confirmed
// publish. Nothing starts a browser or an app. This file never spells the command's name (tests/lib/cli-stub.mjs
// builds it as CLI), so the tree scan in tests/bp-runner.test.mjs holds for it too.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { CLI, ROUTING_ENV, record } from './lib/cli-stub.mjs';
import { tempFolder } from './lib/temp-folder.mjs';

const appDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const fixture = pathToFileURL(path.join(appDir, 'tests/lib/paper-fixture.mjs')).href;
const SKIP = process.platform === 'win32' ? 'the stub CLI here is a POSIX shell script' : false;

// What the server answers a tag publish with no approval, by mode: published at once, the approval wall, or
// another refusal. The stub prints it as the CLI prints an answer and exits as the CLI exits on it.
const ANSWERS = {
  immediate: { status: 0, body: { results: [{ operation: 'publish' }] } },
  approval: { status: 4, body: { error: { code: 'publish_approval_required', message: 'Review the full document and confirm publication.', status: 428 }, ok: false } },
  refused: { status: 1, body: { error: { code: 'forbidden', message: 'not allowed', status: 403 }, ok: false } },
};

function stubCli(mode) {
  const dir = tempFolder('paper-fixture-cli-');
  const hits = path.join(dir, 'hits.jsonl');
  const script = path.join(dir, 'stub.cjs');
  fs.writeFileSync(script, `
    const fs = require('fs'), argv = process.argv.slice(2), answer = ${JSON.stringify(ANSWERS[mode])};
    fs.appendFileSync(${JSON.stringify(hits)}, JSON.stringify(argv) + '\\n');
    if (argv[0] === 'doc' && argv[1] === 'publish') { process.stdout.write(JSON.stringify(answer.body)); process.exit(answer.status); }
    process.stdout.write('{}');
  `);
  fs.writeFileSync(path.join(dir, CLI), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(script)} "$@"\n`, { mode: 0o755 });
  const started = () => fs.existsSync(hits) ? fs.readFileSync(hits, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) : [];
  return { dir, started };
}

// The run's own Barkpark: signs a review per document and records every request it receives.
async function barkpark() {
  const requests = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      const json = body ? JSON.parse(body) : null;
      requests.push({ method: req.method, url: req.url, authorization: req.headers.authorization, body: json });
      res.setHeader('content-type', 'application/json');
      if (req.url === '/v1/data/publish-review/production') return res.end(JSON.stringify({ id: json.id, type: json.type, review: `signed-${json.type}-${json.id}` }));
      if (req.url === '/v1/data/mutate/production') return res.end(JSON.stringify({ transactionId: 'tx', results: [{ id: json.mutations[0].publish.id, operation: 'publish' }] }));
      res.statusCode = 404; res.end('{}');
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${server.address().port}`, requests, close: () => new Promise(resolve => server.close(resolve)) };
}

// ensureTags() in a fresh node process with the stub first on PATH and a runtime record naming `own`.
function ensureTags(mode, own) {
  const cli = stubCli(mode);
  const env = {};
  for (const [key, value] of Object.entries(process.env)) if (!ROUTING_ENV.test(key) && !/^(BARKDOWN_OWNED_RUNTIME$|BARKDOWN_SHOTS_)/.test(key)) env[key] = value;
  const pathKey = Object.keys(env).find(key => key.toLowerCase() === 'path') || 'PATH';
  Object.assign(env, { [pathKey]: cli.dir + path.delimiter + (env[pathKey] || ''), NODE_OPTIONS: '', BARKDOWN_OWNED_RUNTIME: record(cli.dir, { server: own.url, pid: process.pid }) });
  const code = `import { ensureTags } from ${JSON.stringify(fixture)}; ensureTags();`;
  return new Promise(resolve => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', code], { cwd: appDir, env });
    let stderr = '';
    child.stderr.on('data', d => { stderr += d; });
    child.on('close', status => resolve({ status, stderr, started: cli.started() }));
  });
}

const tagPublishes = started => started.filter(argv => argv[0] === 'doc' && argv[1] === 'publish').map(argv => argv.slice(2, 4));

test('a tag publish answered 428 publish_approval_required is reviewed, then confirmed with the signed review', { skip: SKIP, timeout: 60_000 }, async () => {
  const own = await barkpark();
  try {
    const run = await ensureTags('approval', own);
    assert.equal(run.status, 0, run.stderr);
    assert.doesNotMatch(run.stderr, /^tag (barkdown|scratch):/m, 'no tag is left unregistered');
    assert.deepEqual(tagPublishes(run.started), [['tag', 'barkdown'], ['tag', 'scratch']]);
    assert.deepEqual(own.requests.map(({ method, url, authorization }) => [method, url, authorization]), [
      ['POST', '/v1/data/publish-review/production', 'Bearer owned-token'], ['POST', '/v1/data/mutate/production', 'Bearer owned-token'],
      ['POST', '/v1/data/publish-review/production', 'Bearer owned-token'], ['POST', '/v1/data/mutate/production', 'Bearer owned-token'],
    ], 'one review and one confirmed publish per tag, to the recorded server with its token');
    assert.deepEqual(own.requests.map(({ body }) => body), [
      { id: 'barkdown', type: 'tag' },
      { mutations: [{ publish: { id: 'barkdown', type: 'tag', publishApproval: { review: 'signed-tag-barkdown', confirm: true } } }] },
      { id: 'scratch', type: 'tag' },
      { mutations: [{ publish: { id: 'scratch', type: 'tag', publishApproval: { review: 'signed-tag-scratch', confirm: true } } }] },
    ]);
  } finally { await own.close(); }
});

test('a tag publish that succeeds at once sends no review and no second publish', { skip: SKIP, timeout: 60_000 }, async () => {
  const own = await barkpark();
  try {
    const run = await ensureTags('immediate', own);
    assert.equal(run.status, 0, run.stderr);
    assert.doesNotMatch(run.stderr, /^tag (barkdown|scratch):/m);
    assert.deepEqual(tagPublishes(run.started), [['tag', 'barkdown'], ['tag', 'scratch']]);
    assert.deepEqual(own.requests, []);
  } finally { await own.close(); }
});

// Every parity row shares one server and runs in the order tests/parity.mjs lists. A row that registers the tags
// itself with a bare tag publish gets 428 publish_approval_required. Its paper is then refused 422 unknown_tag
// until a later row registers the tags through ensureTags (FRIKKern/barkpark#37203: tables, multiblock and opaque
// went red, images and every row after it went green). So no parity row publishes a tag itself. Each one that
// publishes a paper first registers the tags through the shared helper.
test('every parity row registers its fixture tags through ensureTags, never with a bare tag publish', () => {
  const testsDir = path.join(appDir, 'tests');
  const rows = [...fs.readFileSync(path.join(testsDir, 'parity.mjs'), 'utf8').matchAll(/'([\w-]+\.live\.mjs)'/g)].map(m => m[1]);
  assert.ok(rows.length >= 20, `tests/parity.mjs lists its rows (${rows.length})`);
  const barePublish = /\[\s*['"]doc['"]\s*,\s*['"]publish['"]\s*,\s*['"]tag['"]/;
  const own = [], unregistered = [];
  for (const row of rows) {
    const source = fs.readFileSync(path.join(testsDir, row), 'utf8');
    if (barePublish.test(source)) own.push(row);
    if (/['"]bulldocs['"]\s*,\s*['"]publish['"]/.test(source) && !/\bensureTags\(\)/.test(source)) unregistered.push(row);
  }
  assert.deepEqual(own, [], 'these parity rows publish a tag without the review and confirmation');
  assert.deepEqual(unregistered, [], 'these parity rows publish a paper before registering its tags');
});

test('any other tag publish refusal is reported as before and never approved', { skip: SKIP, timeout: 60_000 }, async () => {
  const own = await barkpark();
  try {
    const run = await ensureTags('refused', own);
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stderr, /^tag barkdown: .*forbidden/m);
    assert.match(run.stderr, /^tag scratch: .*forbidden/m);
    assert.deepEqual(own.requests, []);
  } finally { await own.close(); }
});
