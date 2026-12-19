// One fixture helper for the live suites: the tags the publish wall wants, and a publish that passes
// the wall. The CLI itself is started only by ./bp-runner.mjs, which refuses any server this run did not start.
// A current Barkpark refuses a bare paper on publish:
//   * label_spine — a real description and 1–12 registered tags with distinct strengths;
//   * unknown_tag — every tag must exist as a published `tag` document;
//   * duplicate_of — title + tag-name tokens are scored against every published paper (Jaccard ≥ 0.55
//     with ≥ 3 shared tokens refuses), so each fixture needs at least two title words of its own.
// Republishing the SAME slug replaces the paper and is not a duplicate of itself.
import { execFileSync } from 'node:child_process';
import { runOwned, ownedRuntime, ownedServer } from './bp-runner.mjs';
export { runOwned };
export const text = value => [{ type: 'text', value }];
export const para = value => ({ type: 'paragraph', content: text(value) });

const DEFAULT_TAGS = [['barkdown', 'Barkdown'], ['scratch', 'Scratch']];

// Register (idempotently) the tags a fixture uses. A tag publish Barkpark answers 428 publish_approval_required
// is reviewed and confirmed (approvePublish, below). A refusal is reported, not fatal: the publish below says what is still missing.
export function ensureTags(tags = DEFAULT_TAGS) {
  for (const [id, title] of tags) {
    try { runOwned(['doc', 'create-or-replace', 'tag', '--set', `_id=${id}`, '--set', `title=${title}`]); publishApproved('tag', id); }
    catch (e) { console.error(`tag ${id}: ${(e.stdout || e.message).toString().slice(0, 160)}`); }
  }
}

// publishFixture({ slug, title, description, blocks, tags? }) → the publish result. `title` and
// `description` are required and must be the fixture's own words (the wall's title-token score).
export function publishFixture({ slug, title, description, blocks, tags }) {
  if (!slug || !title || !description) throw new Error('publishFixture needs slug, title and description');
  ensureTags();
  const weighted = tags || [
    { tag: 'barkdown', strength: 90, rationale: 'owned by the Barkdown editor suite' },
    { tag: 'scratch', strength: 40, rationale: 'disposable test fixture, rewritten on every run' },
  ];
  try {
    return runOwned(['bulldocs', 'publish', slug, '--file', '-', '--yes'], { slug, title, description, tags: weighted, blocks });
  } catch (e) {
    const out = (e.stdout || e.message || '').toString();
    let hint = '';
    if (/duplicate_of/.test(out)) hint = ' — the publish wall scored the title + tag names too close to another paper; give this fixture a title of its own words';
    else if (/label_spine|unknown_tag/.test(out)) hint = ' — the publish wall wants a description and registered tags (see tests/lib/paper-fixture.mjs)';
    throw new Error(`publish of ${slug} refused${hint}:\n${out.slice(0, 600)}`);
  }
}

// The paper as the server holds it (raw perspective).
export function getPaper(slug) { const r = runOwned(['doc', 'get', 'paper', slug, '--perspective', 'raw']); return r.document || r; }

// The suite publishes through the runner's pinned CLI, then explicitly binds the desktop to that
// same destination: the server this run started. Blank settings are not a connection.
export function paperFixtureScope() {
  const scope = runOwned(['whoami']), own = ownedRuntime();
  if (typeof scope.server !== 'string' || scope.server.replace(/\/$/, '') !== own.server) throw new Error('Fixture CLI does not report the server this run started');
  return { server: own.server, dataset: own.dataset };
}
export async function connectPaperFixture(page) {
  const scope = paperFixtureScope();
  await page.evaluate(async connection => {
    window.__barkdown.state.settings = await window.barkdown.settings.set({ barkpark: { enabled: true, viaCli: true, writes: true, ...connection } });
    // Surface setup refusals at this boundary, before waiting90s for a row.
    await window.barkdown.barkpark.list();
    await window.__barkdown.refreshLibrary();
  }, scope);
  return scope;
}

// An explicit current-library selection for fresh fixture navigation. This does
// not upgrade saved tabs/favorites/Pages or guess an unknown reference's owner.
export async function openFixturePaper(page, id) {
  await page.evaluate(async id => {
    await window.__barkdown.refreshLibrary();
    const paper = window.__barkdown.state.barkparkDocs.find(p => p.id === id);
    if (!paper?.paperOwner) throw new Error('Fixture Paper is missing from its owned catalog: ' + id);
    window.__barkdown.openTarget({ kind: 'doc', id, source: 'barkpark', title: paper.title, paperOwner: paper.paperOwner });
  }, id);
}

// Barkpark asks the publisher to review a publish (Barkpark docs/contracts/publish-approval.md): a publish with no
// signed approval is answered 428 publish_approval_required and changes nothing. Then, as Barkpark's own contract
// helpers and live check do, the fixture asks POST /v1/data/publish-review/<dataset> for the signed review of the
// stored draft and sends that publish once more on POST /v1/data/mutate/<dataset> with
// publishApproval: { review, confirm: true }. A server that publishes at once is sent neither request, and any
// other refusal is thrown unchanged. One review, one confirmation: a refused confirmation is not retried.
function publishApproved(type, id) {
  try { return runOwned(['doc', 'publish', type, id]); }
  catch (e) {
    if (!/publish_approval_required/.test(`${e.stdout || ''}${e.stderr || ''}${e.message || ''}`)) throw e;
    return approvePublish(type, id);
  }
}

// Synchronous, as runOwned is: the two requests run in a child node process, and only to the server in this run's
// runtime record (ownedServer). The token travels on stdin, never in an argument. A refusal is the child's stdout.
function approvePublish(type, id) {
  const own = ownedServer();
  if (!own) throw new Error(`publish of ${type} ${id} needs approval, but this run recorded no Barkpark of its own`);
  const answer = execFileSync(process.execPath, ['--input-type=module', '-e', `(${approveRequests})()`], {
    input: JSON.stringify({ server: own.server, token: own.token, dataset: own.dataset, type, id }), encoding: 'utf8', timeout: 60_000, maxBuffer: 20e6,
  });
  return JSON.parse(answer);
}

// Runs in the child only (its source is the child's whole script).
async function approveRequests() {
  let raw = '';
  for await (const chunk of process.stdin) raw += chunk;
  const { server, token, dataset, type, id } = JSON.parse(raw);
  const post = async (route, body) => {
    const response = await fetch(`${server}/v1/data/${route}/${encodeURIComponent(dataset)}`, {
      method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(15_000),
    });
    const text = await response.text();
    if (!response.ok) throw new Error(`${route} answered HTTP ${response.status}: ${text}`);
    return JSON.parse(text);
  };
  try {
    const { review } = await post('publish-review', { id, type });
    if (typeof review !== 'string' || !review) throw new Error('publish-review answered no signed review');
    process.stdout.write(JSON.stringify(await post('mutate', { mutations: [{ publish: { id, type, publishApproval: { review, confirm: true } } }] })));
  } catch (error) { process.stdout.write(String(error.message)); process.exitCode = 1; }
}
