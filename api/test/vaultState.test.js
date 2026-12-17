// GET /vault/state: the plain 7-day and 30-day returns are served as indexed;
// a yearly rate only once the vault has 90 days of history, and then scaled
// simply (a compounded 9% week read as 9,000%).
const test = require('node:test');
const assert = require('node:assert/strict');
const { vaultPerformance, APY_MIN_HISTORY_DAYS } = require('../src/routes/vault');

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 10);
// The row as the indexer writes it today: returns plus compounded yearly rates.
const row = { return_7d: '9.674985', return_30d: '26.390379', apy_7d: '12240.251203', apy_30d: '1627.907650' };

test('a young vault: returns as indexed, both yearly rates null (keys kept)', () => {
  const p = vaultPerformance(row, new Date(NOW - 80 * DAY), NOW);
  assert.deepEqual(p, { apy7d: null, apy30d: null, return7d: 9.674985, return30d: 26.390379 });
  assert.deepEqual(Object.keys(p).sort(), ['apy30d', 'apy7d', 'return30d', 'return7d']);
});

test('no deposit on record, or an unreadable time: no yearly rate', () => {
  assert.equal(vaultPerformance(row, null, NOW).apy7d, null);
  assert.equal(vaultPerformance(row, 'not a date', NOW).apy30d, null);
  assert.deepEqual(vaultPerformance(null, null, NOW), { apy7d: null, apy30d: null, return7d: 0, return30d: 0 });
});

test('from 90 days of history: the return scaled to a year, not compounded', () => {
  assert.equal(APY_MIN_HISTORY_DAYS, 90);
  assert.equal(vaultPerformance(row, new Date(NOW - 90 * DAY + 1000), NOW).apy7d, null, 'one second short');
  const p = vaultPerformance(row, new Date(NOW - 90 * DAY), NOW);
  assert.equal(p.apy7d, Math.round(9.674985 * (365 / 7) * 1e6) / 1e6);
  assert.equal(p.apy30d, Math.round(26.390379 * (365 / 30) * 1e6) / 1e6);
  assert.ok(p.apy7d < 600, 'nowhere near the compounded 12,240%');
  assert.equal(p.return7d, 9.674985);
  // The stored compounded columns are never served.
  assert.ok(!Object.values(p).includes(12240.251203));
});

test('a negative or missing return', () => {
  const p = vaultPerformance({ return_7d: '-2.5', return_30d: null }, new Date(NOW - 200 * DAY), NOW);
  assert.equal(p.apy7d, Math.round(-2.5 * (365 / 7) * 1e6) / 1e6);
  assert.equal(p.return30d, 0);
  assert.equal(p.apy30d, 0);
});
