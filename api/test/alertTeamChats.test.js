// The team's own reminders: the poller only notes which chat asked for them or stopped them.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { noteTeamChat, pollOnce } = require('../src/services/alerts');
const pool = require('../src/db/pool');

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

test('/stop unlinks even when noting it for the team fails', async (t) => {
  const realQuery = pool.query;
  const realFetch = global.fetch;
  t.after(() => { pool.query = realQuery; global.fetch = realFetch; });
  const queries = [];
  pool.query = async (sql) => {
    if (/alert_team_chats/.test(sql)) throw new Error('the team table is not there');
    queries.push(sql.replace(/\s+/g, ' ').trim());
    return { rows: [] };
  };
  const updates = [];
  const said = [];
  global.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    if (url.endsWith('/getUpdates')) return { status: 200, json: async () => ({ ok: true, result: updates.splice(0) }) };
    said.push(body.text);
    return { status: 200, json: async () => ({ ok: true, result: {} }) };
  };
  const bot = { id: 'node', token: 'test', offset: 0 };
  const message = (update_id, text) => ({ update_id, message: { text, chat: { id: chat.chatId, type: 'private' }, from: { username: chat.username } } });

  updates.push(message(7, '/stop'));
  await pollOnce(bot);
  assert.deepStrictEqual(queries, ['DELETE FROM alert_links WHERE chat_id = $1 AND bot = $2', 'DELETE FROM alert_digests WHERE chat_id = $1 AND bot = $2']);
  assert.strictEqual(said.length, 1);
  assert.match(said[0], /^Unlinked/);

  // A team /start whose note failed is still not read as a link code.
  updates.push(message(8, '/start team_AbC-123_xyz456789012'));
  await pollOnce(bot);
  assert.strictEqual(queries.length, 2);
  assert.strictEqual(said.length, 1);
  assert.strictEqual(bot.offset, 9);
});
