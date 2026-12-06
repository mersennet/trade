// Live trade feed (services/tradeFeed.js): no history replay on start, new trades in id
// order to the market and followed channels, bursts beyond the limit continue on the next
// poll, overlapping polls send nothing twice, a failed query is retried from the same place.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createTradeFeed } = require('../src/services/tradeFeed');

function fakeDb(rows) {
  const db = { rows: [...rows], fail: false, calls: 0 };
  db.query = async (sql, params) => {
    db.calls++;
    if (db.fail) throw new Error('replica gone');
    if (/MAX\(id\)/.test(sql)) return { rows: [{ id: db.rows.reduce((m, r) => Math.max(m, r.id), 0) }] };
    const [after, limit] = params;
    return { rows: db.rows.filter((r) => r.id > after).sort((a, b) => a.id - b.id).slice(0, limit) };
  };
  return db;
}
const row = (id, m = 1, o = {}) => ({ id, market_id: m, side: 'buy', price: '1234', size: '3', block_timestamp: '2026-12-06T10:00:00Z', taker: '0xAA', maker: '0xBb', ...o });
const quiet = { log() {}, error() {} };

function feedWith(db, opts = {}) {
  const sent = [];
  const feed = createTradeFeed({ query: db.query, broadcast: (ch, d) => sent.push([ch, d]), toHumanPrice: (m, p) => Number(p) / 100, log: quiet, ...opts });
  return { feed, sent };
}

test('the first poll only finds the newest trade: no history is replayed', async () => {
  const db = fakeDb([row(1), row(2)]);
  const { feed, sent } = feedWith(db);
  assert.equal(await feed.poll(), 0);
  assert.equal(feed.cursor(), 2);
  assert.equal(sent.length, 0);
});

test('new trades go out in id order to their market and to each followed party', async () => {
  const db = fakeDb([row(1)]);
  const { feed, sent } = feedWith(db);
  await feed.poll();
  db.rows.push(row(3, 2), row(2, 1, { maker: null }));
  assert.equal(await feed.poll(), 2);
  assert.deepEqual(sent.map(([ch]) => ch), [
    'trades:1', 'trades:followed:0xaa',
    'trades:2', 'trades:followed:0xaa', 'trades:followed:0xbb',
  ]);
  assert.deepEqual(sent[0][1], { type: 'trade', id: 2, marketId: 1, side: 'buy', price: 12.34, size: 3, time: '2026-12-06T10:00:00Z', taker: '0xAA', maker: null });
  assert.equal(feed.cursor(), 3);
  assert.equal(await feed.poll(), 0);
});

test('a burst larger than the limit is delivered over the next polls without gaps', async () => {
  const db = fakeDb([]);
  const { feed, sent } = feedWith(db, { limit: 2 });
  await feed.poll();
  db.rows.push(row(1), row(2), row(3), row(4), row(5));
  await feed.poll(); await feed.poll(); await feed.poll();
  const ids = sent.filter(([ch]) => ch === 'trades:1').map(([, d]) => d.id);
  assert.deepEqual(ids, [1, 2, 3, 4, 5]);
});

test('a poll that starts while another runs sends nothing twice', async () => {
  const db = fakeDb([]);
  const { feed, sent } = feedWith(db);
  await feed.poll();
  db.rows.push(row(1));
  const [a, b] = await Promise.all([feed.poll(), feed.poll()]);
  assert.equal(a + b, 1);
  assert.equal(sent.filter(([ch]) => ch === 'trades:1').length, 1);
});

test('a failed query keeps the cursor and the next poll delivers what was missed', async () => {
  const db = fakeDb([]);
  const { feed, sent } = feedWith(db);
  await feed.poll();
  db.rows.push(row(1));
  db.fail = true;
  assert.equal(await feed.poll(), 0);
  assert.equal(feed.cursor(), 0);
  db.fail = false;
  assert.equal(await feed.poll(), 1);
  assert.equal(sent.filter(([ch]) => ch === 'trades:1').length, 1);
});

test('a failed first poll is retried before anything is sent', async () => {
  const db = fakeDb([row(7)]);
  db.fail = true;
  const { feed, sent } = feedWith(db);
  await feed.poll();
  assert.equal(feed.cursor(), null);
  db.fail = false;
  await feed.poll();
  assert.equal(feed.cursor(), 7);
  assert.equal(sent.length, 0);
});
