// The team's own reminders: the poller only notes which chat asked for them or stopped them.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { noteTeamChat } = require('../src/services/alerts');

const db = () => { const calls = []; return { calls, query: async (sql, params) => { calls.push({ sql, params }); return { rows: [] }; } }; };
const node = { id: 'node' };
const chat = { chatId: 987654321, username: 'someone' };

test('a team code is noted and is nobody else\'s business', async () => {
  const d = db();
  assert.strictEqual(await noteTeamChat(d, node, { ...chat, cmd: '/start', arg: 'team_AbC-123_xyz456789012' }), true);
  assert.deepStrictEqual(d.calls[0].params, [987654321, 'someone', 'AbC-123_xyz456789012']);
  assert.match(d.calls[0].sql, /ON CONFLICT \(chat_id\) DO UPDATE/, 'one row per chat, however often it is pressed');
});
test('/stop is noted too, and still handled as before', async () => {
  const d = db();
  assert.strictEqual(await noteTeamChat(d, node, { ...chat, cmd: '/stop' }), false);
  assert.deepStrictEqual(d.calls[0].params, [987654321, 'someone', null]);
});
test('everything else passes by untouched', async () => {
  const d = db();
  for (const m of [{ cmd: '/start', arg: 'q3J9_somecode' }, { cmd: '/start', arg: 'team_short' }, { cmd: '/start', arg: `team_${'a'.repeat(60)}` }, { cmd: '/start', arg: "team_x'; DROP TABLE a; --" }, { cmd: '/start' }, { cmd: '/status' }, { cmd: 'hello' }]) {
    assert.strictEqual(await noteTeamChat(d, node, { ...chat, ...m }), false);
  }
  assert.strictEqual(await noteTeamChat(d, { id: 'staking' }, { ...chat, cmd: '/start', arg: 'team_AbC-123_xyz456789012' }), false);
  assert.strictEqual(d.calls.length, 0);
});
