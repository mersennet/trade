// GET /api/v1/account/:address/analytics (services/accountAnalytics.js): a
// wallet's own activity from its fills. The pure parts: the window, the shape
// built from the aggregate rows, and the text of the query.
const test = require('node:test');
const assert = require('node:assert/strict');
global.fetch = async () => { throw new Error('offline (test)'); };
const { analyticsWindow, shapeAnalytics, fillDays, bucketOf, share, analyticsSql } = require('../src/services/accountAnalytics');

const ME = '0xed3ea595a645e53a21a27e1a6c0a0a269f28e2d1';
const NOW = Date.parse('2026-12-11T12:00:00Z');
const DAY = 86_400_000;
const MARKETS = [{ id: 1, symbol: 'MRSN/USD' }, { id: 2, symbol: 'BTC/USD' }, { id: 3, symbol: 'ETH/USD' }];
const row = (kind, over) => ({ kind, day: null, market_id: null, hour: null, fills: 0, taker_fills: 0, volume: 0, taker_volume: 0, buy_volume: 0, largest: 0, first_at: null, last_at: null, ...over });

// Six fills over two days, two markets and two hours, as the three groupings report them.
const ROWS = [
  row('day', { day: '2026-12-09', fills: 4, taker_fills: 3, volume: 40_000, taker_volume: 30_000, buy_volume: 25_000, largest: 15_000, first_at: '2026-12-09T08:10:00Z', last_at: '2026-12-09T20:30:00Z' }),
  row('day', { day: '2026-12-11', fills: 2, taker_fills: 0, volume: 100_000, taker_volume: 0, buy_volume: 0, largest: 60_000, first_at: '2026-12-11T08:01:00Z', last_at: '2026-12-11T08:59:00Z' }),
  row('market', { market_id: 3, fills: 4, taker_fills: 3, volume: 40_000, taker_volume: 30_000, buy_volume: 25_000, largest: 15_000 }),
  row('market', { market_id: 2, fills: 2, taker_fills: 0, volume: 100_000, taker_volume: 0, buy_volume: 0, largest: 60_000 }),
  row('hour', { hour: 8, fills: 3, taker_fills: 1, volume: 110_000, taker_volume: 10_000, buy_volume: 10_000, largest: 60_000 }),
  row('hour', { hour: 20, fills: 3, taker_fills: 2, volume: 30_000, taker_volume: 20_000, buy_volume: 15_000, largest: 15_000 }),
];

test('the window: 24h, 7d, 30d or all, 30d when nothing is asked, an error for anything else', () => {
  assert.deepEqual(analyticsWindow({}, NOW), { range: '30d', since: NOW - 30 * DAY });
  assert.deepEqual(analyticsWindow({ range: '24h' }, NOW), { range: '24h', since: NOW - DAY });
  assert.deepEqual(analyticsWindow({ range: '7D' }, NOW), { range: '7d', since: NOW - 7 * DAY });
  assert.deepEqual(analyticsWindow({ range: 'all' }, NOW), { range: 'all', since: null });
  assert.match(analyticsWindow({ range: '1y' }, NOW).error, /range must be one of 24h, 7d, 30d, all/);
  assert.match(analyticsWindow({ range: 'constructor' }, NOW).error, /range must be/);
});

test('a query row: maker and sell figures are what is left of the totals', () => {
  assert.deepEqual(bucketOf({ fills: '5', taker_fills: 2, volume: 1000.123456, taker_volume: 400.1, buy_volume: 250 }), {
    fills: 5, takerFills: 2, makerFills: 3, volume: 1000.1235, takerVolume: 400.1, makerVolume: 600.0235, buyVolume: 250, sellVolume: 750.1235,
  });
});

test('totals are the sum of the days; shares, average and largest fill follow from them', () => {
  const a = shapeAnalytics(ROWS, { address: ME.toUpperCase().replace('0X', '0x'), range: '7d', since: NOW - 7 * DAY, now: NOW, markets: MARKETS });
  assert.equal(a.address, ME);
  assert.equal(a.range, '7d');
  assert.equal(a.since, '2026-12-04T12:00:00.000Z');
  assert.equal(a.until, '2026-12-11T12:00:00.000Z');
  assert.deepEqual(a.totals, {
    fills: 6, takerFills: 3, makerFills: 3,
    volume: 140_000, takerVolume: 30_000, makerVolume: 110_000, buyVolume: 25_000, sellVolume: 115_000,
    takerShare: 21.4, makerShare: 78.6,
    averageFill: 23_333.3333, largestFill: 60_000,
    firstFill: '2026-12-09T08:10:00.000Z', lastFill: '2026-12-11T08:59:00.000Z',
    activeDays: 2,
  });
});

test('per day: every day of the window, zeros where nothing traded, oldest first', () => {
  const a = shapeAnalytics(ROWS, { address: ME, range: '7d', since: NOW - 7 * DAY, now: NOW, markets: MARKETS });
  assert.deepEqual(a.byDay.map((d) => d.day), ['2026-12-04', '2026-12-05', '2026-12-06', '2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11']);
  assert.deepEqual(a.byDay.map((d) => d.fills), [0, 0, 0, 0, 0, 4, 0, 2]);
  assert.deepEqual(a.byDay[5], { day: '2026-12-09', fills: 4, takerFills: 3, makerFills: 1, volume: 40_000, takerVolume: 30_000, makerVolume: 10_000, buyVolume: 25_000, sellVolume: 15_000 });
  assert.equal(a.byDay.reduce((s, d) => s + d.volume, 0), a.totals.volume);
});

test('all time: the days run from the first fill to today', () => {
  const a = shapeAnalytics(ROWS, { address: ME, range: 'all', since: null, now: NOW, markets: MARKETS });
  assert.equal(a.since, null);
  assert.deepEqual(a.byDay.map((d) => d.day), ['2026-12-09', '2026-12-10', '2026-12-11']);
  assert.deepEqual(fillDays(new Map(), '2026-12-31', '2027-01-02').map((d) => d.day), ['2026-12-31', '2027-01-01', '2027-01-02']);
});

test('per market: largest volume first, named, with its share; the first is the most traded', () => {
  const a = shapeAnalytics(ROWS, { address: ME, range: '7d', since: NOW - 7 * DAY, now: NOW, markets: MARKETS });
  assert.deepEqual(a.byMarket.map((m) => [m.marketId, m.symbol, m.fills, m.volume, m.share]), [[2, 'BTC/USD', 2, 100_000, 71.4], [3, 'ETH/USD', 4, 40_000, 28.6]]);
  assert.deepEqual(a.mostTraded, { marketId: 2, symbol: 'BTC/USD', volume: 100_000, fills: 2, share: 71.4 });
  const unknown = shapeAnalytics([row('market', { market_id: 77, fills: 1, volume: 5 })], { address: ME, range: 'all', now: NOW, markets: MARKETS });
  assert.equal(unknown.byMarket[0].symbol, 'Market #77');
});

test('per hour: all 24 UTC hours; the busiest has the most fills, the larger volume between equals', () => {
  const a = shapeAnalytics(ROWS, { address: ME, range: '7d', since: NOW - 7 * DAY, now: NOW, markets: MARKETS });
  assert.equal(a.byHour.length, 24);
  assert.deepEqual(a.byHour.map((h) => h.hour), Array.from({ length: 24 }, (_, i) => i));
  assert.equal(a.byHour[8].fills, 3);
  assert.equal(a.byHour[9].fills, 0);
  assert.deepEqual(a.busiestHour, { hour: 8, fills: 3, volume: 110_000 });
});

test('a wallet without fills: zeros and nulls, never a made-up figure', () => {
  const a = shapeAnalytics([], { address: ME, range: '24h', since: NOW - DAY, now: NOW, markets: MARKETS });
  assert.equal(a.totals.fills, 0);
  assert.equal(a.totals.volume, 0);
  for (const k of ['takerShare', 'makerShare', 'averageFill', 'largestFill', 'firstFill', 'lastFill']) assert.equal(a.totals[k], null, k);
  assert.equal(a.mostTraded, null);
  assert.equal(a.busiestHour, null);
  assert.deepEqual(a.byMarket, []);
  assert.deepEqual(a.byDay.map((d) => [d.day, d.fills]), [['2026-12-10', 0], ['2026-12-11', 0]]);
  assert.equal(share(1, 0), null);
});

test('fees: 0 where the order book charges none, no figure where it charges one', () => {
  assert.deepEqual(shapeAnalytics(ROWS, { address: ME, range: 'all', now: NOW }).fees, { charged: false, paid: 0 });
  assert.deepEqual(shapeAnalytics(ROWS, { address: ME, range: 'all', now: NOW, feesCharged: true }).fees, { charged: true, paid: null });
});

test('the query reads the wallet through the taker and maker indexes, inside the window, each fill once', () => {
  const sql = analyticsSql();
  assert.match(sql, /WHERE t\.taker = \$1 AND t\.block_timestamp >= \$2::timestamptz/);
  assert.match(sql, /WHERE t\.maker = \$1 AND t\.taker <> \$1 AND t\.block_timestamp >= \$2::timestamptz/);
  assert.match(sql, /GROUP BY GROUPING SETS \(\(f\.day\), \(f\.market_id\), \(f\.hour\)\)/);
  assert.match(sql, /market_relists/);
  assert.doesNotMatch(sql, /LOWER\(t\.(taker|maker)\)/, 'no function on the indexed columns');
});
