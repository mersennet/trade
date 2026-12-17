// The order status line's state machine (src/components/trade/orderStatus.ts),
// driven with fake events: sent, receipt with fills, receipt resting, receipt
// reverted, timeout, and the cases around them. No browser, no chain.
//
//   cd web && node --test test/orderStatus.test.mjs      (Node 22.18 or newer: it reads the .ts file directly)
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  reduceOrderStatus, describeOrderStatus, outcomeFromEvents, isSettled,
  plainRevertReason, plainNotSentReason, formatFillPrice, formatSeconds, shortHash,
} from '../src/components/trade/orderStatus.ts';

const HASH = '0x3af0ee18af24ee9b546f6fe9d3f44a7a2f52ccd65d376f1b3cc08ed126764f5c';
const ME = '0xed3ea595a645e53a21a27e1a6c0a0a269f28e2d1';
const VAULT = '0xe77f94c4bf7d6d2e2371afde440a0b9b8a567725';
const T0 = 1_000_000;

const run = (events, from = null) => events.reduce(reduceOrderStatus, from);
const rows = (s) => describeOrderStatus(s).map((r) => [r.key, r.tone, r.text, r.detail ?? null]);
const submit = (over = {}) => ({ type: 'submit', id: 1, path: 'oneClick', base: 'BTC', at: T0, ...over });
const sent = (over = {}) => ({ type: 'sent', id: 1, hash: HASH, at: T0 + 300, ...over });
const receipt = (over = {}) => ({ type: 'receipt', id: 1, status: 'success', block: 4962201, at: T0 + 1800, ...over });
const outcome = (o, over = {}) => ({ type: 'outcome', id: 1, outcome: o, ...over });

// The block's events as a node returns them (hex strings), for one order of ME on BTC (market 2).
const submitted = (over = {}) => ({ domain: 'mersennet_orders', kind: 'order_submitted', data: {
  owner: ME, market_id: '0x2', order_id: null, side: 'buy', price: '0xb932', size: '0x02', filled: '0x02', remaining: '0x0', tif: 'ioc', ...over } });
const trade = (price, size, over = {}) => ({ domain: 'mersennet_orders', kind: 'trade', data: {
  maker: VAULT, taker: ME, market_id: '0x2', side: 'buy', price: '0x' + price.toString(16), size: '0x' + size.toString(16), ...over } });
const order = (over = {}) => ({ owner: ME, marketId: 2, isBuy: true, price: '47410', size: '2', priceScale: 1, ...over });

test('submit: the line starts at "Sending" (one-click) or "Waiting for your wallet"', () => {
  const s = run([submit()]);
  assert.equal(s.step, 'sending');
  assert.deepEqual(rows(s), [
    ['sent', 'pending', 'Sending', null],
    ['block', 'idle', 'In a block', null],
    ['outcome', 'idle', 'Result', null],
  ]);
  assert.equal(rows(run([submit({ path: 'wallet' })]))[0][2], 'Waiting for your wallet');
  assert.equal(isSettled(s), false);
});

test('sent: the hash is accepted and shown short; the block is awaited', () => {
  const s = run([submit(), sent()]);
  assert.equal(s.step, 'sent');
  assert.equal(s.hash, HASH);
  assert.deepEqual(rows(s), [
    ['sent', 'ok', 'Sent', '0x3af0...4f5c'],
    ['block', 'pending', 'Waiting for a block', null],
    ['outcome', 'idle', 'Result', null],
  ]);
});

test('receipt, success: the block with separators and the time since the click', () => {
  const s = run([submit(), sent(), receipt()]);
  assert.equal(s.step, 'inBlock');
  assert.equal(s.confirmMs, 1800);
  assert.deepEqual(rows(s), [
    ['sent', 'ok', 'Sent', '0x3af0...4f5c'],
    ['block', 'ok', 'In block 4,962,201', '1.8 s'],
    ['outcome', 'pending', 'Reading the result', null],
  ]);
  assert.equal(describeOrderStatus(s)[1].detailTitle, 'From your click to the block');
});

test('wallet path: the same clock, and the tooltip says the wallet time is in it', () => {
  // 9 s in the wallet window, then 1.6 s to the block: 10.6 s since the click.
  const s = run([submit({ path: 'wallet' }), sent({ at: T0 + 9000 }), receipt({ at: T0 + 10600 })]);
  assert.equal(s.confirmMs, 10600);
  assert.equal(describeOrderStatus(s)[1].detail, '10.6 s');
  assert.equal(describeOrderStatus(s)[1].detailTitle, 'From your click to the block, with the time in your wallet');
});

test('receipt success with fills: "Filled 2 BTC at 47,410"', () => {
  const o = outcomeFromEvents([submitted(), trade(47410, 2)], order());
  assert.deepEqual(o, { kind: 'filled', filled: 2, avgPrice: 47410 });
  const s = run([submit(), sent(), receipt(), outcome(o)]);
  assert.equal(s.step, 'done');
  assert.deepEqual(rows(s)[2], ['outcome', 'ok', 'Filled 2 BTC at 47,410', null]);
  assert.equal(isSettled(s), true);
});

test('fills at two prices: the size-weighted average, in USD after the price scale', () => {
  // SOL-like market: chain price = USD x 100. 3 at 59.06 and 1 at 59.10.
  const events = [
    submitted({ market_id: '0x4', price: '0x1716', size: '0x04', filled: '0x04' }),
    trade(5906, 3, { market_id: '0x4' }), trade(5910, 1, { market_id: '0x4' }),
  ];
  const o = outcomeFromEvents(events, order({ marketId: 4, price: '5910', size: '4', priceScale: 100 }));
  assert.equal(o.kind, 'filled');
  assert.ok(Math.abs(o.avgPrice - 59.07) < 1e-9);
  assert.equal(describeOrderStatus(run([submit({ base: 'SOL' }), sent(), receipt(), outcome(o)]))[2].text, 'Filled 4 SOL at 59.07');
});

test('receipt success, resting: "Resting on the book"', () => {
  const o = outcomeFromEvents([submitted({ order_id: '0xcceddb', filled: '0x0', remaining: '0x02', tif: 'gtc' })], order());
  assert.deepEqual(o, { kind: 'resting' });
  assert.deepEqual(rows(run([submit(), sent(), receipt(), outcome(o)]))[2], ['outcome', 'ok', 'Resting on the book', null]);
});

test('partly filled: the rest rests (GTC) or was cancelled (IOC)', () => {
  const gtc = outcomeFromEvents([submitted({ size: '0x03', filled: '0x01', remaining: '0x02', tif: 'gtc' }), trade(47410, 1)], order({ size: '3' }));
  assert.deepEqual(gtc, { kind: 'partial', filled: 1, size: 3, avgPrice: 47410, resting: true });
  assert.equal(describeOrderStatus(run([submit(), sent(), receipt(), outcome(gtc)]))[2].text, 'Partly filled: 1 of 3 BTC at 47,410. The rest is on the book.');
  const ioc = outcomeFromEvents([submitted({ size: '0x03', filled: '0x01', remaining: '0x02', tif: 'ioc' }), trade(47410, 1)], order({ size: '3' }));
  assert.equal(ioc.resting, false);
  assert.equal(describeOrderStatus(run([submit(), sent(), receipt(), outcome(ioc)]))[2].text, 'Partly filled: 1 of 3 BTC at 47,410. The rest was cancelled.');
});

test('a market order that matched nothing: "Not filled", as a warning', () => {
  const o = outcomeFromEvents([submitted({ filled: '0x0', remaining: '0x02', tif: 'ioc' })], order());
  assert.deepEqual(o, { kind: 'unfilled' });
  assert.deepEqual(rows(run([submit(), sent(), receipt(), outcome(o)]))[2], ['outcome', 'warn', 'Not filled. Nothing on the book at this price.', null]);
});

test('the order is found among other accounts\' events; only its own fills count', () => {
  const other = '0x5d9463d13733ab2c715de9d25ba3b12f6eb2be06';
  const events = [
    submitted({ owner: other }), trade(47450, 2, { taker: other }),
    { domain: 'mersennet_orders', kind: 'order_cancelled', data: { owner: VAULT, market_id: '0x5', order_id: '0x1' } },
    submitted({ side: 'sell' }), trade(47400, 2, { side: 'sell' }), // my own sell in the same block: another order
    submitted(), trade(47410, 1), trade(47420, 1),
    submitted({ owner: other }), trade(47500, 2, { taker: other }),
  ];
  assert.deepEqual(outcomeFromEvents(events, order()), { kind: 'filled', filled: 2, avgPrice: 47415 });
});

test('an order event at another price still matches by owner, market, side and size', () => {
  const o = outcomeFromEvents([submitted({ price: '0xb93c' }), trade(47410, 2)], order());
  assert.deepEqual(o, { kind: 'filled', filled: 2, avgPrice: 47410 });
});

test('no order event in the block: null (the line then says "Confirmed")', () => {
  assert.equal(outcomeFromEvents([], order()), null);
  assert.equal(outcomeFromEvents(undefined, order()), null);
  assert.equal(outcomeFromEvents([submitted({ owner: VAULT })], order()), null);
  const s = run([submit(), sent(), receipt(), outcome({ kind: 'confirmed' })]);
  assert.deepEqual(rows(s)[2], ['outcome', 'ok', 'Confirmed. See Orders and Positions for the result.', null]);
});

test('fills that do not add up to the order\'s filled size: no price is shown', () => {
  const o = outcomeFromEvents([submitted(), trade(47410, 1)], order());
  assert.deepEqual(o, { kind: 'filled', filled: 2, avgPrice: null });
  assert.equal(describeOrderStatus(run([submit(), sent(), receipt(), outcome(o)]))[2].text, 'Filled 2 BTC');
});

test('receipt, reverted: the block is shown and the outcome is a refusal at once', () => {
  const s = run([submit(), sent(), receipt({ status: 'reverted' })]);
  assert.equal(s.step, 'done');
  assert.deepEqual(rows(s), [
    ['sent', 'ok', 'Sent', '0x3af0...4f5c'],
    ['block', 'ok', 'In block 4,962,201', '1.8 s'],
    ['outcome', 'bad', 'The order book refused this order. Nothing was placed.', null],
  ]);
  // The node's reason arrives a moment later and replaces the general sentence.
  const withReason = run([outcome({ kind: 'reverted', reason: 'insufficient collateral for initial margin' })], s);
  assert.equal(rows(withReason)[2][2], 'Not enough collateral for this order. Nothing was placed.');
  // A fill outcome cannot overwrite a revert.
  assert.equal(run([outcome({ kind: 'resting' })], s).outcome.kind, 'reverted');
});

test('revert reasons in plain words', () => {
  assert.equal(plainRevertReason('post-only order would cross the book'), 'Post only: this price would cross the book. Nothing was placed.');
  assert.equal(plainRevertReason("price is more than 10x away from the market's last trade"), 'The price is too far from the last trade. Nothing was placed.');
  assert.equal(plainRevertReason('unknown market'), 'This market is not listed on the chain. Nothing was placed.');
  assert.equal(plainRevertReason('order size below the lot.'), 'Refused: Order size below the lot. Nothing was placed.');
  assert.equal(plainRevertReason(null), 'The order book refused this order. Nothing was placed.');
});

test('timeout: no receipt in 20 s is said, with the hash kept for the explorer link', () => {
  const s = run([submit(), sent(), { type: 'timeout', id: 1 }]);
  assert.equal(s.step, 'timeout');
  assert.equal(isSettled(s), true);
  assert.deepEqual(rows(s), [
    ['sent', 'ok', 'Sent', '0x3af0...4f5c'],
    ['block', 'warn', 'No block after 20 s. Check the transaction.', null],
    ['outcome', 'idle', 'Result', null],
  ]);
  // The block arrives after all: the line carries on.
  const late = run([receipt({ at: T0 + 26_000 }), outcome({ kind: 'resting' })], s);
  assert.equal(late.step, 'done');
  assert.equal(rows(late)[1][2], 'In block 4,962,201');
  assert.equal(rows(late)[2][2], 'Resting on the book');
});

test('a timeout only ends a wait for the block', () => {
  assert.equal(run([submit(), { type: 'timeout', id: 1 }]).step, 'sending');
  assert.equal(run([submit(), sent(), receipt(), { type: 'timeout', id: 1 }]).step, 'inBlock');
});

test('refused before sending: "Not sent" and why, one row', () => {
  const s = run([submit({ path: 'wallet' }), { type: 'failed', id: 1, message: 'User rejected the request.' }]);
  assert.equal(s.step, 'notSent');
  assert.deepEqual(rows(s), [['sent', 'bad', 'Not sent. You declined the signature in your wallet.', null]]);
  const margin = run([submit(), { type: 'failed', id: 1, message: 'The order book refused this order: insufficient collateral for initial margin.' }]);
  assert.equal(rows(margin)[0][2], 'Not sent. The order book refused this order: insufficient collateral for initial margin.');
  assert.equal(plainNotSentReason('insufficient funds for intrinsic transaction cost'), 'Not enough MRSN for the network fee.');
});

test('an error after "sent" does not decide anything: the receipt does', () => {
  const s = run([submit(), sent(), { type: 'failed', id: 1, message: 'network changed' }]);
  assert.equal(s.step, 'sent');
});

test('the submit\'s own receipt works when the hash was never announced', () => {
  const s = run([submit(), receipt({ hash: HASH })]);
  assert.equal(s.step, 'inBlock');
  assert.equal(s.hash, HASH);
  assert.equal(s.confirmMs, 1800);
});

test('a second receipt (the line\'s poll and the submit both report it) changes nothing', () => {
  const once = run([submit(), sent(), receipt()]);
  assert.deepEqual(run([receipt({ at: T0 + 4000, block: 4962202 })], once), once);
  const done = run([outcome({ kind: 'resting' })], once);
  assert.deepEqual(run([receipt({ at: T0 + 4000 })], done), done);
});

test('events of an older order are ignored once a new order is on the line', () => {
  const second = run([submit(), sent(), submit({ id: 2, at: T0 + 5000 })]);
  assert.equal(second.id, 2);
  assert.equal(second.step, 'sending');
  assert.deepEqual(run([receipt(), outcome({ kind: 'resting' }), { type: 'timeout', id: 1 }, { type: 'failed', id: 1, message: 'x' }], second), second);
});

test('clear empties the line from any state; events with no line do nothing', () => {
  assert.equal(run([submit(), sent(), receipt(), { type: 'clear' }]), null);
  assert.equal(run([sent(), receipt(), outcome({ kind: 'resting' })]), null);
});

test('no em dash or en dash in any text the line can show', () => {
  const outcomes = [
    { kind: 'filled', filled: 2, avgPrice: 47410 }, { kind: 'resting' }, { kind: 'unfilled' }, { kind: 'confirmed' },
    { kind: 'partial', filled: 1, size: 3, avgPrice: 47410, resting: true }, { kind: 'partial', filled: 1, size: 3, avgPrice: null, resting: false },
    { kind: 'reverted', reason: null }, { kind: 'reverted', reason: 'insufficient collateral \u2014 for initial margin' }, { kind: 'reverted', reason: 'something \u2013 else' },
  ];
  const states = [
    run([submit()]), run([submit({ path: 'wallet' })]), run([submit(), sent()]), run([submit(), sent(), receipt()]),
    run([submit(), sent(), { type: 'timeout', id: 1 }]), run([submit(), { type: 'failed', id: 1, message: 'a \u2014 b' }]),
    ...outcomes.map((o) => run([submit(), sent(), receipt(), outcome(o)])),
  ];
  for (const s of states) for (const r of describeOrderStatus(s)) {
    assert.doesNotMatch(`${r.text} ${r.detail ?? ''} ${r.detailTitle ?? ''}`, /[\u2013\u2014]/);
  }
});

test('number formats', () => {
  assert.equal(formatFillPrice(47410), '47,410');
  assert.equal(formatFillPrice(1465.5), '1,465.5');
  assert.equal(formatFillPrice(59.06), '59.06');
  assert.equal(formatFillPrice(0.10024), '0.10024');
  assert.equal(formatSeconds(1849), '1.8 s');
  assert.equal(formatSeconds(-5), '0.0 s');
  assert.equal(shortHash(HASH), '0x3af0...4f5c');
});
