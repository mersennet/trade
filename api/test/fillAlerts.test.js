// The Telegram line for filled limit orders, and deposit steps on the result chart.
const test = require('node:test');
const assert = require('node:assert/strict');
const { fillLines } = require('../src/services/alerts');
const { flowsOf } = require('../src/services/accountResults');

test('the maker bought what the taker sold, at the average price in dollars, largest first', () => {
  const markets = { 1: { base: 'MRSN', priceScale: 100 }, 2: { base: 'BTC', priceScale: 1 } };
  const lines = fillLines([
    { market_id: 1, taker_side: 'buy', size: '10', notional: String(11495 * 10), fills: '1' },
    { market_id: 2, taker_side: 'sell', size: '3', notional: String(45000 + 45010 * 2), fills: '2' },
  ], (id) => markets[id]);
  assert.deepEqual(lines, ['Bought <b>3 BTC</b> at 45,006.6667 (2 fills)', 'Sold <b>10 MRSN</b> at 114.95']);
});

test('deposits and withdrawals are steps between snapshots; rounding is not one', () => {
  const row = (h, deposited, withdrawn) => ({ taken_at: new Date(Date.UTC(2026, 11, 17, h)), deposited, withdrawn });
  assert.deepEqual(flowsOf([row(1, 100, 0), row(2, 100.4, 0), row(3, 600, 0), row(4, 600, 250)]),
    [{ time: '2026-12-17T03:00:00.000Z', amount: 499.6 }, { time: '2026-12-17T04:00:00.000Z', amount: -250 }]);
  assert.deepEqual(flowsOf([]), []);
});
