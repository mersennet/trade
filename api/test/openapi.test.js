// api/src/openapi.json, served at GET /api/v1/openapi.json: the published
// description of the public read endpoints. It must parse, hang together, and
// describe only routes this API has (checked against the route table that
// server.js mounts; test/support/apiProbe.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const express = require('express');
const openapiRouter = require('../src/routes/openapi');
const { runProbe } = require('./support/apiProbe');

const text = fs.readFileSync(openapiRouter.SPEC_PATH, 'utf8');
const spec = JSON.parse(text);
const METHODS = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'];
const operations = Object.entries(spec.paths).flatMap(([p, item]) => METHODS.filter((m) => item[m]).map((m) => ({ path: p, method: m, op: item[m] })));
const resolve = (ref) => ref.replace(/^#\//, '').split('/').reduce((node, key) => node && node[key], spec);
function walk(node, visit, trail = '#') {
  if (Array.isArray(node)) return node.forEach((v, i) => walk(v, visit, `${trail}/${i}`));
  if (node && typeof node === 'object') {
    visit(node, trail);
    for (const [k, v] of Object.entries(node)) walk(v, visit, `${trail}/${k}`);
  }
}

test('the file is OpenAPI 3.1 for the public API base', () => {
  assert.match(spec.openapi, /^3\.1\.\d+$/);
  assert.ok(spec.info.title && spec.info.version && spec.info.description);
  assert.equal(spec.servers[0].url, 'https://trade.mersennet.com/api/v1');
});

test('it covers what an integrator reads', () => {
  for (const p of [
    '/markets', '/markets/{marketId}/orderbook', '/markets/{marketId}/ticker', '/markets/tickers', '/tickers',
    '/candles/{market}', '/trades/{marketId}', '/trades/user/{address}', '/leaderboard', '/stats', '/protocol',
    '/account/{address}/summary', '/account/{address}/history', '/points/{address}', '/vault/state', '/openapi.json',
  ]) assert.ok(spec.paths[p] && spec.paths[p].get, `GET ${p} is described`);
});

test('only read endpoints, each with an id, a summary and a 200 answer', () => {
  const ids = new Set();
  for (const { path: p, method, op } of operations) {
    assert.equal(method, 'get', `${method} ${p}`);
    assert.ok(op.operationId && !ids.has(op.operationId), `${p}: a unique operationId`);
    ids.add(op.operationId);
    assert.ok(op.summary && op.description, `${p}: summary and description`);
    assert.ok(op.responses['200'], `${p}: a 200 response`);
  }
  assert.equal(ids.size, Object.keys(spec.paths).length);
});

test('every $ref points at something in the file', () => {
  let refs = 0;
  walk(spec, (node, trail) => {
    if (typeof node.$ref !== 'string') return;
    refs += 1;
    assert.ok(resolve(node.$ref), `${trail}: ${node.$ref}`);
  });
  assert.ok(refs > 20);
});

test('path parameters: each {name} is declared, and nothing else is', () => {
  for (const { path: p, op } of operations) {
    const inPath = [...p.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
    const declared = (op.parameters || []).map((x) => (x.$ref ? resolve(x.$ref) : x)).filter((x) => x.in === 'path');
    assert.deepEqual(declared.map((x) => x.name).sort(), inPath, p);
    for (const x of declared) assert.equal(x.required, true, `${p}: {${x.name}} is required`);
  }
});

test('every field has a description, and every required field exists', () => {
  walk(spec.components.schemas, (node, trail) => {
    if (!node.properties || trail.endsWith('/properties')) return;
    for (const name of node.required || []) assert.ok(node.properties[name], `${trail}: required "${name}" is not a property`);
    for (const [name, prop] of Object.entries(node.properties)) {
      const target = prop.$ref ? resolve(prop.$ref) : prop;
      assert.ok(target.description || target.properties || target.items || target.enum, `${trail}/${name}: no description`);
    }
  });
});

test('the units are stated: prices in USD, sizes in the base asset, balances in MRSN', () => {
  assert.match(spec.info.description, /Prices are in USD/);
  assert.match(spec.info.description, /Sizes are in units of the base asset/);
  assert.match(spec.info.description, /in MRSN/);
  const s = spec.components.schemas;
  assert.match(s.Ticker.properties.markPrice.description, /USD/);
  assert.match(s.Trade.properties.price.description, /USD/);
  assert.match(s.Trade.properties.size.description, /base asset/);
  assert.match(s.Candle.properties.volume.description, /base asset/);
  assert.match(s.Stats.properties.vaultTvl.description, /MRSN/);
  assert.match(s.ExchangeDetail.description, /MRSN/);
});

test('no em dash or en dash in any text', () => {
  assert.doesNotMatch(text, /[\u2013\u2014]/);
});

test('every described path is a GET route of the API, as server.js mounts it', () => {
  const documented = Object.keys(spec.paths);
  const { routes } = runProbe('routes', JSON.stringify([...documented, '/no-such-route', '/markets/{marketId}/no-such-route']));
  for (const p of documented) assert.ok(routes[p], `GET /api/v1${p} matches no route`);
  // The check can fail: a path the app does not have matches nothing.
  assert.equal(routes['/no-such-route'], null);
  assert.equal(routes['/markets/{marketId}/no-such-route'], null);
  // Route order: the list is answered by its own route, not by a /:marketId one.
  assert.equal(routes['/markets/tickers'], '/api/v1/markets /tickers');
  assert.equal(routes['/tickers'], '/api/v1/tickers');
  assert.equal(routes['/openapi.json'], '/api/v1 /openapi.json');
});

test('GET /api/v1/openapi.json serves the file as JSON', async () => {
  const app = express();
  app.use('/api/v1', openapiRouter);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  try {
    const res = await new Promise((done, fail) => {
      http.get({ host: '127.0.0.1', port: server.address().port, path: '/api/v1/openapi.json' }, (r) => {
        let body = '';
        r.on('data', (c) => { body += c; });
        r.on('end', () => done({ status: r.statusCode, headers: r.headers, body }));
      }).on('error', fail);
    });
    assert.equal(res.status, 200);
    assert.match(res.headers['content-type'], /^application\/json/);
    assert.equal(res.headers['cache-control'], 'public, max-age=300');
    assert.deepEqual(JSON.parse(res.body), spec);
  } finally {
    server.close();
  }
});
