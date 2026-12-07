// `barkdown terminal run --until`: the window's handler against a fake terminal controller, so the wait ends
// on the screen's text rather than a fixed number of seconds.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mountControl } from '../renderer/src/control.js';

function mount(screen) {
  let invoke; const replies = [], writes = [];
  const tab = { id: 'term-1', type: 'terminal', title: 'Terminal' };
  const chat = { id: 'chat-1', title: 'Work', tabs: [tab], active: tab.id, messages: [] };
  const controller = { type: 'terminal', session: () => 'session-1', text: () => screen.text };
  mountControl({
    api: { control: { onInvoke(handler) { invoke = handler; }, result(reply) { replies.push(reply); return Promise.resolve(); } }, term: { async write(session, data) { writes.push({ session, data }); screen.onWrite?.(data); } } },
    state: { chats: { [chat.id]: chat }, order: [chat.id], current: chat.id, mode: 'chat' },
    controllers: new Map([[tab.id, controller]]),
    DIRECT: 'direct',
    currentChat: () => chat,
  });
  const run = async args => { await invoke({ id: 'r', command: 'terminal.run', args, context: { chatId: chat.id } }); return replies.at(-1); };
  return { run, writes };
}

test('terminal run --until returns as soon as the text appears and reports matched: false on timeout', async () => {
  // An earlier run's "passing" is already on screen: only output after the typed line may end this wait.
  const screen = { text: '$ npm test\n3 passing\n$ ' };
  screen.onWrite = data => { screen.text += data.replace('\r', '\n'); setTimeout(() => { screen.text += '5 passing\n$ '; }, 400); };
  const t = mount(screen);
  let started = Date.now();
  let reply = await t.run({ command: 'npm test', until: 'passing|failing', wait: 30 });
  let took = Date.now() - started;
  assert.equal(reply.ok, true, reply.error);
  assert.equal(reply.result.matched, true);
  assert.match(reply.result.text, /5 passing/);
  assert.ok(took >= 350, `waited for the new output, not the old one (${took} ms)`);
  assert.ok(took < 5000, `returned when the text appeared, not at the limit (${took} ms)`);
  assert.deepEqual(t.writes.at(-1), { session: 'session-1', data: 'npm test\r' });

  screen.onWrite = data => { screen.text += data.replace('\r', '\n'); };
  started = Date.now();
  reply = await t.run({ command: 'sleep 100', until: 'done', wait: 0.6 });
  took = Date.now() - started;
  assert.equal(reply.ok, true, reply.error);
  assert.equal(reply.result.matched, false);
  assert.ok(took >= 550 && took < 5000, `gave up at the --wait limit (${took} ms)`);

  const writes = t.writes.length;
  reply = await t.run({ command: 'npm test', until: '(unclosed' });
  assert.equal(reply.ok, false);
  assert.equal(reply.code, 'usage');
  assert.match(reply.error, /not a regular expression/);
  reply = await t.run({ command: 'npm test', until: '' });
  assert.equal(reply.code, 'usage');
  assert.equal(t.writes.length, writes, 'a bad pattern types nothing into the terminal');
});
