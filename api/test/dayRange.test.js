// 24h high / low of the ticker (services/dayRange.js). The MAX/MIN of the day's traded prices
// come from the database in chain units (human × the market's priceScale) and leave in human
// units; no trades, or a row that is not a real range, gives nulls and never a number. The
// reader asks the database at most once per market per interval, never once per request.
const test = require('node:test');
const assert = require('node:assert/strict');
const chain = require('../src/services/chain');
const { dayRange, createDayRangeReader } = require('../src/services/dayRange');

const NONE = { high24h: null, low24h: null };
function clock(t = 1_000_000) { const c = () => c.t; c.t = t; return c; }
const tick = () => new Promise((r) => setImmediate(r));
function fakeDb(row) {
  const db = { row, reads: [], fail: false };
  db.query = async (sql, params) => {
    db.reads.push(params[0]);
    if (db.fail) throw new Error('db down');
    assert.match(sql, /MAX\(price\)[\s\S]*MIN\(price\)[\s\S]*FROM trades[\s\S]*24 hours/);
    return { rows: [db.row] };
  };
  return db;
}

test('chain prices become human prices with the market\'s own scale', () => {
  const m = chain.MARKETS[0];
  const scale = chain.priceScaleOf(m.id);
  // NUMERIC columns arrive as strings.
  const r = dayRange(m.id, { high: String(11720 * scale), low: String(11310 * scale) });
  assert.deepEqual(r, { high24h: 11720, low24h: 11310 });
  assert.equal(r.high24h, chain.toHumanPrice(m.id, String(11720 * scale)));
});

test('a scaled market divides by its scale; an unknown market uses 1', () => {
  const scaled = chain.MARKETS.find((x) => x.priceScale && x.priceScale !== 1);
  if (scaled) {
    assert.deepEqual(dayRange(scaled.id, { high: '11505', low: '11495' }),
      { high24h: 11505 / scaled.priceScale, low24h: 11495 / scaled.priceScale });
  }
  assert.deepEqual(dayRange(987654, { high: '48000', low: '47000' }), { high24h: 48000, low24h: 47000 });
});

test('one trade in the day: high and low are the same price', () => {
  assert.deepEqual(dayRange(987654, { high: '1472', low: '1472' }), { high24h: 1472, low24h: 1472 });
});

test('no trades in the day (NULL aggregates) or no row: nulls', () => {
  assert.deepEqual(dayRange(1, { high: null, low: null }), NONE);
  assert.deepEqual(dayRange(1, undefined), NONE);
  assert.deepEqual(dayRange(1, {}), NONE);
});

test('a row that is not a real range gives nulls, never a number', () => {
  assert.deepEqual(dayRange(1, { high: '0', low: '0' }), NONE);
  assert.deepEqual(dayRange(1, { high: 'abc', low: '100' }), NONE);
  assert.deepEqual(dayRange(1, { high: '100', low: '200' }), NONE, 'high below low');
  assert.deepEqual(dayRange(1, { high: '100', low: '-5' }), NONE);
});

test('reader: one query per market per interval, however many requests', async () => {
  const now = clock(); const db = fakeDb({ high: '48000', low: '47000' });
  const get = createDayRangeReader({ db, now, isListed: () => true });
  assert.deepEqual(await get(7), { high24h: 48000, low24h: 47000 });
  for (let i = 0; i < 50; i++) await get(7);
  now.t += 29_000;
  await get(7);
  assert.deepEqual(db.reads, [7], 'fifty-two requests, one query');
  await get(8);
  assert.deepEqual(db.reads, [7, 8], 'each market has its own entry');
});

test('reader: after the interval the old range is served at once and replaced in the background', async () => {
  const now = clock(); const db = fakeDb({ high: '48000', low: '47000' });
  const get = createDayRangeReader({ db, now, isListed: () => true });
  await get(7);
  db.row = { high: '49000', low: '47000' };
  now.t += 31_000;
  assert.deepEqual(await get(7), { high24h: 48000, low24h: 47000 }, 'no waiting on the query');
  await tick(); await tick();
  assert.deepEqual(await get(7), { high24h: 49000, low24h: 47000 });
  assert.equal(db.reads.length, 2);
});

test('reader: a market nobody asked about for a while waits for a fresh read', async () => {
  const now = clock(); const db = fakeDb({ high: '48000', low: '47000' });
  const get = createDayRangeReader({ db, now, isListed: () => true });
  await get(7);
  db.row = { high: '45000', low: '44000' };
  now.t += 6 * 60_000;
  assert.deepEqual(await get(7), { high24h: 45000, low24h: 44000 }, 'not the range of six minutes ago');
});

test('reader: an unlisted market is never read; a failed read keeps the last range', async () => {
  const now = clock(); const db = fakeDb({ high: '48000', low: '47000' });
  const get = createDayRangeReader({ db, now, isListed: (id) => id === 7 });
  assert.deepEqual(await get(999), NONE);
  assert.deepEqual(await get(NaN), NONE);
  assert.deepEqual(db.reads, []);
  await get(7);
  db.fail = true; now.t += 31_000;
  assert.deepEqual(await get(7), { high24h: 48000, low24h: 47000 });
  await tick(); await tick();
  assert.deepEqual(await get(7), { high24h: 48000, low24h: 47000 });
});

test('reader: no database at the first read gives nulls, not an error', async () => {
  const db = fakeDb(null); db.fail = true;
  const get = createDayRangeReader({ db, now: clock(), isListed: () => true });
  assert.deepEqual(await get(7), NONE);
});
