import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const restoreProviderTools = require('./helpers/provider-tool-fixture.cjs');
const { waitForRunFinish } = require('../main/providers/runs');
const paperId = 'fixture-paper';
const input = { id: 'bp:' + paperId };

function claudeFixture() {
  return { query: async function* () {
    for (const [id, isError] of [['refused', true], ['read', false]]) {
      yield { type: 'assistant', message: { content: [
        { type: 'tool_use', id, name: 'mcp__barkdown__read_document', input },
      ] } };
      yield { type: 'user', message: { content: [
        { type: 'tool_result', tool_use_id: id, is_error: isError, content: 'Fixture response' },
      ] } };
    }
    yield { type: 'result', subtype: 'success', result: 'Done' };
  } };
}

function codexFixture() {
  const outcomes = {
    refused: { result: { isError: true } },
    'server-error': { error: { message: 'Read refused' } },
    failed: { status: 'failed' },
    read: { status: 'completed', result: { content: [{ type: 'text', text: 'Fixture Paper' }] } },
  };
  async function* events() {
    for (const [id, outcome] of Object.entries(outcomes)) {
      const item = { type: 'mcp_tool_call', id, server: 'barkdown', tool: 'read_document', arguments: input };
      yield { type: 'item.started', item };
      yield { type: 'item.completed', item: { ...item, ...outcome } };
    }
  }
  return { Codex: class {
    startThread() { return { id: 'fixture-session', async runStreamed() { return { events: events() }; } }; }
  } };
}

for (const [name, fixture, refused] of [
  ['claude', claudeFixture, ['refused']],
  ['codex', codexFixture, ['refused', 'server-error', 'failed']],
]) {
  test(`${name} opens a Paper only after a successful read_document result`, async () => {
    const provider = require(`../main/providers/${name}`);
    const events = [];
    const storeDir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'barkdown-paper-read-'));
    provider.setSdkLoader(async () => fixture());
    try {
      const { runId } = provider.start({
        chatId: 'fixture-chat', context: { folder: null }, storeDir, prompt: 'Read the fixture Paper.',
        connection: { enabled: true, server: 'http://127.0.0.1:9', token: 'fixture' },
        send: event => events.push(event),
      });
      assert.equal((await waitForRunFinish(runId)).status, 'completed');
      const activity = events.filter(event => ['activity', 'tool_start', 'tool_result'].includes(event.type));
      assert.deepEqual(activity.map(event => [event.type, event.toolUseId, event.ok]), [
        ...refused.flatMap(id => [['tool_start', id, undefined], ['tool_result', id, false]]),
        ['tool_start', 'read', undefined],
        ['tool_result', 'read', true],
        ['activity', undefined, undefined],
      ]);
      assert.ok(activity.slice(0, -1).every(event => event.tool === 'read_document'));
      const opened = activity.at(-1);
      assert.equal(opened.paperRead, true);
      assert.equal(opened.target.id, paperId);
      assert.equal(opened.target.source, 'barkpark');
      assert.ok(opened.target.paperOwner);
    } finally {
      provider.setSdkLoader(null);
    }
  });
}

test.after(restoreProviderTools);
