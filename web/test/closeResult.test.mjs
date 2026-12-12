// What a closing order made (src/components/trade/closeResult.ts): the share offer names the
// result of the fill itself, not the last mark-price figure.
// Run in web/: node --test test/closeResult.test.mjs   (Node 22.18 or later reads the .ts file directly)
import test from 'node:test';
import assert from 'node:assert/strict';
import { closeResult, SHARE_MIN_PNL } from '../src/components/trade/closeResult.ts';

const long = (over = {}) => ({ isLong: true, entry: 1459, sizeBefore: 1, pnl: 101, mark: 1560, fill: null, ...over });

test('nothing has closed yet: no result', () => {
  assert.equal(closeResult(long(), 1), null);
  assert.equal(closeResult(long(), 2), null);
  assert.equal(closeResult(long({ sizeBefore: 0 }), 0), null);
});

test('a long sold into the bid: the fill price counts, not the mark (the case seen on the devnet: +100, shown +101)', () => {
  const r = closeResult(long({ fill: { price: 1559, size: 1 } }), 0);
  assert.deepEqual(r, { pnl: 100, exit: 1559, exact: true });
});

test('a short bought back at the ask', () => {
  const r = closeResult({ isLong: false, entry: 100, sizeBefore: 4, pnl: 8, mark: 98, fill: { price: 98.5, size: 4 } }, 0);
  assert.deepEqual(r, { pnl: 6, exit: 98.5, exact: true });
});

test('a mark-price profit that the fill turned into a loss gets no offer', () => {
  // Shown +0.50 at the mid; the bid was 2 below the entry.
  const r = closeResult(long({ entry: 100, pnl: 0.5, mark: 100.5, fill: { price: 98, size: 1 } }), 0);
  assert.equal(r.pnl, -2);
  assert.ok(r.pnl < SHARE_MIN_PNL);
});

test('a partial close counts the part that closed', () => {
  const w = { isLong: true, entry: 10, sizeBefore: 10, pnl: 20, mark: 12, fill: { price: 12, size: 4 } };
  assert.deepEqual(closeResult(w, 6), { pnl: 8, exit: 12, exact: true });
  // The position shrank by more than this order filled (another order): only the fill counts.
  assert.deepEqual(closeResult(w, 2), { pnl: 8, exit: 12, exact: true });
});

test('the fill could not be read: the last shown figure, scaled to the part closed', () => {
  assert.deepEqual(closeResult(long(), 0), { pnl: 101, exit: 1560, exact: false });
  assert.deepEqual(closeResult({ isLong: true, entry: 10, sizeBefore: 10, pnl: 20, mark: 12, fill: null }, 5), { pnl: 10, exit: 12, exact: false });
  assert.equal(closeResult(long({ fill: { price: 0, size: 1 } }), 0).exact, false);
});
