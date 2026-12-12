// The Conversation goals sheet (renderer/src/goals.js) for keyboard and screen reader users, run in jsdom against a
// fake goals service whose answers the test holds and releases. A change says what it is doing and then that it was
// done, once; focus stays on the control it was on through every redraw (or lands on the goal's next action when that
// control is gone), and stays wherever the person moved it while an answer was on its way. A change that failed is
// never shown as not having happened: the goals are read again. A closed sheet and an older answer change nothing.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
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
    goals, calls: [], heldLists: [], heldCommands: [], heldCreates: [], notify: null,
    list: async () => { service.calls.push('list'); const held = service.heldLists.shift(); return held ? held.promise : structuredClone(service.goals); },
    command: (_owner, id, action) => { service.calls.push(`${action}:${id}`); const held = deferred(); service.heldCommands.push(held); return held.promise; },
    create: () => { service.calls.push('create'); const held = deferred(); service.heldCreates.push(held); return held.promise; },
    subscribe: (_owner, fn) => { service.notify = fn; return () => { service.notify = null; }; },
  };
  return service;
}

async function open(service, options = {}) {
  document.querySelector('#opener').focus();
  const saved = [];
  const view = openGoalView({ owner: { profileId: 'p1', generation: 1, chatId: 'chat' }, service, openChat() {}, onSaved: () => saved.push('saved'), ...options });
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
  assert.match(alertText(sheet.node), /^Timed out\. Barkdown could not confirm whether the change was made\. Barkdown could not read the goals again, so what is shown may be out of date\. Choose Refresh to check\.$/);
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

// A goal made from New goal: the person writes the objective and presses Plan and start.
const createGoal = (sheet, objective = 'Ship the importer') => { sheet.$('[name="objective"]').value = objective; sheet.$('[data-create-label]').click(); };
const kinds = service => service.calls.map(call => call.split(':')[0]);

test('(c) a sheet closed between create and start still sends the start, and writes nothing to the closed sheet', async () => {
  const service = fakeService([]);
  const sheet = await open(service);
  createGoal(sheet);
  sheet.$('[data-close]').click(); // closed after the create was sent, before its answer
  service.goals = [goal('planned', 'g2')];
  service.heldCreates.shift().resolve(goal('planned', 'g2'));
  await settle();
  assert.deepEqual(kinds(service), ['list', 'create', 'start'], 'the goal\'s deadline runs from creation, so its start is sent');
  service.heldCommands.shift().resolve();
  await settle();
  assert.deepEqual(kinds(service), ['list', 'create', 'start'], 'no read from a closed sheet');
  assert.equal(sheet.$('[name="objective"]').value, 'Ship the importer', 'the closed sheet\'s form was not reset');
  assert.equal(sheet.$('.bw-goal-create').open, true, 'the closed sheet\'s New goal section was not closed');
  assert.deepEqual(sheet.said, ['Planning and starting the goal…']);
  assert.deepEqual(sheet.saved, []);
});

test('(d) while a change runs, only the buttons that change goals read as unavailable; worker chats and sign-in help still work', async t => {
  const failed = { ...task('t1'), status: 'failed', attempts: [{ reason: 'The provider needs a fresh sign-in.', result: { authProvider: 'claude' } }] };
  const service = fakeService([{ ...goal('planned'), tasks: [failed] }]);
  const opened = [];
  const sheet = await open(service, { openChat: (_owner, id) => opened.push(`chat:${id}`), openAuthentication: (_owner, provider) => opened.push(`help:${provider}`) });
  t.after(() => sheet.view.close());
  press(sheet.button('Start'));
  service.notify(); await settle(); // a redraw during the change paints the same way
  const changers = [...sheet.node.querySelectorAll('[data-content] [data-command], [data-content] form button')];
  assert.ok(changers.length >= 5, 'Start, Cancel goal, the review buttons and Plan and start');
  for (const button of changers) assert.equal(button.getAttribute('aria-disabled'), 'true', button.textContent.trim());
  const chat = sheet.node.querySelector('[data-chat]'), help = sheet.button('Sign-in help');
  assert.equal(chat.hasAttribute('aria-disabled'), false, 'the worker chat is not marked unavailable');
  assert.equal(help.hasAttribute('aria-disabled'), false, 'sign-in help is not marked unavailable');
  const css = fs.readFileSync(new URL('../renderer/goals.css', import.meta.url), 'utf8');
  assert.match(css, /\[data-content\] button\[aria-disabled="true"\]\{pointer-events:none;opacity:\.6\}/, 'only unavailable buttons are dimmed and ignore the pointer');
  assert.doesNotMatch(css, /\[aria-busy="true"\] \[data-content\] button\{/, 'a running change does not dim every button');
  chat.click();
  assert.deepEqual(opened, ['chat:chat-t1'], 'the worker chat opens during the change');
});

test('(c) a sheet closed while its goals are read again after a change does not report the change as saved', async () => {
  const service = fakeService([goal('planned')]);
  const sheet = await open(service);
  press(sheet.button('Start'));
  const reread = deferred(); service.heldLists.push(reread);
  service.heldCommands.shift().resolve();
  await settle();
  sheet.$('[data-close]').click();
  reread.resolve([goal('active')]);
  await settle();
  assert.deepEqual(sheet.saved, [], 'onSaved does not fire from a closed sheet');
  assert.deepEqual(sheet.said, ['Starting the goal…']);
  assert.equal(stateText(sheet.node), 'Ready to start');
});

test('(b) a re-read overtaken by a background read is not reported as read again, and the warning stays', async t => {
  const service = fakeService([goal('planned')]);
  const sheet = await open(service);
  t.after(() => sheet.view.close());
  press(sheet.button('Start'));
  const own = deferred(), background = deferred();
  service.heldLists.push(own);
  service.heldCommands.shift().reject(new Error('[timeout] Timed out.'));
  await settle(); // the sheet's own re-read is on its way
  service.heldLists.push(background);
  service.notify(); // a background read starts after it, so the sheet's own answer will be dropped
  own.resolve([goal('active')]);
  await settle();
  assert.match(alertText(sheet.node), /^Timed out\. Barkdown could not confirm whether the change was made\./);
  assert.doesNotMatch(alertText(sheet.node), /read again and show/, 'the dropped answer is not reported as the goals read again');
  background.reject(new Error('The goals service is not running.'));
  await settle();
  assert.match(alertText(sheet.node), /Barkdown could not confirm whether the change was made\./, 'the background failure does not replace the warning');
  assert.match(alertText(sheet.node), /The goals service is not running\.$/);
  assert.doesNotMatch(alertText(sheet.node), /read again and show/);
});

test('(e) focus skips a control that is unavailable after the redraw', async t => {
  const service = fakeService([goal('planned')]);
  const sheet = await open(service);
  t.after(() => sheet.view.close());
  sheet.button('Start').focus();
  service.goals = [{ ...goal('planned'), tasks: [{ ...task('t1'), needsPerson: true }] }]; // Start now waits for a person
  service.notify(); await settle();
  assert.equal(sheet.button('Start').disabled, true);
  assert.equal(document.activeElement, sheet.button('Cancel goal'), 'the goal\'s next available action, not the disabled Start');
});

test('(a) a goal created but whose start is refused for good says it was created, not that nothing changed', async t => {
  const service = fakeService([]);
  const sheet = await open(service);
  t.after(() => sheet.view.close());
  createGoal(sheet);
  service.goals = [goal('planned', 'g2')];
  service.heldCreates.shift().resolve(goal('planned', 'g2'));
  await settle();
  service.heldCommands.shift().reject(new Error('[validation_failed refused] The time window has ended.'));
  await settle();
  assert.deepEqual(kinds(service), ['list', 'create', 'start', 'list']);
  assert.equal(alertText(sheet.node), 'The time window has ended. The goal was created, but it was not started.');
  assert.doesNotMatch(alertText(sheet.node), /Nothing was changed/);
  assert.equal(stateText(sheet.node), 'Ready to start', 'the created goal is shown');
});
