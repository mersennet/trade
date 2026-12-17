// The Season 1 freeze (indexer/season1Freeze.js): the rule's pure parts.
// Run: node --test test/season1Freeze.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const f = require('../season1Freeze');

test('no freeze planned: nothing changes', async () => {
  for (const env of [{}, { SEASON1_FREEZE_HEIGHT: '' }, { SEASON1_FREEZE_HEIGHT: '0' }, { SEASON1_FREEZE_HEIGHT: ' ' }]) assert.equal(f.freezeHeight(env), 0);
  assert.equal(f.tradeFilterSql(0), '');
  const none = f.createFreeze({ height: 0, blockTimeMs: async () => { throw new Error('not asked'); } });
  assert.equal(await none.at(), null);
  assert.equal(await none.reached(), false);
  assert.equal(f.accrualEndMs(1000, null), 1000);
  assert.equal(f.sprintWeekCounts(5000, null), true);
});

test('the height comes from the environment; a typo stops the start instead of meaning "no freeze"', () => {
  assert.equal(f.freezeHeight({ SEASON1_FREEZE_HEIGHT: '5900400' }), 5_900_400);
  assert.equal(f.freezeHeight({ SEASON1_FREEZE_HEIGHT: ' 5900400 ' }), 5_900_400);
  for (const bad of ['5,900,400', '5900400.5', '-1', 'block 5900400', '0x5a0000']) assert.throws(() => f.freezeHeight({ SEASON1_FREEZE_HEIGHT: bad }), /must be a block number/);
});

test('trades after the freeze block are left out of every points query', () => {
  assert.equal(f.tradeFilterSql(5_900_400), ' AND trades.block_number <= 5900400');
  assert.equal(f.tradeFilterSql(5_900_400, 't.block_number'), ' AND t.block_number <= 5900400');
  assert.throws(() => f.tradeFilterSql(1.5), /whole number/);
  assert.throws(() => f.tradeFilterSql(5, 'block_number; DROP TABLE trades'), /bad column/);
});

test('the freeze time is the block\'s own, asked for until the chain has the block, then kept', async () => {
  let calls = 0; let time = null;
  const fr = f.createFreeze({ height: 100, blockTimeMs: async (h) => { calls += 1; assert.equal(h, 100); return time; } });
  assert.equal(await fr.at(), null);
  assert.equal(await fr.reached(), false);
  time = 1_800_000_000_000;
  assert.equal(await fr.at(), 1_800_000_000_000);
  assert.equal(await fr.reached(), true);
  const asked = calls;
  time = 5; // a later different answer is not taken
  assert.equal(await fr.at(), 1_800_000_000_000);
  assert.equal(calls, asked);
  // A node that fails is "not reached yet", not an error.
  const down = f.createFreeze({ height: 100, blockTimeMs: async () => { throw new Error('node down'); } });
  assert.equal(await down.at(), null);
});

test('vault days count up to the freeze, sprint weeks that end after it are not awarded', () => {
  const freezeAt = Date.UTC(2027, 0, 11, 12, 0, 0);
  assert.equal(f.accrualEndMs(freezeAt - 1000, freezeAt), freezeAt - 1000);
  assert.equal(f.accrualEndMs(freezeAt + 86_400_000, freezeAt), freezeAt);
  // The week of 4-10 Jan ends Mon 11 Jan 00:00 UTC, before the freeze: awarded.
  assert.equal(f.sprintWeekCounts(Date.UTC(2027, 0, 11), freezeAt), true);
  // The week of 11-17 Jan ends after it: not awarded.
  assert.equal(f.sprintWeekCounts(Date.UTC(2027, 0, 18), freezeAt), false);
});
