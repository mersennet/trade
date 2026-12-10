// GET /api/v1/markets/tickers and its alias /api/v1/tickers: every listed
// market's ticker in one response, each entry the body of the single-market
// ticker plus the symbol, built from cached figures (no database query per
// request). The routes are called over HTTP in a child process with the
// database and the chain faked (test/support/apiProbe.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const { runProbe } = require('./support/apiProbe');

let probe;
const run = () => (probe ||= runProbe('tickers'));
const sansTime = ({ timestamp, ...rest }) => rest;

test('one entry per listed market, in the order of /markets, with id and symbol', () => {
  const { all, markets } = run();
  assert.equal(all.status, 200);
  assert.deepEqual(all.body.tickers.map((t) => ({ id: t.marketId, symbol: t.symbol })), markets);
  assert.ok(markets.length >= 2, 'more than one market listed');
  assert.equal(typeof all.body.timestamp, 'number');
});

test('an entry is the single-market ticker plus the symbol: same field names, same values', () => {
  const { all, single, other, markets } = run();
  for (const [i, one] of [[0, single], [1, other]]) {
    assert.equal(one.status, 200);
    const { symbol, ...entry } = all.body.tickers[i];
    assert.equal(symbol, markets[i].symbol);
    assert.deepEqual(Object.keys(entry), Object.keys(one.body), 'same fields in the same order');
    assert.deepEqual(sansTime(entry), sansTime(one.body));
  }
  // The figures of the fakes: book top from the per-block cache, day figures from the readers.
  assert.deepEqual(sansTime(single.body), {
    marketId: markets[0].id, bestBid: 99, bestAsk: 101, markPrice: 100, oracleMarkUsd: 100, oracleAgeSec: 0,
    volume24h: 1000 * markets[0].id, trades24h: 7 * markets[0].id, high24h: 120, low24h: 90,
    openInterest: null, longAccounts: null, shortAccounts: null, change24h: 10,
  });
});

test('/api/v1/tickers answers the same list', () => {
  const { all, alias } = run();
  assert.equal(alias.status, 200);
  assert.deepEqual(alias.body.tickers.map(sansTime), all.body.tickers.map(sansTime));
});

test('"tickers" is not read as a market id', () => {
  const { all } = run();
  assert.ok(Array.isArray(all.body.tickers));
  assert.equal(all.body.marketId, undefined);
});

test('no database query per request: three reads per market, then none for the next requests', () => {
  const { queries, queriesAfterFirst, queriesAfterMany, markets } = run();
  const day = queries.filter((q) => q.kind !== 'other');
  for (const m of markets) {
    assert.deepEqual(day.filter((q) => q.marketId === m.id).map((q) => q.kind).sort(), ['dayChange', 'dayRange', 'dayVolume'], `market ${m.id}`);
  }
  assert.equal(day.length, markets.length * 3);
  // 2 single tickers and 11 more list requests after the first: not one more read.
  assert.equal(queries.slice(queriesAfterFirst).filter((q) => q.kind !== 'other').length, 0);
  assert.ok(queriesAfterMany >= queriesAfterFirst);
});

test('the same Cache-Control as the single ticker', () => {
  const { all, alias, single } = run();
  assert.equal(all.headers['cache-control'], single.headers['cache-control']);
  assert.equal(alias.headers['cache-control'], single.headers['cache-control']);
});
