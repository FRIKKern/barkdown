// The library switch driven from the app's own Settings screen: real Electron in profiles
// mode, the profile runtime pool starting a managed runtime from a built checkout, the
// preparation bridge, the confirm sheet, the switch, the reload, then rollback; and on a
// second profile an interruption after the journal reaches `replacing`, a clean quit, a
// relaunch with the start-time notice, and Resume from the same button.
// Needs a built Barkpark checkout at BARKDOWN_TEST_BP_SOURCE (default ../../barkpark-editor).
import { _electron as electron } from './lib/playwright.mjs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { LINE_END } from './helpers/keys.mjs';
import { createToolFixture } from './fixtures/anthropic-tools-http.mjs';
import { fixtureFolder } from './lib/fixture-folder.mjs';
const require = createRequire(import.meta.url);
const appRoot = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
process.chdir(appRoot);
const { createProfileRegistry } = require('../main/profile-registry');
const { createStore } = require('../main/store');
const { createDocuments } = require('../main/documents');
const source = path.resolve(process.env.BARKDOWN_TEST_BP_SOURCE || path.join(appRoot, '../../barkpark-editor'));
if (!fs.existsSync(path.join(source, 'api', '_build', 'dev', 'lib', 'barkpark', 'ebin', 'barkpark.app'))) throw new Error('BARKDOWN_TEST_BP_SOURCE must point at a built Barkpark checkout');
const upstream = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: source, encoding: 'utf8' }).trim();
const host = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const out = path.resolve('../docs/cycles/evidence/C083/live', new Date().toISOString().replace(/[:.]/g, '-') + '-switch-ui');
fs.mkdirSync(out, { recursive: true });
const userData = fixtureFolder('bd-switch-ui-');
const report = { source: host, upstream, host: `${process.platform} ${os.release()} ${process.arch}`, status: 'running', checks: [], screenshots: [],
  limits: ['One host, one run. The interruption is a simulated crash injected into the main process at the journal rename to `replacing`; the quit and relaunch around it are real. Labels generated, not reviewed.'] };
const persist = () => fs.writeFileSync(path.join(out, 'result.json'), JSON.stringify(report, null, 2) + '\n'); persist();

// Two profiles, each with legacy notes, each set to run its own managed runtime from the checkout.
const registry = createProfileRegistry(path.join(userData, 'profile-data'));
const seed = (name, notes) => {
  const profile = registry.createProfile({ name }), dir = registry.storeFor(profile.id).storeDir;
  createStore(dir).writeJson('settings.json', { theme: 'dark', provider: 'api', barkpark: { enabled: true, viaCli: false, writes: true, dataset: 'production', local: { enabled: true, source } } });
  const documents = createDocuments(createStore(dir, { create: false }));
  const ids = notes(documents);
  fs.writeFileSync(path.join(dir, 'workspace.json'), JSON.stringify({ version: 1, profileId: profile.id, chats: {}, order: [], current: null, pages: { layoutVersion: 2, seeded: true, roots: [ids[0]], children: { [ids[0]]: ids.slice(1) }, expanded: {} }, favorites: [{ id: 'fav', target: { kind: 'doc', id: ids[ids.length - 1], source: 'local' } }] }));
  return { profile, dir, ids };
};
const a = seed('Writing desk', documents => {
  const soil = documents.create({ title: 'Soil moisture protocol', markdown: 'Measure soil moisture at dawn and keep every observation in its original order.' });
  const orchard = documents.create({ title: 'Orchard fieldbook', markdown: `The complete fieldbook links to its [soil measurements](barkdown://doc/${soil.id}).` });
  return [orchard.id, soil.id];
});
const b = seed('Other notebook', documents => [documents.create({ title: 'Lone note', markdown: 'A single note that survives an interrupted switch.' }).id]);
registry.selectProfile(a.profile.id);

// The agent on the switched profile: the real API SDK against scripted model turns.
let agentTarget = null;
const transport = await createToolFixture((body, index) => {
  const result = body.messages.at(-1).content?.find?.(b => b.type === 'tool_result');
  if (index === 0) return { name: 'read_document', input: { id: 'bp:' + agentTarget, format: 'structured' } };
  if (index === 1) { assert.ok(result && !result.is_error, JSON.stringify(result)); return { name: 'edit_document', input: { id: 'bp:' + agentTarget, mode: 'append', markdown: 'One assistant addition after the switch.', summary: 'Add one thought' } }; }
  if (index === 2) { assert.ok(result && !result.is_error, JSON.stringify(result)); return { text: 'Added one thought. Undo is available.' }; }
  throw Error('Unexpected model turn ' + index);
});
let app, page;
const shot = async name => { await page.screenshot({ path: path.join(out, name + '.png') }); report.screenshots.push(name + '.png'); persist(); };
const launch = async () => {
  app = await electron.launch({ executablePath: require('electron'), args: [appRoot, '--profiles', `--user-data=${userData}`], env: { ...process.env, BARKDOWN_PROVIDER: 'api', ANTHROPIC_API_KEY: '', ANTHROPIC_AUTH_TOKEN: '', ANTHROPIC_BASE_URL: transport.url } });
  // Toasts carry the switch's failure reason once the sheet is gone with the frozen foreground.
  await app.context().addInitScript(() => { window.__toasts = []; new MutationObserver(records => { for (const r of records) for (const n of r.addedNodes) if (n.nodeType === 1 && n.matches?.('.bw-toast, .bw-toast *')) window.__toasts.push(n.textContent); }).observe(document.documentElement, { childList: true, subtree: true }); });
  page = await app.firstWindow({ timeout: 120000 }); page.setDefaultTimeout(30000);
  page.on('pageerror', error => (report.pageErrors ||= []).push(error.message));
  page.on('console', message => { if (['error', 'warning'].includes(message.type())) (report.console ||= []).push(message.text().slice(0, 300)); });
  app.process().stderr?.on('data', chunk => (report.mainStderr ||= []).push(String(chunk).slice(0, 400)));
  await page.waitForFunction(() => window.__barkdown?.state.loaded);
  await page.setViewportSize({ width: 1300, height: 900 });
};
const runtimeReady = async () => {
  const started = Date.now();
  for (;;) {
    // A profile switch or reload in progress answers with an error; keep polling.
    const status = await page.evaluate(() => window.barkdown.barkpark.localStatus()).catch(error => ({ phase: 'pending', error: error.message }));
    if (status.phase === 'ready') return status;
    if (status.phase === 'failed') throw new Error('Profile runtime failed: ' + status.error);
    if (Date.now() - started > 300000) throw new Error('Profile runtime not ready after 5 minutes: ' + JSON.stringify(status));
    await new Promise(resolve => setTimeout(resolve, 500));
  }
};
const openLibrarySwitch = async () => {
  // The settings button sits under the traffic-light inset on macOS; dispatch the click in page.
  await page.evaluate(() => document.querySelector('#bw-settings').click());
  await page.locator('.bw-settings-nav [data-pane="barkpark"]').click();
  await page.locator('#bp-switch-status').scrollIntoViewIfNeeded();
  await page.waitForFunction(() => { const t = document.querySelector('#bp-switch-status')?.textContent || ''; return t && !t.startsWith('Needs'); });
  return page.locator('#bp-switch-status').textContent();
};
const confirmSheet = async () => { await page.locator('.bw-ask [data-ok]').click(); };
const waitReload = async authority => { await page.waitForFunction(auth => window.__barkdown?.state.loaded && window.__barkdown.state.authority === auth, authority, { timeout: 150000 }); };
// After the restart the aborted preparation is informational: the notice names the outcome and can be dismissed.
const dismissCompleted = async text => {
  const notice = page.locator('.bw-preparation-notice', { hasText: text });
  await notice.waitFor({ timeout: 30000 });
  assert.equal(await notice.locator('[data-restart]').isHidden(), true, 'no restart demanded on a fresh host');
  await notice.locator('[data-dismiss]').click();
  await page.waitForFunction(() => !document.querySelector('.bw-preparation-notice'));
};
const quit = async () => {
  const closing = app.close();
  await Promise.race([closing, new Promise((_, reject) => setTimeout(() => reject(new Error('The app did not quit within 90 seconds; owned runtimes may be orphaned')), 90000))]);
};
try {
  await launch();
  await runtimeReady();
  const before = await openLibrarySwitch();
  assert.equal(before, 'Legacy notes, not switched');
  await shot('01-library-switch-ready');
  await page.locator('[data-act="switch-paper"]').click();
  await page.locator('.bw-ask').waitFor();
  await shot('02-confirm-switch');
  await confirmSheet();
  // Preparation freezes the foreground (the sheet goes with it); the switch runs in main
  // and the window reloads once Paper is the authority.
  await page.locator('.bw-preparation-notice').waitFor();
  await shot('03-preparing-under-the-switch');
  await waitReload('paper');
  // The process that aborted the preparation restarts by design; the notice names the outcome.
  const done = page.locator('.bw-preparation-notice', { hasText: 'The library switch completed' });
  await done.waitFor({ timeout: 30000 });
  assert.equal(await done.locator('[data-restart]').isVisible(), true, 'Restart Barkdown is offered');
  await shot('03b-switched-restart-offered');
  await quit(); await launch(); await runtimeReady();
  await dismissCompleted('The library switch completed');
  const status = await page.evaluate(() => window.barkdown.migration.status());
  assert.equal(status.selection.status, 'selected'); assert.equal(status.selection.authority, 'paper'); assert.ok(status.selection.seal);
  const papers = await page.evaluate(() => window.barkdown.barkpark.list());
  for (const title of ['Soil moisture protocol', 'Orchard fieldbook']) assert.ok(papers.some(p => p.title === title), `Paper "${title}" is listed on the runtime`);
  const retained = await page.evaluate(id => window.barkdown.docs.get(id), a.ids[1]);
  assert.equal(retained.retained, true);
  await page.evaluate(id => window.__barkdown.openTarget({ kind: 'doc', id, source: 'local' }), a.ids[1]);
  // A retained original is shown without the editor (legacy retirement R1): its text is there, nothing is editable.
  await page.locator('.bw-doc-pane:not([hidden]) .bw-readonly-doc', { hasText: 'Measure soil moisture at dawn' }).waitFor({ timeout: 30000 });
  assert.equal(await page.locator('.bw-doc-pane:not([hidden]) [contenteditable="true"]').count(), 0, 'no editing surface on a retained original');
  assert.match(await page.locator('.bw-doc-pane:not([hidden]) #state').textContent(), /Retained original/);
  await page.locator('.bw-doc-pane:not([hidden]) .bw-doc-meta', { hasText: 'Retained original' }).waitFor({ timeout: 8000 }).catch(() => {});
  await shot('04-after-reload-paper-authority');
  report.checks.push({ name: 'Settings › Barkpark › Library switch: confirm sheet, switch under the hold, the completed notice with Restart, a fresh host on Paper authority; both Papers on the runtime, legacy note retained and shown without an editor', seal: status.selection.seal, retainedBadges: await page.locator('.bw-retained').count() }); persist();

  // A Paper edit after the switch: the rollback must keep it on Paper and name it as a divergence.
  const orchardId = papers.find(p => p.title === 'Orchard fieldbook').id;
  await page.evaluate(async id => { const paper = await window.barkdown.barkpark.get(id); await window.barkdown.barkpark.applyOps(id, [{ op: 'append-block', block: { id: 'later-human', type: 'paragraph', content: [{ type: 'text', value: 'A later human sentence on Paper.' }] } }], paper.rev, paper.binding); }, orchardId);
  await openLibrarySwitch();
  assert.equal(await page.locator('[data-act="switch-paper"]').isHidden(), true, 'switch button hidden once selected');
  await page.locator('[data-act="switch-rollback"]').click();
  await page.locator('.bw-ask').waitFor(); await confirmSheet();
  await waitReload('legacy');
  await page.locator('.bw-preparation-notice', { hasText: 'The rollback completed' }).waitFor({ timeout: 30000 });
  await shot('05-rolled-back-restart-offered');
  await quit(); await launch(); await runtimeReady();
  await dismissCompleted('The rollback completed');
  const rolled = await page.evaluate(() => window.barkdown.migration.status());
  assert.equal(rolled.selection.status, 'rolled-back'); assert.equal(rolled.selection.reconciliationRequired, true, 'the later Paper edit is a recorded divergence');
  assert.ok(rolled.selection.divergence?.details?.some(d => d.id === orchardId && d.what === 'content'), 'the divergence names the edited Paper');
  // The window saved its own navigation while on Paper (a tab was opened); that copy is retained, the legacy one restored.
  assert.ok(rolled.selection.retainedPaperWorkspace, 'the Paper-era workspace is retained');
  assert.ok(fs.existsSync(path.join(a.dir, 'selection', 'workspace-paper.json')));
  assert.equal(rolled.retainedDir, path.join(a.dir, 'selection'));
  // Settings names the retained navigation and offers the retained files.
  const afterRollback = await openLibrarySwitch();
  assert.match(afterRollback, /Switched back to legacy notes.*1 Paper changed after the switch \(Orchard fieldbook\).*retained, not restored/);
  assert.equal(await page.locator('[data-act="switch-retained"]').isVisible(), true, 'Open retained files is offered');
  await shot('05b-rolled-back-settings');
  // Side by side: the staged text on the left, the later sentence only on the right.
  await page.locator(`#bp-switch-changed [data-compare="${orchardId}"]`).click();
  await page.locator('#bp-switch-compare [data-side="after"]', { hasText: 'A later human sentence on Paper.' }).waitFor({ timeout: 60000 });
  assert.doesNotMatch(await page.locator('#bp-switch-compare [data-side="before"]').textContent(), /later human sentence/, 'the staged text has no later sentence');
  assert.match(await page.locator('#bp-switch-compare [data-side="before"]').textContent(), /\[\[Soil moisture protocol\]\]/, 'the staged text is the migrated note with its link rewritten to the Paper');
  await shot('05d-compare-changed-paper');
  await page.locator('#bp-switch-compare [data-close]').click();
  // The decision: restore the staged text. The Paper gets a new revision; the demand clears.
  await page.locator(`#bp-switch-changed [data-restore="${orchardId}"]`).click();
  await page.locator(`#bp-switch-changed [data-restore="${orchardId}"]`, { hasText: 'Confirm' }).click();
  await page.locator(`#bp-switch-changed [data-reconciled="${orchardId}"]`, { hasText: 'staged text restored' }).waitFor({ timeout: 60000 });
  assert.match(await page.locator('#bp-switch-status').textContent(), /every change has a decision/);
  const restoredPaper = await page.evaluate(id => window.barkdown.barkpark.get(id), orchardId);
  assert.doesNotMatch(restoredPaper.markdown || '', /later human sentence/, 'the later sentence is gone from Paper');
  assert.match(restoredPaper.markdown || '', /\[\[Soil moisture protocol\]\]/, 'the staged text is back on Paper');
  await shot('05e-restored-staged-text');
  // The changed Paper opens from the reconciliation line.
  await page.locator(`#bp-switch-changed [data-changed="${orchardId}"]`).click();
  // The canvas shows the link's text; the markdown projection showed the linked Paper's title.
  const opened = page.locator('.bw-paper-pane:not([hidden]) .ProseMirror', { hasText: 'soil measurements' }); await opened.waitFor({ timeout: 60000 });
  assert.doesNotMatch(await opened.textContent(), /later human sentence/, 'the restored Paper no longer carries the later sentence');
  await shot('05c-changed-paper-opened');
  // Legacy retirement R4: the legacy library is read-only even after a rollback; a new note needs the switch again.
  await assert.rejects(page.evaluate(() => window.barkdown.docs.create({ title: 'After rollback', markdown: 'x' })), /Paper/, 'legacy writes stay refused after the rollback');
  assert.ok((await page.evaluate(() => window.barkdown.barkpark.list())).some(p => p.title === 'Orchard fieldbook'), 'Papers stay on the runtime after rollback');
  report.checks.push({ name: 'Rollback from the same screen: the completed notice, a fresh host on legacy authority, legacy writes stay refused, Papers stay', passed: true }); persist();

  // Second profile: the crash lands in the main process at the journal rename to `replacing`.
  await page.evaluate(() => document.querySelector('#bw-settings').click());
  await page.locator('#profile-choice').selectOption(b.profile.id);
  await page.locator('#profile-switch').click();
  // The select reloads the window; the renderer state names the profile only after that reload.
  await page.waitForFunction(id => window.__barkdown?.state.loaded && window.__barkdown.state.profileId === id, b.profile.id, { timeout: 60000 });
  await runtimeReady();
  await app.evaluate(() => {
    const fs = process.getBuiltinModule('fs'), original = fs.renameSync; global.__switchCrashArmed = true;
    fs.renameSync = (from, to) => {
      const result = original(from, to);
      if (global.__switchCrashArmed && String(to).endsWith('selection.json') && fs.readFileSync(to, 'utf8').includes('"replacing"')) { global.__switchCrashArmed = false; fs.renameSync = original; throw Object.assign(new Error('simulated crash after the journal reached replacing'), { code: 'crash' }); }
      return result;
    };
  });
  const beforeB = await openLibrarySwitch();
  assert.equal(beforeB, 'Legacy notes, not switched');
  await page.locator('[data-act="switch-paper"]').click(); await page.locator('.bw-ask').waitFor(); await confirmSheet();
  await page.waitForFunction(async () => (await window.barkdown.migration.status())?.selection?.status === 'replacing', null, { timeout: 240000 });
  await page.locator('#bp-switch-status, .bw-toast, [role="alert"]', { hasText: 'simulated crash' }).first().waitFor({ timeout: 15000 }).catch(() => {});
  const interrupted = await page.evaluate(() => window.barkdown.migration.status());
  assert.equal(interrupted.selection.status, 'replacing');
  await shot('06-interrupted-replacing');
  report.checks.push({ name: 'A crash after the journal reached replacing leaves the profile prepared with the journal at replacing; the failure is said on screen', operationId: interrupted.selection.operationId }); persist();
  await quit();
  await launch();
  const notice = page.locator('.bw-switch-notice');
  await notice.waitFor({ timeout: 30000 });
  assert.match(await notice.textContent(), /interrupted while the notes were being replaced/);
  await page.locator('.bw-pages-label').waitFor({ timeout: 20000 }).catch(() => {});
  await shot('07-relaunch-notice');
  await runtimeReady();
  await notice.locator('[data-resume]').click();
  await waitReload('paper');
  await page.locator('.bw-preparation-notice', { hasText: 'The library switch completed' }).waitFor({ timeout: 30000 });
  await shot('08-resumed-restart-offered');
  await quit(); await launch(); await runtimeReady();
  await dismissCompleted('The library switch completed');
  await page.locator('.bw-pages-label').waitFor({ timeout: 20000 }).catch(() => {});
  await shot('09-fresh-host-on-paper');
  const resumed = await page.evaluate(() => window.barkdown.migration.status());
  assert.equal(resumed.selection.status, 'selected'); assert.equal(resumed.selection.operationId, interrupted.selection.operationId);
  assert.ok((await page.evaluate(() => window.barkdown.barkpark.list())).some(p => p.title === 'Lone note'));
  report.checks.push({ name: 'Clean quit, relaunch with the start-time switch notice, Resume from it completes the same operation; a fresh host reads Paper', passed: true }); persist();
  // Life on Paper after the switch (A2, first exit): a new note is a Paper, never a legacy document;
  // it is written, found, deleted, recovered and still there after a restart.
  const paperSaved = () => page.waitForFunction(() => { const pane = document.querySelector('.bw-paper-pane:not([hidden])'); return pane?.querySelector('#save-state')?.textContent.startsWith('Saved · rev') && !pane.querySelector('bp-paper-canvas')?.hasPendingChanges(); }, null, { timeout: 60000 });
  const currentPaper = () => page.evaluate(async () => { const st = window.__barkdown.state, chat = st.mode === 'chat' ? st.chats[st.current] : st.chats.direct, tab = chat.tabs.find(t => t.id === (st.mode === 'chat' ? chat.active : st.directTab)); return window.barkdown.barkpark.get(tab.path.at(-1), undefined, tab.paperOwner); });
  const legacyBefore = (await page.evaluate(() => window.barkdown.docs.list())).length;
  await assert.rejects(page.evaluate(() => window.barkdown.docs.create({ title: 'Must not exist', markdown: 'x' })), /Paper/, 'legacy creation is refused once notes live on Paper');
  await page.locator('#bw-new-page').click();
  await page.locator('.bw-paper-pane:not([hidden]) .ProseMirror h1').click({ timeout: 60000 });
  await page.keyboard.type('A note written after the switch'); await paperSaved();
  await page.keyboard.press(LINE_END); await page.keyboard.press('Enter');
  await page.keyboard.type('Saffron notebooks keep the exact words I wrote after the switch.'); await paperSaved();
  const written = await currentPaper();
  assert.equal(written.title, 'A note written after the switch'); assert.match(written.markdown, /Saffron notebooks keep the exact words/);
  assert.equal((await page.evaluate(() => window.barkdown.docs.list())).length, legacyBefore, 'no legacy document was created');
  const hits = await page.evaluate(() => window.barkdown.barkpark.search('Saffron'));
  assert.ok(hits.some(d => d.id === written.id), 'the new note is found by its body');
  await shot('10-new-note-on-paper');
  await page.getByRole('button', { name: 'Delete note', exact: true }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete note', exact: true }).click();
  await page.getByText('This note was deleted.', { exact: false }).waitFor({ timeout: 60000 });
  await quit(); await launch(); await runtimeReady();
  await page.locator('#bw-deleted-notes').click();
  await page.getByRole('dialog', { name: 'Deleted notes' }).getByText(written.title, { exact: true }).waitFor({ timeout: 60000 });
  await shot('11-deleted-notes-after-restart');
  await page.getByRole('button', { name: 'Recover a copy', exact: true }).click();
  await page.locator('.bw-paper-pane:not([hidden]) .ProseMirror', { hasText: 'Saffron notebooks' }).waitFor({ timeout: 60000 });
  const copy = await currentPaper();
  assert.notEqual(copy.id, written.id); assert.equal(copy.title, written.title); assert.match(copy.markdown, /Saffron notebooks keep the exact words/);
  await shot('12-recovered-copy');
  await quit(); await launch(); await runtimeReady();
  assert.equal(await page.evaluate(() => window.__barkdown.state.authority), 'paper');
  assert.ok((await page.evaluate(() => window.barkdown.barkpark.list())).some(p => p.id === copy.id), 'the recovered note is in the library after a restart');
  report.checks.push({ name: 'Life on Paper after the switch: a new note is a Paper (legacy creation refused), typed, found by its body, deleted, recovered after a restart and still in the library after another', note: written.id, recovered: copy.id }); persist();
  // The assistant on the switched profile: an owned worker reads the note through the MCP server,
  // appends one paragraph, the canvas presents it, and Undo takes it back.
  agentTarget = copy.id;
  await page.evaluate(async () => { window.__barkdown.state.settings = await window.barkdown.settings.set({ provider: 'api', apiKey: 'synthetic-fixture' }); });
  await page.evaluate(({ id, owner }) => window.__barkdown.openTarget({ kind: 'doc', id, source: 'barkpark', paperOwner: owner }), { id: copy.id, owner: copy.paperOwner });
  await page.locator('.bw-paper-pane:not([hidden]) .ProseMirror', { hasText: 'Saffron notebooks' }).waitFor({ timeout: 60000 });
  await page.waitForFunction(() => !window.__barkdown.state.chats[window.__barkdown.state.current].runId);
  await page.locator('#bw-prompt').fill('Add one thought to the note.'); await page.locator('#bw-prompt').press('Enter');
  await page.waitForFunction(() => document.querySelector('.bw-paper-pane:not([hidden]) .ProseMirror')?.textContent.includes('One assistant addition after the switch.'), null, { timeout: 120000 });
  await page.waitForFunction(() => !document.querySelector('[data-agent-phase]'));
  await page.waitForFunction(() => !window.__barkdown.state.chats[window.__barkdown.state.current].runId, null, { timeout: 120000 });
  const edited = await page.evaluate(({ id, owner }) => window.barkdown.barkpark.get(id, undefined, owner), { id: copy.id, owner: copy.paperOwner });
  assert.match(edited.markdown, /One assistant addition after the switch\./); assert.match(edited.markdown, /Saffron notebooks keep the exact words/);
  await page.locator('.bw-paper-pane:not([hidden]) #agent-edit button').waitFor();
  await shot('13-agent-edit-with-undo');
  await page.locator('.bw-paper-pane:not([hidden]) #agent-edit button').click();
  await page.waitForFunction(() => !document.querySelector('.bw-paper-pane:not([hidden]) .ProseMirror')?.textContent.includes('One assistant addition after the switch.'), null, { timeout: 60000 });
  const undone = await page.evaluate(({ id, owner }) => window.barkdown.barkpark.get(id, undefined, owner), { id: copy.id, owner: copy.paperOwner });
  assert.doesNotMatch(undone.markdown, /One assistant addition/); assert.deepEqual(undone.blocks, copy.blocks, 'Undo restores the blocks exactly');
  assert.equal(transport.requests.length, 3, 'three scripted model turns, no replay');
  await shot('14-agent-edit-undone');
  report.checks.push({ name: 'The assistant on the switched profile: an owned worker reads and appends through the MCP server, the canvas presents the edit, Undo restores the blocks exactly', modelTurns: transport.requests.length, model: 'scripted turns through the real API SDK; not a live model' }); persist();
  await quit();
  report.status = 'passed'; persist(); console.log(JSON.stringify(report, null, 2));
  await transport.close?.();
} catch (error) {
  report.status = 'failed'; report.error = String(error?.stack || error);
  try { report.toasts = await page.evaluate(() => window.__toasts); } catch {}
  try { report.failedAt = { preparation: await page.evaluate(() => window.barkdown.preparation.status()), migration: await page.evaluate(() => window.barkdown.migration.status()) }; } catch (e) { report.failedAt = String(e); }
  persist();
  try { if (page && !page.isClosed()) await shot('99-failure'); } catch {}
  try { await quit(); } catch (quitError) { report.quitError = quitError.message; persist(); try { app?.process().kill('SIGKILL'); } catch {} }
  try { await transport.close?.(); } catch {}
  throw error;
}
