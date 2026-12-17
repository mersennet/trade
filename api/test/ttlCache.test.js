// services/ttlCache.js: one computation per key per ttl, shared while in flight,
// a bounded number of keys, and a failed load is not kept.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createTtlCache } = require('../src/services/ttlCache');

test('a value is computed once per ttl and again after it', async () => {
  let clock = 1_000;
  let loads = 0;
  const cache = createTtlCache({ ttlMs: 60_000, now: () => clock });
  const load = async () => { loads += 1; return loads; };
  assert.equal(await cache.get('a', load), 1);
  clock += 59_999;
  assert.equal(await cache.get('a', load), 1);
  clock += 1;
  assert.equal(await cache.get('a', load), 2);
  assert.equal(loads, 2);
});

test('callers that arrive during a load share it; keys are separate', async () => {
  let loads = 0;
  let release;
  const gate = new Promise((r) => { release = r; });
  const cache = createTtlCache({ ttlMs: 60_000 });
  const load = async () => { loads += 1; await gate; return 'v'; };
  const both = Promise.all([cache.get('a', load), cache.get('a', load), cache.get('b', load)]);
  release();
  assert.deepEqual(await both, ['v', 'v', 'v']);
  assert.equal(loads, 2);
});

test('a failed load is thrown to its callers and not kept', async () => {
  let loads = 0;
  const cache = createTtlCache({ ttlMs: 60_000 });
  await assert.rejects(cache.get('a', async () => { loads += 1; throw new Error('db down'); }), /db down/);
  assert.equal(await cache.get('a', async () => { loads += 1; return 'ok'; }), 'ok');
  assert.equal(loads, 2);
});

test('at most `max` keys: the one written longest ago goes first', async () => {
  const cache = createTtlCache({ ttlMs: 60_000, max: 3 });
  const loads = [];
  const load = (k) => async () => { loads.push(k); return k; };
  for (const k of ['a', 'b', 'c', 'd']) await cache.get(k, load(k));
  assert.equal(cache.size(), 3);
  await cache.get('b', load('b')); // still there
  await cache.get('a', load('a')); // was dropped: computed again
  assert.deepEqual(loads, ['a', 'b', 'c', 'd', 'a']);
});
