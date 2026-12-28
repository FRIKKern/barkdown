// P4 slice 3 (#7): the conflict card's states and labels (renderer/src/sync-conflict.js), with the comparison
// made by the real main/sync-conflicts.js from a conflict record shaped as the push writes it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';
const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost', pretendToBeVisual: true });
for (const name of ['window', 'document', 'HTMLElement', 'customElements', 'CustomEvent', 'Node', 'NodeFilter']) globalThis[name] = dom.window[name];
window.barkdown = {};
const require = createRequire(import.meta.url);
const { conflictView } = require('../main/sync-conflicts');
const { syncConflictCard, renderSyncSection, drawSyncWaiting } = await import('../renderer/src/sync-conflict.js');

const block = (id, text) => ({ id, type: 'paragraph', content: [{ type: 'text', value: text }] });
const record = (over = {}) => ({
  type: 'note', docId: 'trip', reason: 'overlap', baseRev: 'r1', overlaps: [{ field: 'title' }, { block: 'b2' }],
  local: { rev: 'l2', content: { title: 'Trip, mine', blocks: [block('b1', 'Same'), block('b2', 'Two nights'), block('b4', 'Only here')] } },
  cloud: { rev: 'r3', deleted: false, content: { title: 'Trip, theirs', blocks: [block('b1', 'Same'), block('b2', 'Three nights')] } },
  ...over,
});
const KEY = JSON.stringify(['note', 'trip']);
const view = (over) => conflictView(record(over), KEY);
const tick = () => new Promise(resolve => setTimeout(resolve, 0));
const mount = (v, options) => { const card = syncConflictCard(v, options); document.body.append(card); return card; };
const describedBy = button => document.getElementById(button.getAttribute('aria-describedby'))?.textContent;

test('the card names itself, shows both versions by field and block, and labels each choice', () => {
  const card = mount(view(), { resolve: async () => ({ ok: true }) });
  const heading = card.querySelector('h3');
  assert.equal(card.getAttribute('aria-labelledby'), heading.id);
  assert.equal(heading.textContent, 'Two versions of this note');
  assert.deepEqual([...card.querySelectorAll('.bw-sync-row')].map(r => r.getAttribute('aria-label')), ['Title', 'Paragraph 2', 'Paragraph 3']);
  assert.deepEqual([...card.querySelectorAll('.bw-sync-row:nth-child(2) .bw-sync-side-name')].map(n => n.textContent), ['This computer', 'Cloud']);
  assert.deepEqual([...card.querySelectorAll('mark')].map(m => m.textContent).slice(1), ['mine', 'theirs', 'Two', 'Three'], 'a block only one side has is not marked word by word');
  assert.match(card.textContent, /Not in this version/);
  assert.match(card.textContent, /1 other block is the same in both\./);
  assert.equal(card.querySelector('[role="group"][aria-label="Choose which version to keep"]').children.length, 3);
  const buttons = [...card.querySelectorAll('button[data-choice]')];
  assert.deepEqual(buttons.map(b => b.textContent), ['Keep my version', 'Keep the cloud version', 'Keep both']);
  assert.ok(buttons.every(b => b.type === 'button' && !b.disabled && b.tabIndex === 0));
  assert.match(describedBy(buttons[0]), /Sends your version to the cloud/);
  assert.match(describedBy(buttons[1]), /Your changes here are not kept/);
  assert.match(describedBy(buttons[2]), /new note, “Trip, theirs \(cloud version\)”/);
  assert.equal(card.querySelector('[role="status"]').getAttribute('aria-live'), 'polite');
  card.remove();
});

for (const choice of ['mine', 'theirs', 'both']) {
  test(`choosing ${choice} asks once, shows progress, then says what happened`, async () => {
    const calls = [], settled = [];
    let finish;
    const card = mount(view(), { resolve: (key, picked) => { calls.push([key, picked]); return new Promise(resolve => { finish = resolve; }); }, done: (result, message) => settled.push([result, message]) });
    card.querySelector(`[data-choice="${choice}"]`).click();
    assert.deepEqual(calls, [[KEY, choice]]);
    assert.equal(card.getAttribute('aria-busy'), 'true');
    assert.ok([...card.querySelectorAll('[data-choice]')].every(b => b.disabled), 'no second choice while one is being saved');
    assert.equal(card.querySelector('[role="status"]').textContent, 'Saving your choice…');
    finish({ ok: true, result: choice === 'both' ? { copy: { title: 'Trip, theirs (cloud version)' } } : {} });
    await tick();
    assert.equal(card.dataset.settled, choice);
    const status = card.querySelector('[role="status"]');
    assert.equal(document.activeElement, status, 'focus moves to what happened');
    assert.match(status.textContent, { mine: /Your version is kept/, theirs: /The cloud version is kept/, both: /Both are kept: the cloud version is now the note “Trip, theirs \(cloud version\)”/ }[choice]);
    assert.equal(settled.length, 1);
    card.remove();
  });
}

test('a refused choice changes nothing on the card but the message, and focus returns to the choice', async () => {
  const card = mount(view(), { resolve: async () => ({ ok: false, code: 'failed', message: 'The cloud answered with an error (500). Nothing was changed on this computer. Try again in a moment.', view: view() }) });
  const before = card.querySelector('.bw-sync-diff').innerHTML;
  card.querySelector('[data-choice="both"]').focus();
  card.querySelector('[data-choice="both"]').click();
  await tick();
  const status = card.querySelector('[role="status"]');
  assert.equal(status.dataset.kind, 'error');
  assert.match(status.textContent, /Nothing was changed on this computer/);
  assert.equal(card.querySelector('.bw-sync-diff').innerHTML, before, 'both versions are still shown');
  assert.ok([...card.querySelectorAll('[data-choice]')].every(b => !b.disabled));
  assert.equal(document.activeElement, card.querySelector('[data-choice="both"]'));
  assert.equal(card.hasAttribute('aria-busy'), false);
  card.remove();
});

test('a choice that throws (the window lost its profile) is reported the same calm way', async () => {
  const card = mount(view(), { resolve: async () => { throw new Error('Profile request owner required'); } });
  card.querySelector('[data-choice="mine"]').click();
  await tick();
  assert.match(card.querySelector('[role="status"]').textContent, /could not be saved\. Nothing was changed on this computer/);
  assert.doesNotMatch(card.textContent, /Profile request owner/);
  card.remove();
});

test('when the note moved meanwhile the newest versions are drawn and the person chooses again', async () => {
  const newer = view({ cloud: { rev: 'r4', deleted: false, content: { title: 'Trip, theirs again', blocks: [block('b1', 'Same'), block('b2', 'Four nights')] } } });
  const card = mount(view(), { resolve: async () => ({ ok: false, code: 'moved', message: 'The note changed again while you were choosing. The comparison now shows the newest versions.', view: newer }) });
  card.querySelector('[data-choice="mine"]').click();
  await tick();
  assert.match(card.textContent, /Four nights/);
  assert.match(card.querySelector('[role="status"]').textContent, /Choose again\./);
  assert.equal(document.activeElement, card.querySelector('h3'));
  assert.ok([...card.querySelectorAll('[data-choice]')].every(b => !b.disabled));
  card.remove();
});

test('a paper: only "Keep my version" and "Keep the cloud version", with one plain line saying why there is no copy; a note keeps all three', async () => {
  const paperKey = JSON.stringify(['paper', 'trip']);
  const paper = mount(conflictView(record({ type: 'paper' }), paperKey), { resolve: async () => ({ ok: true }) });
  assert.deepEqual([...paper.querySelectorAll('[data-choice]')].map(b => b.textContent), ['Keep my version', 'Keep the cloud version']);
  assert.equal(paper.querySelector('[data-choice="both"]'), null);
  assert.equal(paper.querySelector('.bw-sync-nocopy').textContent, 'There is no “Keep both” for a paper: the cloud library won’t keep a second paper this close to the first.');
  assert.ok(!/new note/.test(paper.textContent), 'nothing offers a copy');
  // Focus still goes heading → first choice; the line is plain text, not a control.
  assert.equal(paper.querySelector('.bw-sync-nocopy').tabIndex, -1);
  paper.remove();
  const note = mount(view(), { resolve: async () => ({ ok: true }) });
  assert.deepEqual([...note.querySelectorAll('[data-choice]')].map(b => b.textContent), ['Keep my version', 'Keep the cloud version', 'Keep both']);
  assert.equal(note.querySelector('.bw-sync-nocopy'), null);
  note.remove();
  // A paper deleted on one side has two choices anyway, and no line about a copy.
  const gone = mount(conflictView(record({ type: 'paper', reason: 'cloud_deleted', overlaps: undefined, cloud: { rev: null, deleted: true, content: null } }), paperKey), { resolve: async () => ({ ok: true }) });
  assert.equal(gone.querySelector('.bw-sync-nocopy'), null);
  gone.remove();
});

test('deleted on one side: the choices say what they do, and there is no "keep both"', () => {
  const cloudGone = mount(view({ reason: 'cloud_deleted', overlaps: undefined, cloud: { rev: null, deleted: true, content: null } }), { resolve: async () => ({ ok: true }) });
  assert.deepEqual([...cloudGone.querySelectorAll('[data-choice]')].map(b => b.textContent), ['Keep my version', 'Delete it here too']);
  assert.match(cloudGone.textContent, /deleted in the cloud, but you changed it here/);
  cloudGone.remove();
  const localGone = mount(view({ reason: 'cloud_changed_local_deleted', overlaps: undefined, local: { deleted: true, content: { title: 'Trip' } } }), { resolve: async () => ({ ok: true }) });
  assert.deepEqual([...localGone.querySelectorAll('[data-choice]')].map(b => b.textContent), ['Keep it deleted', 'Keep the cloud version']);
  assert.match(describedBy(localGone.querySelector('[data-choice="mine"]')), /Deletes the note in the cloud as well/);
  localGone.remove();
});

test('Settings: hidden until sync is set up, one calm line when nothing is in conflict, a card per conflict', async () => {
  const box = document.createElement('div'); document.body.append(box);
  await renderSyncSection(box, { status: async () => ({ configured: false }) });
  assert.equal(box.hidden, true);
  assert.equal(box.innerHTML, '');
  await renderSyncSection(box, { status: async () => ({ configured: true, lastSynced: null, waiting: 0, conflicts: [] }) });
  assert.equal(box.hidden, false);
  assert.equal(box.querySelector('.bw-sync-summary').textContent, 'Not synced yet. Nothing is waiting to be sent. No conflicts.');
  assert.equal(box.querySelectorAll('.bw-sync-card').length, 0);
  const statuses = [{ configured: true, lastSynced: '2026-12-11T09:30:00Z', waiting: 2, conflicts: [{ key: KEY }] }, { configured: true, lastSynced: '2026-12-11T09:31:00Z', waiting: 2, conflicts: [] }];
  await renderSyncSection(box, { status: async () => statuses.shift() ?? { configured: true, lastSynced: null, waiting: 0, conflicts: [] }, conflicts: async () => [view()], resolve: async () => ({ ok: true, result: {} }) });
  assert.match(box.querySelector('.bw-sync-summary').textContent, /^Last synced .+\. 2 notes are waiting to sync\. 1 note needs your choice\.$/);
  assert.equal(box.querySelector('.bw-sync-card h3').textContent, 'Two versions of “Trip, mine”');
  box.querySelector('[data-choice="mine"]').click();
  await tick(); await tick();
  assert.match(box.querySelector('.bw-sync-summary').textContent, /No conflicts\.$/);
  box.remove();
});

test('an unprovable Paper replaces keep choices with a non-destructive close', async () => {
  const blocked = view({ type: 'paper', reason: 'paper_view_unavailable' });
  const calls = [];
  const card = mount(view({ type: 'paper' }), { resolve: async (_, choice) => {
    calls.push(choice);
    return choice === 'dismiss' ? { ok: true } : { ok: false, code: 'paper_view_unavailable', view: blocked, message: blocked.explain };
  } });
  card.querySelector('[data-choice="mine"]').click();
  await tick();
  assert.match(card.textContent, /update Barkpark/i);
  assert.deepEqual([...card.querySelectorAll('button')].map(b => b.textContent), ['Close']);
  card.querySelector('button').click();
  await tick();
  assert.deepEqual(calls, ['mine', 'dismiss']);
  assert.match(card.textContent, /kept/i);
  card.remove();
});

test('a note that waits for a tag: the notice says where the draft is and what to do, and is not drawn again for the same words', () => {
  const slot = document.createElement('div'); document.body.append(slot);
  const entry = { type: 'paper', docId: 'trip', title: 'Road trip', tags: ['travel'], draft: 'cloud' };
  drawSyncWaiting(slot, entry);
  const notice = slot.querySelector('.bw-conflict');
  assert.equal(notice.getAttribute('role'), 'status');
  assert.equal(notice.textContent, 'This note is waiting for a tag. The tag “travel” has an unpublished draft in the cloud library, and sync leaves drafts as they are. The note waits for it, and your latest changes are only on this computer until then. In Barkpark on this computer, use another tag on the note, or remove it if the note has others, and it goes up. Otherwise it goes up when whoever is writing the tag publishes it. If a draft is deleted, press Sync now.');
  drawSyncWaiting(slot, structuredClone(entry));
  assert.equal(slot.firstElementChild, notice, 'the same notice stays');
  drawSyncWaiting(slot, { ...entry, draft: 'local' });
  assert.match(slot.textContent, /in the library on this computer, .* The cloud library has a newer version of this note that has not come here yet, and what you write here stays on this computer until it does\. In the cloud library’s Barkpark, use another tag on the note, .* it arrives here\. If the draft is yours, you can publish the tag in Barkpark on this computer instead, then press Sync now\.$/);
  drawSyncWaiting(slot, { ...entry, tags: ['travel', 'a<b>'] });
  assert.match(slot.textContent, /^This note is waiting for its tags\. The tags “travel” and “a<b>” have/);
  drawSyncWaiting(slot, { ...entry, draft: undefined, review: 'cloud' });
  assert.match(slot.textContent, /won’t publish “travel” without a review\. The note waits for it, and your latest changes are only on this computer until then\./);
  drawSyncWaiting(slot, { ...entry, draft: undefined, refused: 'cloud' });
  assert.equal(slot.textContent, 'This note is waiting for a tag. The cloud library doesn’t accept the tag “travel”. The note waits for it, and your latest changes are only on this computer until then. In Barkpark on this computer, use another tag on the note, or remove it if the note has others, and it goes up.');
  assert.equal(slot.children.length, 1);
  drawSyncWaiting(slot, null);
  assert.equal(slot.children.length, 0, 'gone once the note has synced');
  // Two versions to choose between come first.
  slot.append(syncConflictCard(view(), { resolve: async () => ({ ok: true }) }));
  drawSyncWaiting(slot, entry);
  assert.equal(slot.querySelector('[data-sync-waiting]'), null);
  slot.remove();
});
