// The Conversation goals sheet (renderer/src/goals.js) for keyboard and screen reader users, run in jsdom against a
// fake goals service whose answers the test holds and releases. A change says what it is doing and then that it was
// done, once; focus stays on the control it was on through every redraw (or lands on the goal's next action when that
// control is gone), and stays wherever the person moved it while an answer was on its way. A change that failed is
// never shown as not having happened: the goals are read again. A closed sheet and an older answer change nothing.
import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!doctype html><body><div id="app"><button id="opener">Goals</button><div id="bw-dialog" hidden></div></div></body>', { url: 'http://localhost', pretendToBeVisual: true });
for (const name of ['window', 'document', 'HTMLElement', 'Element', 'Node', 'Event', 'KeyboardEvent', 'FormData', 'MutationObserver', 'getComputedStyle']) globalThis[name] = dom.window[name];
const { openGoalView } = await import('../renderer/src/goals.js');

const settle = async () => { for (let n = 0; n < 5; n++) await new Promise(resolve => setTimeout(resolve, 0)); };
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
const task = id => ({ id, title: `Worker ${id.slice(1)}`, chatId: `chat-${id}`, prompt: 'Check the importer', dependsOn: [], status: 'pending', context: { provider: 'api', model: 'test-model', effort: 'high', folder: null }, attempts: [] });
const goal = (status = 'planned', id = 'g1') => ({ id, objective: `Goal ${id}`, status, mode: 'manual', deadline: Date.UTC(2026, 11, 13, 12), tasks: [task('t1')] });

// A service whose list answers the current goals at once, unless a test queues held answers; command and create
// wait for the test unless it says otherwise.
function fakeService(goals) {
  const service = {
    goals, calls: [], heldLists: [], heldCommands: [], notify: null,
    list: async () => { service.calls.push('list'); const held = service.heldLists.shift(); return held ? held.promise : structuredClone(service.goals); },
    command: (_owner, id, action) => { service.calls.push(`${action}:${id}`); const held = deferred(); service.heldCommands.push(held); return held.promise; },
    create: async () => { throw new Error('not used'); },
    subscribe: (_owner, fn) => { service.notify = fn; return () => { service.notify = null; }; },
  };
  return service;
}

async function open(service) {
  document.querySelector('#opener').focus();
  const saved = [];
  const view = openGoalView({ owner: { profileId: 'p1', generation: 1, chatId: 'chat' }, service, openChat() {}, onSaved: () => saved.push('saved') });
  const node = document.querySelector('.bw-goals');
  const said = [];
  new MutationObserver(() => { const text = node.querySelector('[role="status"]').textContent; if (text) said.push(text); }).observe(node.querySelector('[role="status"]'), { childList: true, characterData: true, subtree: true });
  await settle();
  return { view, node, saved, said, $: selector => node.querySelector(selector), button: name => [...node.querySelectorAll('[data-content] button')].find(b => b.textContent.trim() === name) };
}
const press = button => { button.focus(); button.click(); };
const stateText = node => node.querySelector('.bw-goal-card .bw-goal-state')?.textContent;
const alertText = node => { const alert = node.querySelector('[role="alert"]'); return alert.hidden ? '' : alert.textContent; };

test('a change says what it is doing, then that it was done, once; a background update says nothing', async t => {
  const service = fakeService([goal('planned')]);
  const sheet = await open(service);
  t.after(() => sheet.view.close());
  const status = sheet.$('[role="status"]');
  assert.equal(status.getAttribute('aria-live'), 'polite');
  press(sheet.button('Start'));
  assert.equal(status.textContent, 'Starting the goal…');
  service.goals = [goal('active')];
  service.heldCommands.shift().resolve();
  await settle();
  assert.equal(stateText(sheet.node), 'In progress');
  service.notify(); await settle();
  assert.deepEqual(sheet.said, ['Starting the goal…', 'Goal started.'], 'one message each, none for the background update');
  assert.deepEqual(sheet.saved, ['saved']);
});

test('(d) a second press while a change runs does nothing, and the list reads as unavailable meanwhile', async t => {
  const service = fakeService([goal('planned')]);
  const sheet = await open(service);
  t.after(() => sheet.view.close());
  const start = sheet.button('Start');
  press(start); press(start);
  sheet.button('Cancel goal').click();
  assert.deepEqual(service.calls.filter(call => !call.startsWith('list')), ['start:g1'], 'one action for three presses');
  assert.equal(start.getAttribute('aria-disabled'), 'true');
  service.notify(); await settle();
  assert.equal(sheet.button('Cancel goal').getAttribute('aria-disabled'), 'true', 'a redraw during the change keeps the controls unavailable');
  service.goals = [goal('active')];
  service.heldCommands.shift().resolve();
  await settle();
  assert.equal(sheet.button('Pause').hasAttribute('aria-disabled'), false);
  assert.deepEqual(sheet.said, ['Starting the goal…', 'Goal started.']);
});

test('keyboard: focus stays on its control through a background redraw, and moves to the next action when its control is gone', async t => {
  const service = fakeService([goal('active')]);
  const sheet = await open(service);
  t.after(() => sheet.view.close());
  sheet.button('Cancel goal').focus();
  service.notify(); await settle();
  assert.equal(document.activeElement, sheet.button('Cancel goal'), 'the same button after a redraw');
  press(sheet.button('Pause'));
  service.goals = [goal('paused')];
  service.heldCommands.shift().resolve();
  await settle();
  assert.equal(document.activeElement, sheet.button('Resume'), 'Pause became Resume: focus is on it, not on the page');
});

test('(e) after an answer arrives, focus stays where the person moved it meanwhile', async t => {
  const service = fakeService([goal('planned')]);
  const sheet = await open(service);
  t.after(() => sheet.view.close());
  press(sheet.button('Start'));
  const refresh = sheet.$('[data-refresh]');
  refresh.focus();
  service.goals = [goal('active')];
  service.heldCommands.shift().resolve();
  await settle();
  assert.equal(stateText(sheet.node), 'In progress');
  assert.equal(document.activeElement, refresh, 'focus did not jump back into the list');
});

test('(a) a failed change may have landed: the goals are read again and the message does not claim either way', async t => {
  const service = fakeService([goal('planned')]);
  const sheet = await open(service);
  t.after(() => sheet.view.close());
  press(sheet.button('Start'));
  service.goals = [goal('active')]; // it landed, but the answer was lost
  service.heldCommands.shift().reject(new Error('The goals service stopped answering.'));
  await settle();
  assert.equal(stateText(sheet.node), 'In progress', 'the list shows what happened, not the state before the press');
  assert.match(alertText(sheet.node), /^The goals service stopped answering\. Barkdown could not confirm whether the change was made\. The goals below were read again/);
  assert.equal(sheet.$('[role="status"]').textContent, '', 'the failure speaks once, through the alert');
  assert.deepEqual(sheet.said, ['Starting the goal…']);
  assert.deepEqual(sheet.saved, []);
});

test('(a) a failed change whose goals cannot be read again says what is shown may be out of date', async t => {
  const service = fakeService([goal('planned')]);
  const sheet = await open(service);
  t.after(() => sheet.view.close());
  press(sheet.button('Start'));
  const reread = deferred(); service.heldLists.push(reread);
  service.heldCommands.shift().reject(new Error('[timeout] Timed out.'));
  reread.reject(new Error('The goals service is not running.'));
  await settle();
  assert.match(alertText(sheet.node), /^Timed out\. Barkdown could not confirm whether the change was made, and could not read the goals again, so what is shown may be out of date\. Choose Refresh to check\.$/);
});

test('(a) a change refused for good says nothing was changed', async t => {
  const service = fakeService([goal('planned')]);
  const sheet = await open(service);
  t.after(() => sheet.view.close());
  press(sheet.button('Start'));
  service.heldCommands.shift().reject(new Error('[validation_failed refused] The time window has ended.'));
  await settle();
  assert.equal(alertText(sheet.node), 'The time window has ended. Nothing was changed.');
});

test('(b) an older answer never replaces a newer one', async t => {
  const service = fakeService([goal('planned')]);
  const sheet = await open(service);
  t.after(() => sheet.view.close());
  const slow = deferred(); service.heldLists.push(slow);
  service.notify(); // a background read starts, then the person starts the goal
  press(sheet.button('Start'));
  service.goals = [goal('active')];
  service.heldCommands.shift().resolve();
  await settle();
  assert.equal(stateText(sheet.node), 'In progress');
  slow.resolve([goal('planned')]); // the background read answers last, with the state from before the change
  await settle();
  assert.equal(stateText(sheet.node), 'In progress', 'the older answer was dropped');
  assert.equal(sheet.button('Pause') !== undefined, true);
});

test('(c) a sheet closed while a change runs reads nothing, says nothing and moves no focus when the answer comes', async () => {
  const service = fakeService([goal('planned')]);
  const sheet = await open(service);
  press(sheet.button('Start'));
  sheet.$('[data-close]').click();
  const elsewhere = document.querySelector('#opener');
  elsewhere.focus();
  const lists = service.calls.filter(call => call === 'list').length;
  service.goals = [goal('active')];
  service.heldCommands.shift().resolve();
  await settle();
  assert.equal(service.calls.filter(call => call === 'list').length, lists, 'no read from a closed sheet');
  assert.equal(document.activeElement, elsewhere);
  assert.deepEqual(sheet.said, ['Starting the goal…']);
  assert.equal(stateText(sheet.node), 'Ready to start', 'the closed sheet was not drawn again');
  assert.equal(document.querySelector('.bw-goals'), null);
});
