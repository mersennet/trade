// Stale-while-revalidate cache (services/swrCache.js): the first read waits, a fresh value is
// reused, a stale one is returned at once while one background load replaces it, failures keep
// the old value.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createSwrCache } = require('../src/services/swrCache');

function clock(t = 0) { const c = () => c.t; c.t = t; return c; }
const tick = () => new Promise((r) => setImmediate(r));

test('first read waits for the load; a fresh value is reused without loading again', async () => {
  const now = clock(1000); let loads = 0;
  const c = createSwrCache({ ttlMs: 30_000, now, load: async (k) => { loads++; return `v${k}-${loads}`; } });
  assert.equal(await c.get(1), 'v1-1');
  now.t += 10_000;
  assert.equal(await c.get(1), 'v1-1');
  assert.equal(loads, 1);
});

test('a stale value comes back at once and one background load replaces it', async () => {
  const now = clock(0); let loads = 0; let release;
  const c = createSwrCache({ ttlMs: 30_000, now, load: () => { loads++; return loads === 1 ? 'old' : new Promise((r) => { release = () => r('new'); }); } });
  await c.get('m');
  now.t += 31_000;
  assert.equal(await c.get('m'), 'old');
  assert.equal(await c.get('m'), 'old');
  assert.equal(loads, 2, 'one background load, not one per read');
  release(); await tick(); await tick();
  assert.equal(await c.get('m'), 'new');
});

test('a failed load keeps the old value, or gives the fallback when there is none', async () => {
  const now = clock(0); let fail = false;
  const c = createSwrCache({ ttlMs: 1000, now, fallback: { oi: 0 }, load: async () => { if (fail) throw new Error('db down'); return { oi: 7 }; } });
  assert.deepEqual(await c.get(1), { oi: 7 });
  fail = true; now.t += 2000;
  assert.deepEqual(await c.get(1), { oi: 7 });
  await tick(); await tick();
  assert.deepEqual(await c.get(1), { oi: 7 });
  assert.deepEqual(await c.get(2), { oi: 0 });
});

test('extra arguments reach the loader (e.g. the mark price for open interest)', async () => {
  const c = createSwrCache({ ttlMs: 1000, load: async (k, mark) => k * mark });
  assert.equal(await c.get(3, 10), 30);
});
