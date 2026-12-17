// Runs in a child process of the tests (see runProbe below): the routers start
// timers and network reads when they load, which would keep a test file alive,
// so this script loads them, answers one question as JSON and exits.
//
//   node test/support/apiProbe.js routes '["/markets", "/markets/{marketId}/ticker", ...]'
//       which GET route of the app answers each documented path (null: none)
//   node test/support/apiProbe.js tickers
//       calls the ticker routes over HTTP with the database and the chain faked
//
// The app is rebuilt from the mount lines of server.js (server.js itself
// listens, opens the chain WebSocket and creates tables, so it cannot be
// required): every `app.use('<prefix>', <router>)` and `app.<method>('<path>', ...)`
// in source order. No database and no chain node are needed.
'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');

const API_DIR = path.join(__dirname, '..', '..');
const MARK = 'PROBE_RESULT ';

/**
 * Offline: nothing this process loads may reach the network or a database
 * (several routers create their tables when they load).
 */
function goOffline() {
  global.fetch = async () => { throw new Error('offline (test)'); };
  require(path.join(API_DIR, 'src/db/pool')).query = async () => ({ rows: [], rowCount: 0 });
}

/** The mounts of server.js, in order: { kind: 'use'|'route', method, path, target }. */
function serverMounts() {
  const src = fs.readFileSync(path.join(API_DIR, 'server.js'), 'utf8');
  const named = new Map(); // const xRouter = require('./src/routes/x')
  for (const m of src.matchAll(/^const (\w+) = require\('(\.\/src\/routes\/[\w-]+)'\);/gm)) named.set(m[1], m[2]);
  const load = (expr) => {
    const req = /^require\('(\.\/src\/routes\/[\w-]+)'\)(?:\.(\w+))?$/.exec(expr);
    if (req) { const mod = require(path.join(API_DIR, req[1])); return req[2] ? mod[req[2]] : mod; }
    const ref = /^(\w+)(?:\.(\w+))?$/.exec(expr);
    if (ref && named.has(ref[1])) { const mod = require(path.join(API_DIR, named.get(ref[1]))); return ref[2] ? mod[ref[2]] : mod; }
    return null; // an inline handler or a middleware defined in server.js
  };
  const mounts = [];
  for (const line of src.split('\n')) {
    const use = /^app\.use\('([^']+)',\s*(.+?)\);\s*$/.exec(line);
    if (use) {
      const target = load(use[2]);
      if (typeof target === 'function' && Array.isArray(target.stack)) mounts.push({ kind: 'use', path: use[1], target });
      continue;
    }
    const route = /^app\.(get|post|put|delete)\('([^']+)',\s*(.+?)(\);)?\s*$/.exec(line);
    if (route) {
      const target = route[4] ? load(route[3]) : null;
      mounts.push({ kind: 'route', method: route[1], path: route[2], target: typeof target === 'function' ? target : null });
    }
  }
  return mounts;
}

function buildApp() {
  const express = require(path.join(API_DIR, 'node_modules', 'express'));
  const app = express();
  const inline = (_req, res) => res.status(204).end(); // stands in for a handler written inside server.js
  for (const m of serverMounts()) {
    if (m.kind === 'use') app.use(m.path, m.target);
    else app[m.method](m.path, m.target || inline);
  }
  return app;
}

/** The first GET route that matches `url`, as "<mount path> <route path>", or null. */
function findGetRoute(stack, url, prefix = '') {
  for (const layer of stack) {
    if (layer.route) {
      if (layer.route.methods.get && layer.match(url)) return `${prefix} ${layer.route.path}`.trim();
    } else if (layer.name === 'router' && layer.match(url)) {
      const rest = url.slice(layer.path.length) || '/';
      const hit = findGetRoute(layer.handle.stack, rest, prefix + layer.path);
      if (hit) return hit;
    }
  }
  return null;
}

const SAMPLE = { marketId: '2', market: '2', address: '0xed3ea595a645e53a21a27e1a6c0a0a269f28e2d1' };

function probeRoutes(documented) {
  const app = buildApp();
  const routes = {};
  for (const p of documented) {
    const url = '/api/v1' + p.replace(/\{(\w+)\}/g, (_, name) => SAMPLE[name] || 'x');
    routes[p] = findGetRoute(app._router.stack, url);
  }
  return { routes };
}

function get(port, url) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: url }, (res) => {
      let text = '';
      res.on('data', (c) => { text += c; });
      res.on('end', () => {
        let body = null;
        try { body = JSON.parse(text); } catch { body = text; }
        resolve({ status: res.statusCode, headers: res.headers, body });
      });
    }).on('error', reject);
  });
}

async function probeTickers() {
  const app = buildApp();
  // Database: canned rows for the three reads of the ticker path, every query counted.
  const pool = require(path.join(API_DIR, 'src/db/pool'));
  const queries = [];
  pool.query = async (sql, params) => {
    const kind = /MAX\(price\)/.test(sql) ? 'dayRange' : /SUM\(price \* size\)/.test(sql) ? 'dayVolume' : /ref_close/.test(sql) ? 'dayChange' : 'other';
    queries.push({ kind, marketId: params ? params[0] : null });
    if (kind === 'dayRange') return { rows: [{ high: '120', low: '90' }] };
    if (kind === 'dayVolume') return { rows: [{ volume: 1000 * params[0], trades: String(7 * params[0]) }] };
    if (kind === 'dayChange') return { rows: [{ ref_close: '100', last_close: '110' }] };
    return { rows: [], rowCount: 0 };
  };
  // Chain: a fixed reference price per market, no chain mark, an empty book.
  const chain = require(path.join(API_DIR, 'src/services/chain'));
  chain.getOraclePriceForDisplay = async (id) => ({ price: String(100 * id), age: 0 });
  chain.chainMarkOf = async () => null;
  chain.getBestBidAsk = async () => ({ bestBid: '0', bestAsk: '0' });
  // Market 1 has a WebSocket ticker in the cache (the per-block refresh), the others do not.
  const { dataCache } = require(path.join(API_DIR, 'src/ws'));
  const first = chain.MARKETS[0].id;
  dataCache.tickers.set(first, { bestBid: 99, bestAsk: 101, markPrice: 100 });

  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const { port } = server.address();
  const out = { markets: chain.MARKETS.map((m) => ({ id: m.id, symbol: m.symbol })) };
  out.all = await get(port, '/api/v1/markets/tickers');
  out.queriesAfterFirst = queries.length;
  out.alias = await get(port, '/api/v1/tickers');
  out.single = await get(port, `/api/v1/markets/${first}/ticker`);
  out.other = await get(port, `/api/v1/markets/${chain.MARKETS[1].id}/ticker`);
  for (let i = 0; i < 5; i++) { await get(port, '/api/v1/markets/tickers'); await get(port, '/api/v1/tickers'); }
  out.queriesAfterMany = queries.length;
  out.queries = queries;
  return out;
}

async function main() {
  goOffline();
  const mode = process.argv[2];
  const result = mode === 'routes' ? probeRoutes(JSON.parse(process.argv[3] || '[]'))
    : mode === 'tickers' ? await probeTickers()
      : { error: `unknown mode ${mode}` };
  process.stdout.write(MARK + JSON.stringify(result) + '\n', () => process.exit(0));
}

/** For the tests: run this script in a child process and return what it found. */
function runProbe(...args) {
  const { execFileSync } = require('child_process');
  const out = execFileSync(process.execPath, [__filename, ...args], {
    cwd: API_DIR, encoding: 'utf8', timeout: 30_000, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, DATABASE_URL: '' },
  });
  const line = out.split('\n').find((l) => l.startsWith(MARK));
  if (!line) throw new Error('the probe printed no result:\n' + out);
  return JSON.parse(line.slice(MARK.length));
}

if (require.main === module) {
  main().catch((e) => { console.error(e); process.exit(1); });
}

module.exports = { runProbe, serverMounts };
