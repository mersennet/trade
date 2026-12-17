// Trader set behind the open-interest snapshot (services/openInterest.js createTraderSet): the
// first call reads every trade once, later calls only rows added since, addresses are kept
// lower-case and de-duplicated, nothing is re-read when no trade was added.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createTraderSet } = require('../src/services/openInterest');

function fakeDb(rows) {
  const db = { rows, reads: [] };
  db.query = async (sql, params) => {
    if (/MAX\(id\)/.test(sql)) return { rows: [{ m: db.rows.reduce((m, r) => Math.max(m, r.id), 0) }] };
    const [after, upto] = params;
    db.reads.push([after, upto]);
    const set = new Set();
    for (const r of db.rows) if (r.id > after && r.id <= upto) { if (r.maker) set.add(r.maker); if (r.taker) set.add(r.taker); }
    return { rows: [...set].map((a) => ({ a })) };
  };
  return db;
}
const A = '0x' + 'a'.repeat(40), B = '0x' + 'B'.repeat(40), C = '0x' + 'c'.repeat(40);

test('first call reads everything once; later calls only the new rows', async () => {
  const db = fakeDb([{ id: 1, maker: A, taker: B }, { id: 2, maker: A, taker: null }]);
  const traders = createTraderSet(db.query);
  assert.deepEqual((await traders()).sort(), [A, B.toLowerCase()].sort());
  db.rows.push({ id: 3, maker: C, taker: A });
  assert.deepEqual((await traders()).sort(), [A, B.toLowerCase(), C].sort());
  assert.deepEqual(db.reads, [[0, 2], [2, 3]]);
});

test('no new trades: no scan at all', async () => {
  const db = fakeDb([{ id: 1, maker: A, taker: B }]);
  const traders = createTraderSet(db.query);
  await traders(); await traders(); await traders();
  assert.equal(db.reads.length, 1);
});

test('values that are not addresses are ignored', async () => {
  const db = fakeDb([{ id: 1, maker: 'bot-7', taker: A }]);
  const traders = createTraderSet(db.query);
  assert.deepEqual(await traders(), [A]);
});
