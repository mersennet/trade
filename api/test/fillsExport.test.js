// GET /api/v1/trades/export/:address: the fills of an address as CSV. No fee
// column (the testnet charges none and the trades table holds none) and no
// cash-flow column; side and role are the address's own.
const test = require('node:test');
const assert = require('node:assert/strict');
const chain = require('../src/services/chain');
const { fillsCsv, FILLS_CSV_HEADER } = require('../src/routes/trades');

const ME = '0xed3ea595a645e53a21a27e1a6c0a0a269f28e2d1';
const OTHER = '0xe77f94c4bf7d6d2e2371afde440a0b9b8a567725';
const row = (over) => ({
  block_number: '4962244', block_timestamp: new Date('2026-12-10T18:51:50.000Z'), market_id: 2,
  taker: OTHER, side: 'buy', price: '47410', size: '2', ...over,
});
const cells = (csv, line = 1) => csv.split('\n')[line].split(',');

test('the header: date, market, side, price, size, notional, role, block', () => {
  assert.equal(FILLS_CSV_HEADER, 'Date,Market,Side,Price,Size,Notional,Role,Block');
  assert.equal(fillsCsv(ME, []), FILLS_CSV_HEADER);
});

test('no fee and no cash-flow column', () => {
  const csv = fillsCsv(ME, [row()]);
  assert.doesNotMatch(csv.split('\n')[0], /fee|cash/i);
  assert.equal(cells(csv, 0).length, 8);
  assert.equal(cells(csv).length, 8, 'a row has as many cells as the header');
});

test('a taker fill: the stored side, role taker, notional = price x size, the block', () => {
  const scale = chain.priceScaleOf(2);
  const csv = fillsCsv(ME, [row({ taker: ME, side: 'sell', price: String(47410 * scale), size: '2' })]);
  const symbol = chain.MARKETS.find((m) => m.id === 2)?.symbol || 'Market #2';
  assert.deepEqual(cells(csv), ['2026-12-10T18:51:50.000Z', symbol, 'sell', '47410', '2', '94820', 'taker', '4962244']);
});

test('a maker fill: the opposite of the taker\'s side, role maker', () => {
  const bought = cells(fillsCsv(ME, [row({ taker: OTHER, side: 'buy' })]));
  assert.deepEqual([bought[2], bought[6]], ['sell', 'maker']);
  const sold = cells(fillsCsv(ME, [row({ taker: OTHER, side: 'sell' })]));
  assert.deepEqual([sold[2], sold[6]], ['buy', 'maker']);
});

test('the address is matched without regard to case; a self-fill counts as the taker', () => {
  assert.equal(cells(fillsCsv(ME.toUpperCase().replace('0X', '0x'), [row({ taker: ME, side: 'buy' })]))[6], 'taker');
  assert.equal(cells(fillsCsv(ME, [row({ taker: ME.toUpperCase().replace('0X', '0x'), side: 'buy' })]))[6], 'taker');
});

test('notional carries no float noise; an unknown market keeps its id', () => {
  // 59.06 x 3 = 177.17999999999998 in floating point.
  const csv = fillsCsv(ME, [row({ market_id: 987654, taker: ME, price: '59.06', size: '3' })]);
  assert.deepEqual(cells(csv).slice(1, 6), ['Market #987654', 'buy', '59.06', '3', '177.18']);
});

test('one line per fill, in the order given (the query sorts newest first)', () => {
  const csv = fillsCsv(ME, [row({ block_number: '10' }), row({ block_number: '9' }), row({ block_number: '8' })]);
  assert.deepEqual(csv.split('\n').slice(1).map((l) => l.split(',')[7]), ['10', '9', '8']);
});
