// Anyone can create a market on the chain, under any name. Lists and totals show only the
// listed ids; a wallet's own positions, orders and price scales cover every active market.
const test = require('node:test');
const assert = require('node:assert/strict');
const row = (id, symbol, priceScale = 1, status = 'active') => ({ id, symbol, priceScale, status, tickSize: '0x1', lotSize: '0x1' });
let live = [];
global.fetch = async (_url, opts) => {
  const { id, method } = JSON.parse(opts.body);
  return { ok: true, status: 200, json: async () => ({ jsonrpc: '2.0', id, result: method === 'mersennet_orders_getMarkets' ? live : null }) };
};
const chain = require('../src/services/chain');

test('a market somebody created is not listed, but its holder still sees it', async () => {
  live = [row(1, 'MRSN', 100), row(2, 'BTC'), row(3, 'ETH'), row(4, 'SOL', 100), row(5, 'ARB', 10000), row(6, 'E2E150'), row(8, 'ANYNAME', 1000), row(9, 'CLOSED', 1, 'delisted')];
  await chain.refreshMarkets();
  assert.deepEqual(chain.MARKETS.map((m) => m.id), [1, 2, 3, 4, 5]);
  assert.deepEqual(chain.ALL_MARKETS.map((m) => m.id), [1, 2, 3, 4, 5, 6, 8]);
  assert.equal(chain.toHumanPrice(8, 5000), 5, 'its price scale is known');
  assert.match(chain.priceScaleSql('market_id'), /WHEN 8 THEN 1000/);
});

test('an answer without our markets keeps the previous list', async () => {
  live = [row(8, 'ANYNAME')];
  await chain.refreshMarkets();
  assert.equal(chain.MARKETS.length, 5);
});
