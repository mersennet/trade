// Order history rows for the terminal: human prices, the market's symbol, and
// an `open` order the chain no longer lists shown as closed.
const test = require('node:test');
const assert = require('node:assert/strict');
const chain = require('../src/services/chain');
const { historyRows } = require('../src/routes/orders');

const row = (over) => ({
  order_id: '1000140', block_number: '140', market_id: 1, side: 'sell', price: '11500', size: '3', filled: '0',
  status: 'open', tif: 'gtc', created_at: new Date(0), updated_at: new Date(0), ...over,
});

test('rows carry the market symbol and a human price', () => {
  const [r] = historyRows([row({ market_id: 2, price: '98000' })], new Set(['1000140']));
  const m = chain.MARKETS.find((x) => x.id === 2);
  assert.equal(r.market, m ? m.symbol : 'Market #2');
  assert.equal(r.price, chain.toHumanPrice(2, '98000'));
  assert.equal(r.block_number, 140);
  assert.equal(r.size, 3);
  assert.equal(r.status, 'open', 'still among the open orders');
});

test('an open order the chain no longer lists is closed; others keep their status', () => {
  const rows = historyRows([
    row({ order_id: '1' }), row({ order_id: '2' }), row({ order_id: '3', status: 'cancelled' }), row({ order_id: '4', status: 'filled' }),
  ], new Set(['2']));
  assert.deepEqual(rows.map((r) => r.status), ['closed', 'open', 'cancelled', 'filled']);
});

test('when the chain cannot say, open stays open', () => {
  assert.equal(historyRows([row()], null)[0].status, 'open');
});
