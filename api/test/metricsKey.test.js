const test = require('node:test');
const assert = require('node:assert');
const express = require('express');
const { requireMetricsKey, routeName, metricsMiddleware, getMetrics } = require('../src/middleware/metrics');

async function status(headers) {
  const app = express();
  app.get('/m', requireMetricsKey, (_q, r) => r.json({ ok: true }));
  const s = await new Promise((r) => { const x = app.listen(0, '127.0.0.1', () => r(x)); });
  try { return (await fetch(`http://127.0.0.1:${s.address().port}/m`, { headers })).status; } finally { s.close(); }
}

test('metrics need the key, and without a configured key nobody gets in', async () => {
  delete process.env.METRICS_KEY;
  assert.equal(await status({}), 401);
  assert.equal(await status({ 'X-Metrics-Key': '' }), 401);
  assert.equal(await status({ 'X-Metrics-Key': 'undefined' }), 401);
  process.env.METRICS_KEY = 'k1';
  assert.equal(await status({}), 401);
  assert.equal(await status({ 'X-Metrics-Key': 'k2' }), 401);
  assert.equal(await status({ 'X-Metrics-Key': 'k1' }), 200);
  delete process.env.METRICS_KEY;
});

test('the key is compared in constant time, over digests of equal length', async () => {
  const crypto = require('crypto');
  const real = crypto.timingSafeEqual;
  const seen = [];
  crypto.timingSafeEqual = (a, b) => { seen.push([a.length, b.length]); return real(a, b); };
  try {
    process.env.METRICS_KEY = 'k1';
    assert.equal(await status({ 'X-Metrics-Key': 'k1-but-longer' }), 401);
    assert.equal(await status({ 'X-Metrics-Key': 'k' }), 401);
    assert.equal(await status({ 'X-Metrics-Key': 'k1' }), 200);
    assert.deepEqual(seen, [[32, 32], [32, 32], [32, 32]]);
  } finally {
    crypto.timingSafeEqual = real;
    delete process.env.METRICS_KEY;
  }
});

test('route names carry no address, hash or id, and the table stays bounded', () => {
  const a = '0x' + 'Ab'.repeat(20);
  assert.equal(routeName(`/api/v1/positions/${a}`), '/api/v1/positions/:address');
  assert.equal(routeName(`/api/v1/tx/0x${'1f'.repeat(32)}/x`), '/api/v1/tx/:hash/x');
  assert.equal(routeName('/api/v1/markets/2/orderbook'), '/api/v1/markets/:id/orderbook');
  for (let i = 0; i < 2000; i++) metricsMiddleware({ path: `/made-up-${i}x` }, { on() {} }, () => {});
  assert.ok(getMetrics().top_routes.length <= 10);
});
