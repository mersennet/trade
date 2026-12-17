// Replies typed to an alert bot: linked chats are kept and forwarded to the ops
// group (addresses and username, never the chat id), with a receipt; unlinked
// chats get nothing; forwards are capped per chat per hour.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { handleReply } = require('../src/services/alerts');

function fakeDb({ links = [], recent = 0 } = {}) {
  const calls = [];
  let id = 41;
  return {
    calls,
    async query(sql, params) {
      calls.push({ sql, params });
      if (/FROM alert_links/.test(sql)) return { rows: links };
      if (/count\(\*\)/.test(sql)) return { rows: [{ c: recent }] };
      if (/INSERT INTO alert_inbox/.test(sql)) return { rows: [{ id: ++id }] };
      return { rows: [], rowCount: 1 };
    },
  };
}
const bot = { id: 'node' };
const msg = (text) => ({ chat: { id: 987654321, type: 'private' }, from: { username: 'opname' }, text });

test('a linked operator reply is stored, forwarded without the chat id, and answered', async () => {
  const db = fakeDb({ links: [{ address: '0xabc0000000000000000000000000000000000001', kind: 'operator' }] });
  const forwarded = []; const replies = [];
  const kept = await handleReply(bot, msg("I'm in for the rehearsal"), {
    db, forward: async (t) => { forwarded.push(t); return true; }, reply: async (t) => { replies.push(t); },
  });
  assert.strictEqual(kept, true);
  const ins = db.calls.find((c) => /INSERT INTO alert_inbox/.test(c.sql));
  assert.deepStrictEqual(ins.params, ['node', 987654321, 'opname', ['0xabc0000000000000000000000000000000000001'], "I'm in for the rehearsal"]);
  assert.strictEqual(forwarded.length, 1);
  assert.match(forwarded[0], /Reply #42 to the Node Alert bot/);
  assert.match(forwarded[0], /operator 0xabc0000000000000000000000000000000000001 \(@opname\)/);
  assert.match(forwarded[0], /I'm in for the rehearsal/);
  assert.ok(!forwarded[0].includes('987654321'), 'the chat id never leaves the database');
  assert.ok(db.calls.some((c) => /UPDATE alert_inbox SET forwarded = TRUE/.test(c.sql)), 'marked forwarded');
  assert.strictEqual(replies.length, 1);
});

test('an unlinked chat gets nothing and nothing is stored', async () => {
  const db = fakeDb({ links: [] });
  let forwards = 0; let replies = 0;
  const kept = await handleReply(bot, msg('hello'), { db, forward: async () => { forwards++; return true; }, reply: async () => { replies++; } });
  assert.strictEqual(kept, false);
  assert.ok(!db.calls.some((c) => /INSERT/.test(c.sql)));
  assert.strictEqual(forwards, 0);
  assert.strictEqual(replies, 0);
});

test('past the hourly cap a reply is stored but not forwarded or answered', async () => {
  const db = fakeDb({ links: [{ address: '0xabc0000000000000000000000000000000000001', kind: 'operator' }], recent: 10 });
  let forwards = 0; let replies = 0;
  const kept = await handleReply(bot, msg('spam'), { db, forward: async () => { forwards++; return true; }, reply: async () => { replies++; } });
  assert.strictEqual(kept, true);
  assert.ok(db.calls.some((c) => /INSERT INTO alert_inbox/.test(c.sql)), 'still stored');
  assert.strictEqual(forwards, 0);
  assert.strictEqual(replies, 0);
});

test('a failed forward still stores the reply and answers, without marking it forwarded', async () => {
  const db = fakeDb({ links: [{ address: '0xabc0000000000000000000000000000000000001', kind: 'operator' }] });
  let replies = 0;
  await handleReply(bot, msg('confirmed'), { db, forward: async () => { throw new Error('telegram down'); }, reply: async () => { replies++; } });
  assert.ok(!db.calls.some((c) => /SET forwarded = TRUE/.test(c.sql)));
  assert.strictEqual(replies, 1);
});
