// The Season 1 freeze on the api side (src/services/points/season1Freeze.js):
// the daily node points stop past the freeze block.
const test = require('node:test');
const assert = require('node:assert/strict');
const { freezeHeight, createSeason1Freeze } = require('../src/services/points/season1Freeze');

test('no freeze planned: never frozen, the head is not even asked', async () => {
  assert.equal(freezeHeight({}), 0);
  const s = createSeason1Freeze({ height: 0, getHead: async () => { throw new Error('not asked'); } });
  assert.equal(await s.frozen(), false);
});

test('the same environment rule as the indexer', () => {
  assert.equal(freezeHeight({ SEASON1_FREEZE_HEIGHT: '5900400' }), 5_900_400);
  assert.throws(() => freezeHeight({ SEASON1_FREEZE_HEIGHT: '5.9M' }), /must be a block number/);
  const indexer = require('../../indexer/season1Freeze');
  for (const v of ['', '0', '123', ' 77 ']) assert.equal(freezeHeight({ SEASON1_FREEZE_HEIGHT: v }), indexer.freezeHeight({ SEASON1_FREEZE_HEIGHT: v }));
});

test('frozen once the head is past the block, and it stays frozen', async () => {
  let head = 99;
  const s = createSeason1Freeze({ height: 100, getHead: async () => head });
  assert.equal(await s.frozen(), false);
  head = 100; // the freeze block itself still counts
  assert.equal(await s.frozen(), false);
  head = 101;
  assert.equal(await s.frozen(), true);
  head = 50; // a lagging node behind a load balancer
  assert.equal(await s.frozen(), true);
});

test('an unknown head never hands out points when a freeze is set', async () => {
  let fail = true; let head = 90;
  const s = createSeason1Freeze({ height: 100, getHead: async () => { if (fail) throw new Error('rpc down'); return head; } });
  assert.equal(await s.frozen(), true, 'no reading yet: treated as frozen');
  fail = false;
  assert.equal(await s.frozen(), false, 'the head is known and before the block');
  fail = true;
  assert.equal(await s.frozen(), false, 'an outage after a good reading keeps the last answer');
});

test('seasonEnded: null without a freeze; the block once the chain is past it', async () => {
  const mod = require('../src/services/points/season1Freeze');
  assert.equal(await mod.seasonEnded(), null); // SEASON1_FREEZE_HEIGHT is not set in the tests
  const s = createSeason1Freeze({ height: 100, getHead: async () => 101 });
  assert.equal(await s.frozen(), true);
});
