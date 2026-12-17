// GET /api/v1/whales/activity and /whales/today (services/largeTrades.js): large
// fills by people. The pure parts: the per-market minimums, the request filter,
// how a fill is shown (the person on it, the side that person took), and the
// text of the queries.
const test = require('node:test');
const assert = require('node:assert/strict');
global.fetch = async () => { throw new Error('offline (test)'); };
const chain = require('../src/services/chain');
const lt = require('../src/services/largeTrades');

const MARKETS = [
  { id: 1, symbol: 'MRSN/USD', base: 'MRSN' }, { id: 2, symbol: 'BTC/USD', base: 'BTC' }, { id: 3, symbol: 'ETH/USD', base: 'ETH' },
  { id: 4, symbol: 'SOL/USD', base: 'SOL' }, { id: 5, symbol: 'ARB/USD', base: 'ARB' }, { id: 9, symbol: 'DOGE/USD', base: 'DOGE' },
];
const PERSON = '0x3679b15d2fa6e3223b63c4054ff9b014a4a22c00';
const OTHER = '0x059cade115ccf2453021129b8fb92bc6dbe604e9';
const BOT = '0xe77f94c4bf7d6d2e2371afde440a0b9b8a567725';
const fill = (over) => ({
  id: '5566219', block_number: '4978065', block_timestamp: new Date('2026-12-11T04:18:18.000Z'), market_id: 2,
  taker: PERSON, maker: BOT, side: 'buy', price: String(46930 * chain.priceScaleOf(2)), size: '3', notional: 140790,
  taker_person: true, maker_person: false, ...over,
});

test('the minimum per market: the defaults by base asset, one figure for any other market', () => {
  assert.deepEqual(lt.thresholds(MARKETS).map((t) => [t.symbol, t.minUsd]), [
    ['MRSN/USD', 25_000], ['BTC/USD', 100_000], ['ETH/USD', 15_000], ['SOL/USD', 5_000], ['ARB/USD', 7_500], ['DOGE/USD', 10_000],
  ]);
  assert.deepEqual(lt.thresholds([]), []);
});

test('WHALE_MIN_USD overrides single markets and the default; bad entries are ignored', () => {
  assert.deepEqual(lt.parseMinimums('BTC=250000, eth=20000,*=5000,SOL=abc,=5,ARB=-1,'), { BTC: 250000, ETH: 20000, '*': 5000 });
  assert.deepEqual(lt.parseMinimums(undefined), {});
  const t = lt.thresholds(MARKETS, lt.parseMinimums('BTC=250000,*=5000'));
  assert.deepEqual(t.map((x) => x.minUsd), [25_000, 250_000, 15_000, 5_000, 7_500, 5_000]);
});

test('the request filter: defaults, one market, one minimum for all, the window, the rows', () => {
  assert.deepEqual(lt.feedQuery({}, MARKETS), { marketId: null, minUsd: null, hours: 24, limit: 100 });
  assert.deepEqual(lt.feedQuery({ market: '2', min: '50000', hours: '168', limit: '200' }, MARKETS), { marketId: 2, minUsd: 50000, hours: 168, limit: 200 });
  assert.deepEqual(lt.feedQuery({ market: 'all', min_value: '10000' }, MARKETS), { marketId: null, minUsd: 10000, hours: 24, limit: 100 });
});

test('the request filter refuses an unlisted market, a minimum under 1,000 USD, and a window or row count out of range', () => {
  for (const q of [{ market: '8' }, { market: 'BTC' }, { market: '2.5' }, { min: '999' }, { min: 'abc' }, { min: '-5' }, { min: '1e13' },
    { hours: '0' }, { hours: '169' }, { hours: '1.5' }, { limit: '0' }, { limit: '201' }, { limit: 'x' }]) {
    assert.ok(lt.feedQuery(q, MARKETS).error, JSON.stringify(q));
  }
  assert.equal(lt.feedQuery({ min: String(lt.MIN_FLOOR_USD) }, MARKETS).minUsd, 1000);
});

test('a person who took a bot\'s order: the trader is the taker, on the stored side', () => {
  assert.deepEqual(lt.shapeTrade(fill(), MARKETS), {
    id: '5566219', time: '2026-12-11T04:18:18.000Z', block: 4978065, marketId: 2, symbol: 'BTC/USD',
    trader: PERSON, role: 'taker', side: 'buy', counterparty: null, price: 46930, size: 3, notional: 140790,
  });
});

test('a bot that took a person\'s order: the trader is the maker, on the opposite side', () => {
  const t = lt.shapeTrade(fill({ taker: BOT, maker: PERSON, side: 'buy', taker_person: false, maker_person: true }), MARKETS);
  assert.deepEqual([t.trader, t.role, t.side, t.counterparty], [PERSON, 'maker', 'sell', null]);
  const s = lt.shapeTrade(fill({ taker: BOT, maker: PERSON, side: 'sell', taker_person: false, maker_person: true }), MARKETS);
  assert.deepEqual([s.trader, s.role, s.side], [PERSON, 'maker', 'buy']);
});

test('two people: the taker is the trader and the maker is named as the counterparty; one\'s own order has none', () => {
  const t = lt.shapeTrade(fill({ maker: OTHER, side: 'sell', maker_person: true }), MARKETS);
  assert.deepEqual([t.trader, t.role, t.side, t.counterparty], [PERSON, 'taker', 'sell', OTHER]);
  assert.equal(lt.shapeTrade(fill({ maker: PERSON, maker_person: true }), MARKETS).counterparty, null);
});

test('an unlisted market keeps its id; the id stays a string (64-bit column)', () => {
  const t = lt.shapeTrade(fill({ market_id: 987654, id: '9007199254740993' }), MARKETS);
  assert.equal(t.symbol, 'Market #987654');
  assert.equal(t.id, '9007199254740993');
});

test('the most active traders: ranked as the query ordered them', () => {
  assert.deepEqual(lt.shapeTraders([
    { address: PERSON, fills: 10, volume: 1153221.00004, largest: 195040, last_at: new Date('2026-12-11T04:00:00Z') },
    { address: OTHER, fills: '27', volume: '393054.5', largest: '48444', last_at: null },
  ]), [
    { rank: 1, address: PERSON, fills: 10, volume: 1153221, largestFill: 195040, lastFill: '2026-12-11T04:00:00.000Z' },
    { rank: 2, address: OTHER, fills: 27, volume: 393054.5, largestFill: 48444, lastFill: null },
  ]);
  assert.deepEqual(lt.shapeTraders(null), []);
});

test('the queries: per market through the (market, time) index, bots and the vault out, a person on at least one side', () => {
  const feed = lt.feedSql();
  assert.match(feed, /FROM unnest\(\$1::int\[\], \$2::numeric\[\]\) AS th\(market_id, min_usd\)\s+JOIN trades t ON t\.market_id = th\.market_id/);
  assert.match(feed, /t\.block_timestamp >= \$3::timestamptz/);
  assert.match(feed, />= th\.min_usd/);
  assert.match(feed, /ORDER BY t\.block_timestamp DESC, t\.id DESC\s+LIMIT \$4/);
  for (const sql of [feed, lt.largestSql(), lt.tradersSql()]) {
    assert.match(sql, /excluded_addresses/);
    assert.match(sql, /NOT LIKE '0x00000000000000000000000000000000000000%'/);
    assert.match(sql, /market_relists/);
  }
  assert.match(lt.largestSql(), /t\.market_id = ANY\(\$1::int\[\]\)\s+AND t\.block_timestamp >= \$2::timestamptz/);
  assert.match(lt.tradersSql(), /t\.maker <> t\.taker/);
  assert.match(lt.personSql('t.taker'), /x\.address = t\.taker/);
});
