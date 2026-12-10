// Network totals for /stats and /staking/state (services/networkTotals.js): real values in MRSN,
// null when a source is missing (these fields were fixed zeros before).
const test = require('node:test');
const assert = require('node:assert/strict');
const { networkTotalsFrom } = require('../src/services/networkTotals');

const mrsn = (n) => '0x' + (BigInt(n) * 10n ** 18n).toString(16);
const vset = { validators: [
  { status: 'active', selfStake: mrsn(1000000), delegated: mrsn(3381) },
  { status: 'active', selfStake: mrsn(1556000), delegated: mrsn(394234) },
  { status: 'jailed', selfStake: mrsn(700000), delegated: mrsn(22754) },
] };

test('totals come from the vault row, the validator set and the protocol state', () => {
  const t = networkTotalsFrom({ total_tvl: '14135923.38' }, vset, { insuranceFund: '0x07b1e7' }, (u) => Number(BigInt(u)));
  assert.equal(t.vaultTvl, 14135923.38);
  assert.equal(t.totalStaked, 1000000 + 3381 + 1556000 + 394234 + 700000 + 22754);
  assert.equal(t.delegated, 3381 + 394234 + 22754);
  assert.equal(t.validators, 3);
  assert.equal(t.activeValidators, 2);
  assert.equal(t.insuranceFund, 504295);
});

test('a missing source gives null, never 0', () => {
  assert.deepEqual(networkTotalsFrom(null, null, null, Number), { vaultTvl: null, totalStaked: null, validators: null, activeValidators: null, delegated: null, insuranceFund: null });
});
