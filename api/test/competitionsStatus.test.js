// Competition status (routes/competitions.js statusAt): derived from the dates, never the stale
// stored value, so an ended competition is never shown as active.
const test = require('node:test');
const assert = require('node:assert/strict');
const { statusAt } = require('../src/routes/competitions');

const now = Date.parse('2026-12-06T12:00:00Z');
const row = (start, end, status = 'active') => ({ start_at: start, end_at: end, status });

test('ended, upcoming and running competitions', () => {
  assert.equal(statusAt(row('2026-06-10T00:00:00Z', '2026-07-10T00:00:00Z'), now), 'ended');
  assert.equal(statusAt(row('2027-01-20T00:00:00Z', '2027-01-27T00:00:00Z', 'active'), now), 'upcoming');
  assert.equal(statusAt(row('2026-12-01T00:00:00Z', '2026-12-31T00:00:00Z', 'upcoming'), now), 'active');
});

test('a cancelled competition stays cancelled while its window is open; no end date means open', () => {
  assert.equal(statusAt(row('2026-12-01T00:00:00Z', '2026-12-31T00:00:00Z', 'cancelled'), now), 'cancelled');
  assert.equal(statusAt(row('2026-12-01T00:00:00Z', null), now), 'active');
});
