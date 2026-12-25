// The "Index" figure: outside prices by market id, Coinbase when Binance does not answer.
const test = require('node:test');
const assert = require('node:assert/strict');
const { readPrices } = require('../src/services/indexPrice');

test('one Binance request for every asset; bad prices are left out', async () => {
  const urls = [];
  const out = await readPrices(['BTC', 'ETH'], async (u) => { urls.push(u); return [{ symbol: 'BTCUSDT', price: '45075.94' }, { symbol: 'ETHUSDT', price: '0' }]; });
  assert.deepEqual(out, { BTC: 45075.94 });
  assert.equal(urls.length, 1);
  assert.match(decodeURIComponent(urls[0]), /symbols=\["BTCUSDT","ETHUSDT"\]/);
});
test('Coinbase is the second source: its rates are units per dollar', async () => {
  const out = await readPrices(['BTC', 'ARB'], async (u) => { if (u.includes('binance')) throw new Error('451'); return { data: { rates: { BTC: '0.00002', ARB: '10', ETH: '1' } } }; });
  assert.ok(Math.abs(out.BTC - 50000) < 1e-6);
  assert.equal(out.ARB, 0.1);
  assert.equal(out.ETH, undefined);
});
