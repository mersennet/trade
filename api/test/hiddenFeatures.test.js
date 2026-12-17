// Hidden features (src/middleware/hiddenFeatures.js): spot, options, OTC, trading
// agents, paper trading, the funding comparison and governance answer 410 on
// every method and every path under their prefix, server.js registers those
// answers before any router, and it neither mounts their routers nor starts
// their engines while they are hidden.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const http = require('http');
const express = require('express');
const { HIDDEN, FEATURES, CODE, isHidden, mountHiddenGates } = require('../src/middleware/hiddenFeatures');

const API_DIR = path.join(__dirname, '..');
const serverSource = fs.readFileSync(path.join(API_DIR, 'server.js'), 'utf8');

function request(port, method, url, body) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: url, method, headers: body ? { 'Content-Type': 'application/json' } : {} }, (res) => {
      let text = '';
      res.on('data', (c) => { text += c; });
      res.on('end', () => { let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ } resolve({ status: res.statusCode, json }); });
    });
    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

async function withApp(build, run) {
  const app = express();
  app.use(express.json());
  build(app);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  try { await run(server.address().port); } finally { await new Promise((r) => server.close(r)); }
}

test('the hidden list: the seven features of the 11 Dec decision that have API routes', () => {
  assert.deepEqual([...HIDDEN].sort(), ['agents', 'funding-arb', 'governance', 'options', 'otc', 'paper', 'spot']);
  for (const prefix of HIDDEN) {
    assert.ok(FEATURES[prefix], `${prefix} is a known feature`);
    assert.ok(fs.existsSync(path.join(API_DIR, `${FEATURES[prefix].router}.js`)), `${prefix}: its router file is still in place`);
  }
});

test('every method and every path under a hidden prefix answers 410 with a plain message', async () => {
  await withApp((app) => {
    mountHiddenGates(app);
    // What the routers would have answered had the gate let the request through.
    app.use('/api/v1', (_req, res) => res.status(200).json({ reached: 'router' }));
  }, async (port) => {
    for (const prefix of HIDDEN) {
      for (const method of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']) {
        for (const rest of ['', '/', '/order', '/positions/0xed3ea595a645e53a21a27e1a6c0a0a269f28e2d1', '/a/b/c?x=1']) {
          const r = await request(port, method, `/api/v1/${prefix}${rest}`, method === 'GET' || method === 'DELETE' ? null : { owner: '0x1' });
          assert.equal(r.status, 410, `${method} /${prefix}${rest}`);
          assert.equal(r.json.code, CODE);
          assert.match(r.json.error, /is not available on this network\./);
          assert.ok(r.json.error.startsWith(FEATURES[prefix].name), r.json.error);
          assert.doesNotMatch(r.json.error, /[\u2013\u2014]/, 'no long dash in the message');
        }
      }
      const head = await request(port, 'HEAD', `/api/v1/${prefix}`);
      assert.equal(head.status, 410, `HEAD /${prefix}`);
    }
  });
});

test('a prefix that only starts like a hidden one, and every live route, pass through', async () => {
  await withApp((app) => {
    mountHiddenGates(app);
    app.use('/api/v1', (_req, res) => res.status(200).json({ reached: 'router' }));
  }, async (port) => {
    for (const url of ['/api/v1/markets', '/api/v1/whales/activity', '/api/v1/competitions/sprint', '/api/v1/account/0x1/analytics',
      '/api/v1/spotlight', '/api/v1/optionsx', '/api/v1/paperwork', '/api/v1/agents-of-change', '/api/v1/market-listing/proposals']) {
      const r = await request(port, 'GET', url);
      assert.equal(r.status, 200, url);
    }
  });
});

test('bringing a feature back is removing its line: without it the gate is gone', async () => {
  const hidden = HIDDEN.filter((p) => p !== 'spot');
  assert.equal(isHidden('spot', hidden), false);
  assert.equal(isHidden('options', hidden), true);
  await withApp((app) => {
    mountHiddenGates(app, '/api/v1', hidden);
    app.use('/api/v1', (_req, res) => res.status(200).json({ reached: 'router' }));
  }, async (port) => {
    assert.equal((await request(port, 'GET', '/api/v1/spot')).status, 200);
    assert.equal((await request(port, 'POST', '/api/v1/options/order', { owner: '0x1' })).status, 410);
  });
});

test('server.js: the gates are registered before every router', () => {
  const gate = serverSource.indexOf('mountHiddenGates(app);');
  assert.ok(gate > 0, 'server.js calls mountHiddenGates(app)');
  const firstRouter = serverSource.search(/^app\.use\('\/api\/v1\/\w/m);
  assert.ok(firstRouter > gate, 'no router is mounted before the gates');
  // The one route registered earlier is the public stats read.
  const earlier = [...serverSource.slice(0, gate).matchAll(/^app\.(?:use|get|post|put|delete)\('(\/api\/v1\/[^']*)'/gm)].map((m) => m[1]);
  for (const p of earlier) for (const prefix of HIDDEN) assert.ok(!p.startsWith(`/api/v1/${prefix}`), `${p} is registered before the gates`);
});

test('server.js: a hidden router is mounted only through the not-hidden loop, and its engine is not loaded at start', () => {
  for (const prefix of Object.keys(FEATURES)) {
    assert.doesNotMatch(serverSource, new RegExp(`^app\\.use\\('/api/v1/${prefix}'`, 'm'), `${prefix} has no unconditional mount`);
    const file = FEATURES[prefix].router.replace('./', '');
    assert.doesNotMatch(serverSource, new RegExp(`^const .*require\\('\\./${file.replace('/', '\\/')}'\\)`, 'm'), `${prefix}: router not required at the top of server.js`);
  }
  assert.match(serverSource, /if \(!isHidden\(prefix\)\) app\.use\(`\/api\/v1\/\$\{prefix\}`, require\(feature\.router\)\);/);
  // Engines of hidden features: loaded inside FEATURE_INIT, which runs only for features that are not hidden.
  for (const engine of ['spotEngine', 'optionsEngine', 'agentEngine']) {
    assert.doesNotMatch(serverSource, new RegExp(`^const .*require\\('\\./src/services/${engine}'\\)`, 'm'), `${engine} is not loaded at the top of server.js`);
  }
  assert.match(serverSource, /\.filter\(\(\[prefix\]\) => !isHidden\(prefix\)\)/);
  // The TWAP engine did nothing (its order route is retired): it is not started.
  assert.doesNotMatch(serverSource, /startTwapEngine/);
  // The seeded example competitions are gone with their seed.
  assert.doesNotMatch(serverSource, /seedCompetitions|INSERT INTO competitions/);
});
