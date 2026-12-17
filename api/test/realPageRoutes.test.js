// The routes behind the three pages that left preview: /account/:address/analytics,
// /whales/activity, /whales/today, /competitions and /competitions/sprint. Over
// HTTP with an empty database: parameters are checked before any query, an
// empty answer has the full shape, and the simulated routes they replace
// (whale alerts, joining a seeded competition) are gone.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const express = require('express');
global.fetch = async () => { throw new Error('offline (test)'); };
const pool = require('../src/db/pool');
const queries = [];
pool.query = async (sql, params) => { queries.push({ sql: String(sql), params }); return { rows: [], rowCount: 0 }; };

const ME = '0xed3ea595a645e53a21a27e1a6c0a0a269f28e2d1';
let server;
let port;

function request(method, url, body) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: url, method, headers: body ? { 'Content-Type': 'application/json' } : {} }, (res) => {
      let text = '';
      res.on('data', (c) => { text += c; });
      res.on('end', () => { let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ } resolve({ status: res.statusCode, headers: res.headers, json }); });
    });
    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}
const get = (url) => request('GET', url);

test.before(async () => {
  const app = express();
  app.use(express.json());
  app.use('/api/v1/account', require('../src/routes/account'));
  app.use('/api/v1/whales', require('../src/routes/whales'));
  app.use('/api/v1/competitions', require('../src/routes/competitions'));
  app.use('/api/v1/points', require('../src/routes/points'));
  app.use('/api/v1', (_req, res) => res.status(404).json({ error: 'Not found' }));
  server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  port = server.address().port;
});
test.after(async () => { await new Promise((r) => server.close(r)); });

test('analytics: a wallet without fills gets the whole shape, cached for a minute', async () => {
  const r = await get(`/api/v1/account/${ME}/analytics?range=7d`);
  assert.equal(r.status, 200);
  assert.equal(r.headers['cache-control'], 'public, max-age=60');
  assert.deepEqual(Object.keys(r.json).sort(), ['address', 'busiestHour', 'byDay', 'byHour', 'byMarket', 'fees', 'mostTraded', 'range', 'since', 'totals', 'until']);
  assert.equal(r.json.address, ME);
  assert.equal(r.json.range, '7d');
  assert.equal(r.json.totals.fills, 0);
  assert.equal(r.json.byHour.length, 24);
  assert.equal(r.json.byDay.length, 8);
  assert.deepEqual(r.json.fees, { charged: false, paid: 0 });
  const q = queries.filter((x) => /GROUPING SETS/.test(x.sql));
  assert.equal(q.length, 1);
  assert.equal(q[0].params[0], ME);
});

test('analytics: asked again within the minute, the database is not', async () => {
  const before = queries.length;
  await get(`/api/v1/account/${ME}/analytics?range=7d`);
  await get(`/api/v1/account/${ME.toUpperCase().replace('0X', '0x')}/analytics?range=7d`);
  assert.equal(queries.length, before);
  await get(`/api/v1/account/${ME}/analytics?range=all`);
  assert.equal(queries.length, before + 1);
  assert.equal(queries[queries.length - 1].params[1], '-infinity');
});

test('analytics: a bad address or range is refused before any query', async () => {
  const before = queries.length;
  assert.equal((await get('/api/v1/account/0x123/analytics')).status, 400);
  const r = await get(`/api/v1/account/${ME}/analytics?range=1y`);
  assert.equal(r.status, 400);
  assert.match(r.json.detail, /range must be one of/);
  assert.equal(queries.length, before);
});

test('large trades: the feed answers with the minimum of every market; a bad filter is refused', async () => {
  const r = await get('/api/v1/whales/activity');
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.trades, []);
  assert.ok(r.json.thresholds.length >= 5);
  for (const t of r.json.thresholds) assert.ok(t.marketId && t.symbol && t.minUsd >= 1000, JSON.stringify(t));
  assert.deepEqual(r.json.filter, { market: null, minUsd: null, hours: 24, limit: 100 });
  for (const bad of ['?min=5', '?market=999', '?hours=1000', '?limit=0']) {
    const b = await get(`/api/v1/whales/activity${bad}`);
    assert.equal(b.status, 400, bad);
    assert.ok(b.json.detail, bad);
  }
  const one = await get('/api/v1/whales/activity?market=2&min=50000&hours=48&limit=10');
  assert.deepEqual(one.json.filter, { market: 2, minUsd: 50000, hours: 48, limit: 10 });
  const sent = queries.filter((x) => /unnest\(\$1::int\[\], \$2::numeric\[\]\)/.test(x.sql)).pop();
  assert.deepEqual(sent.params.slice(0, 2), [[2], [50000]]);
  assert.equal(sent.params[3], 10);
});

test('large trades: the last 24 hours', async () => {
  const r = await get('/api/v1/whales/today');
  assert.equal(r.status, 200);
  assert.deepEqual([r.json.largest, r.json.traders, r.json.hours], [[], [], 24]);
});

test('the whale alert routes and the old wallet list are gone', async () => {
  assert.equal((await get('/api/v1/whales/wallets')).status, 404);
  assert.equal((await get(`/api/v1/whales/alerts/${ME}`)).status, 404);
  assert.equal((await request('POST', '/api/v1/whales/alerts', { address: ME, threshold: 100000 })).status, 404);
  assert.ok(!queries.some((x) => /whale_alerts/.test(x.sql)));
});

test('competitions: the list is the weekly sprint, built from the code and not from the seeded table', async () => {
  const r = await get('/api/v1/competitions');
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.competitions.map((c) => [c.id, c.status, c.prizes.join('/'), c.prizeUnit]), [['weekly-sprint', 'active', '3000/2000/1000', 'points']]);
  assert.ok(!queries.some((x) => /FROM competitions|competition_entries/.test(x.sql)));
});

test('competitions: the sprint page data, with and without a viewer', async () => {
  const r = await get('/api/v1/competitions/sprint');
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.prizes, [3000, 2000, 1000]);
  assert.equal(r.json.viewer, null);
  assert.deepEqual(r.json.standings, []);
  assert.equal(r.json.resultBoard.prize, null);
  assert.equal(r.json.resultBoard.minVolume, 10000);
  assert.equal(new Date(r.json.awardAt) - new Date(r.json.weekStart), 7 * 86_400_000);
  assert.equal(new Date(r.json.weekStart).getUTCDay(), 1, 'the week starts on a Monday');
  const v = await get(`/api/v1/competitions/sprint?address=${ME}`);
  assert.deepEqual(v.json.viewer.volume, { address: ME, rank: null, volume: 0, trades: 0, prize: null, behindPrize: null, aheadOfNext: null });
  assert.equal(v.json.viewer.result.volumeNeeded, 10000);
  assert.equal((await get('/api/v1/competitions/sprint?address=0xnope')).status, 400);
});

test('joining and the seeded competitions\' detail route are gone', async () => {
  assert.equal((await get('/api/v1/competitions/1')).status, 404);
  assert.equal((await request('POST', '/api/v1/competitions/1/join', { address: ME })).status, 404);
});

test('/points/sprint keeps its shape: the top ten, the prizes, last week\'s winners', async () => {
  const r = await get('/api/v1/points/sprint');
  assert.equal(r.status, 200);
  assert.deepEqual(Object.keys(r.json).sort(), ['awardAt', 'lastWinners', 'prizes', 'seasonEnded', 'standings', 'weekStart']);
  assert.equal(r.json.seasonEnded, null, 'no Season 1 freeze is set: the season is on');
  assert.deepEqual(r.json.prizes, [3000, 2000, 1000]);
});
