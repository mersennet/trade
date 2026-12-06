// Trades from blocks (TRADE_SOURCE=blocks): the trades table must follow the
// node's branch exactly. A fake node serves blocks with domainEvents and then
// switches branch (a one-block tie-break, a switch deeper than a batch, a
// shorter branch, a switch between two requests, another chain); the
// switchover from push-mode rows with approximate block numbers loses and
// doubles nothing; the report endpoint is a no-op; vault events and candles of
// an abandoned branch go too.
//
// Needs a scratch Postgres: ./test-reorg.sh starts one in Docker and runs this
// file. Never point it at a real database (it drops tables).
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const h = (s) => '0x' + crypto.createHash('sha256').update(s).digest('hex');
const hex = (n) => '0x' + n.toString(16);
const addr = (s) => '0x' + crypto.createHash('sha256').update(s).digest('hex').slice(0, 40);
const VAULT = '0xe77f94c4bf7d6d2e2371afde440a0b9b8a567725';
const DEPOSIT_TOPIC = '0x36af321ec8d3c75236829c5317affd40ddb308863a1236d2d277a4025cccee1e';
const BASE_TS = Math.floor(Date.now() / 1000) - 3600; // blocks of the last hour (candles look one day back)

// ── The fake node: one chain, replaceable from any height ──────────────────
let chain = [];
let afterServe = null; // hook(n): called after block n is served (switch mid-batch)
let serveGenesis = true; // our nodes answer null for block 0 (eth_getBlockByNumber("0x0"))
const tradeOf = (n, branch, i) => ({
  maker: VAULT, taker: addr(`taker ${branch} ${(n + i) % 5}`), market_id: hex(1 + ((n + i) % 4)),
  side: (n + i) % 2 ? 'sell' : 'buy', price: hex(1600 + n * 3 + i), size: hex(1 + i),
});
const RESTER = addr('rester');
function makeBlock(n, branch, parentHash, trades, vaultDeposit) {
  const events = [];
  trades.forEach((t, i) => {
    events.push({ domain: 'mersennet_orders', kind: 'order_submitted', data: { owner: t.taker, market_id: t.market_id, order_id: null, price: t.price, size: t.size, filled: t.size, remaining: '0x0', side: t.side, tif: 'ioc' } });
    events.push({ domain: 'mersennet_orders', kind: 'trade', data: t });
  });
  // The vault's quotes are not kept; a user's resting order every 5 blocks,
  // cancelled 4 blocks later (except on branch D: a rewind must reopen it).
  events.push({ domain: 'mersennet_orders', kind: 'order_submitted', data: { owner: VAULT, market_id: '0x1', order_id: hex(3_000_000 + n), price: '0x64', size: '0x1', filled: '0x0', remaining: '0x1', side: 'buy', tif: 'gtc' } });
  if (n % 5 === 0) events.push({ domain: 'mersennet_orders', kind: 'order_submitted', data: { owner: RESTER, market_id: '0x2', order_id: hex(1_000_000 + n), price: hex(500 + n), size: '0x3', filled: '0x0', remaining: '0x3', side: 'sell', tif: 'gtc' } });
  if (n >= 4 && (n - 4) % 5 === 0 && branch !== 'D') events.push({ domain: 'mersennet_orders', kind: 'order_cancelled', data: { owner: RESTER, market_id: '0x2', order_id: hex(1_000_000 + n - 4) } });
  if (n % 7 === 0) events.push({ domain: 'mersennet_orders', kind: 'order_cancelled', data: { owner: VAULT, market_id: '0x1', order_id: hex(n) } });
  const b = {
    number: hex(n), hash: h(`block ${n} ${branch}`), parentHash, timestamp: hex(BASE_TS + 2 * n),
    miner: '0x' + '11'.repeat(20), transactions: [], uncles: [],
  };
  if (events.length) b.domainEvents = events; // the node omits an empty list
  b._vault = vaultDeposit || null;
  return b;
}
/** Blocks from..to of `branch`; trades(n) -> list of trade data (default: n % 3 fills). */
function build(from, to, branch, trades = (n) => Array.from({ length: n % 3 }, (_, i) => tradeOf(n, branch, i)), vault = () => null) {
  for (let n = from; n <= to; n++) {
    const parent = n === 0 ? '0x' + '00'.repeat(32) : chain[n - 1].hash;
    chain[n] = makeBlock(n, branch, parent, trades(n), vault(n));
  }
  chain.length = to + 1;
}
const pub = (b) => { const { _vault, ...rest } = b; return rest; };
const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    const { id, method, params } = JSON.parse(body);
    let result = null;
    if (method === 'eth_blockNumber') result = hex(chain.length - 1);
    else if (method === 'eth_getBlockByNumber') {
      const n = parseInt(params[0], 16);
      result = chain[n] && (n > 0 || serveGenesis) ? pub(chain[n]) : null;
      if (result && afterServe) afterServe(n);
    } else if (method === 'eth_getLogs') {
      const [from, to] = [parseInt(params[0].fromBlock, 16), parseInt(params[0].toBlock, 16)];
      result = [];
      for (let n = from; n <= Math.min(to, chain.length - 1); n++) {
        const v = chain[n]._vault;
        if (!v) continue;
        const word = (x) => BigInt(x).toString(16).padStart(64, '0');
        result.push({
          address: VAULT, blockNumber: hex(n), blockHash: chain[n].hash, transactionHash: h(`vault tx ${v.tag}`),
          topics: [DEPOSIT_TOPIC, '0x' + '00'.repeat(12) + v.account.slice(2)],
          data: '0x' + word(v.amount) + word(v.amount) + word(v.amount),
        });
      }
    } else if (method === 'eth_call') result = '0x' + '00'.repeat(32);
    else if (method === 'mersennet_orders_getMarkets') result = [];
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ jsonrpc: '2.0', id, result }));
  });
});

// The orders block mode must hold: placed in blocks >= from, the vault's left
// out, cancels applied wherever they are on the chain.
function expectedOrders(from) {
  const out = new Map();
  for (let n = 0; n < chain.length; n++) {
    for (const ev of chain[n].domainEvents || []) {
      const d = ev.data;
      if (d.owner === VAULT) continue;
      const id = d.order_id == null ? `${n}:${chain[n].domainEvents.indexOf(ev)}` : BigInt(d.order_id).toString();
      if (ev.kind === 'order_submitted' && n >= from) out.set(id, { n, owner: d.owner, status: BigInt(d.remaining) === 0n ? 'filled' : 'open' });
      if (ev.kind === 'order_cancelled' && out.get(id)?.status === 'open') out.get(id).status = 'cancelled';
    }
  }
  return [...out].map(([id, o]) => [id, o.n, o.owner, o.status].join('|')).sort();
}

// The chain's fills of blocks >= from, as the rows block mode must hold.
function expectedRows(from) {
  const out = [];
  for (let n = from; n < chain.length; n++) {
    const seen = new Set();
    for (const ev of chain[n].domainEvents || []) {
      if (ev.kind !== 'trade') continue;
      const d = ev.data;
      const row = [n, BASE_TS + 2 * n, parseInt(d.market_id, 16), d.taker, d.maker, d.side, BigInt(d.price).toString(), BigInt(d.size).toString()].join('|');
      if (!seen.has(row)) out.push(row);
      seen.add(row);
    }
  }
  return out.sort();
}

test('trades from blocks follow the node across branch switches', async (t) => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close()); // first: a failed require must not leave it open
  Object.assign(process.env, {
    RPC_URL: `http://127.0.0.1:${server.address().port}`,
    TRADE_SOURCE: 'blocks', REPORT_SECRET: 'test-secret', REPORT_PORT: '0',
    BLOCK_BATCH: '8', BLOCK_CONCURRENCY: '3', REORG_SEARCH_DEPTH: '64',
    SWITCHOVER_DEPTH: '20', SWITCHOVER_EDGE: '4', VAULT_DEPLOY_BLOCK: '0',
  });
  const ix = require('../index');
  t.after(() => ix.pool.end());
  const q = async (sql, p) => (await ix.pool.query(sql, p)).rows;

  // Fresh schema: the production tables the indexer touches.
  await ix.pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await ix.pool.query(fs.readFileSync(path.join(__dirname, '..', 'schema.sql'), 'utf8'));
  await ix.pool.query(fs.readFileSync(path.join(__dirname, '..', 'migrations', '002_app_state_tables.sql'), 'utf8'));
  await ix.ensurePriceScaleSchema();
  await ix.ensureVaultSchema();
  await ix.blockIngestor.ensureSchema();

  const rowsFrom = async (from) => (await q(
    `SELECT block_number, extract(epoch FROM block_timestamp)::bigint AS ts, market_id, taker, maker, side, price::text, size::text
       FROM trades WHERE block_number >= $1`, [from]))
    .map((r) => [r.block_number, r.ts, r.market_id, r.taker, r.maker, r.side, r.price, r.size].join('|')).sort();
  const ordersFrom = async (from) => (await q(
    'SELECT order_id, block_number, owner, status FROM orders_history WHERE block_number >= $1', [from]))
    .map((r) => [r.order_id, r.block_number, r.owner, r.status].join('|')).sort();
  const sameAsChain = async (from, msg) => {
    assert.deepStrictEqual(await rowsFrom(from), expectedRows(from), msg);
    assert.deepStrictEqual(await ordersFrom(from), expectedOrders(from), `${msg || 'orders'}: orders_history`);
  };
  const hashesMatch = async () => {
    const rows = await q('SELECT number::int AS n, hash, parent_hash FROM trade_blocks ORDER BY number');
    for (const r of rows) {
      assert.strictEqual(r.hash, chain[r.n].hash, `stored hash of block ${r.n}`);
      assert.strictEqual(r.parent_hash, chain[r.n].parentHash, `stored parent of block ${r.n}`);
    }
    assert.strictEqual(rows[rows.length - 1].n, chain.length - 1, 'ingested up to the head');
    return rows[0].n;
  };
  const noDuplicates = async () => {
    const d = await q('SELECT count(*)::int AS c FROM (SELECT block_number, market_id, taker, maker, price, size FROM trades GROUP BY 1,2,3,4,5,6 HAVING count(*) > 1) x');
    assert.strictEqual(d[0].c, 0, 'no duplicate rows');
  };
  const S = 115 - 20; // the switchover height: push cursor 115 - K (20)
  const cursor = async () => Number((await q('SELECT last_block FROM indexer_state WHERE id = 1'))[0].last_block);
  // Time = the block's second + the fill's index in microseconds: ordering by
  // block_timestamp gives the chain's matching order.
  const orderMatches = async (from) => {
    const got = (await q(`SELECT block_number::int AS n, taker, price::text AS p, (extract(epoch FROM block_timestamp) * 1000000)::bigint::text AS us
                             FROM trades WHERE block_number >= $1 ORDER BY block_timestamp, id`, [from]))
      .map((r) => `${r.n} ${r.taker} ${r.p} ${r.us}`);
    const want = [];
    for (let n = from; n < chain.length; n++) {
      let i = 0;
      for (const ev of chain[n].domainEvents || []) {
        if (ev.kind !== 'trade') continue;
        want.push(`${n} ${ev.data.taker} ${BigInt(ev.data.price)} ${BigInt(BASE_TS + 2 * n) * 1000000n + BigInt(i++)}`);
      }
    }
    assert.deepStrictEqual(got, want, 'fills ordered by block time + index');
  };

  await t.test('1. Switchover from push mode', async (t) => {
    // Branch A, blocks 0-115. Push mode stored every fill with the cursor of the
    // moment: the true block -4..+2 (production 30 Nov: -4..0), NOW() as time.
    build(0, 115, 'A');
    const pushRows = [];
    const fills = []; // [{ n, data }]
    for (let n = 0; n <= 115; n++) for (const ev of chain[n].domainEvents || []) if (ev.kind === 'trade') fills.push({ n, d: ev.data });
    fills.forEach((f, i) => {
      const delta = (i % 7) - 4;
      pushRows.push({ stamp: Math.max(0, f.n + delta), n: f.n, d: f.d });
  });
  // Straddlers at the edge, written on purpose: a fill of block S stamped S-3
  // (must not be doubled), a fill of block S-2 stamped S+1 (must not be lost).
  const straddleUp = fills.find((f) => f.n === S);
  const straddleDown = fills.find((f) => f.n === S - 2) || fills.find((f) => f.n === S - 1);
  assert.ok(straddleUp && straddleDown, 'the fixture has fills at the edge');
  for (const r of pushRows) {
    if (r.d === straddleUp.d) r.stamp = S - 3;
    if (r.d === straddleDown.d) r.stamp = S + 1;
  }
  // A duplicate push of one fill below the edge (kept: history below S is not
  // rewritten) and two orphans (no fill on the chain): below S kept, above deleted.
  const orphan = (tag) => ({ market_id: '0x1', taker: addr(tag), maker: VAULT, side: 'buy', price: '0x10', size: '0x1' });
  const dupOf = pushRows.find((r) => r.n === 40);
  const extra = [
    { stamp: dupOf.stamp + 1, d: dupOf.d },
    { stamp: S - 2, d: orphan('orphan low') },
    { stamp: S + 2, d: orphan('orphan high') },
  ];
  for (const r of [...pushRows, ...extra]) {
    await ix.processEvents([{ domain: 'mersennet_orders', kind: 'trade', block_number: r.stamp,
      data: { ...r.d, market_id: parseInt(r.d.market_id, 16), price: BigInt(r.d.price).toString(), size: BigInt(r.d.size).toString() } }], r.stamp);
  }
  await ix.pool.query('UPDATE indexer_state SET last_block = 115');
  const before = await q('SELECT count(*)::int AS c FROM trades');
  assert.strictEqual(before[0].c, pushRows.length + extra.length, 'push rows written');

  // The node is a little ahead of the push cursor when block mode starts.
  build(116, 118, 'A');
  await ix.blockCycle();
  await sameAsChain(S, 'blocks >= S: exactly the chain, block times');
  assert.strictEqual(await hashesMatch(), S - 1, 'hashes from the anchor S-1');
  // Below S: every fill of a block < S exactly once (plus the kept duplicate and orphan).
  const below = await q(`SELECT market_id, taker, maker, price::text, size::text FROM trades WHERE block_number < $1`, [S]);
  const k = (m, tk, mk, p, s) => [m, tk, mk, p, s].join('|');
  const belowCount = new Map();
  for (const r of below) belowCount.set(k(r.market_id, r.taker, r.maker, r.price, r.size), (belowCount.get(k(r.market_id, r.taker, r.maker, r.price, r.size)) || 0) + 1);
  for (const f of fills.filter((f) => f.n < S)) {
    const key = k(parseInt(f.d.market_id, 16), f.d.taker, f.d.maker, BigInt(f.d.price).toString(), BigInt(f.d.size).toString());
    const want = f.d === extra[0].d ? 2 : 1;
    assert.strictEqual(belowCount.get(key), want, `fill of block ${f.n} below the edge: ${want} row(s)`);
  }
  assert.strictEqual(below.length, fills.filter((f) => f.n < S).length + 2, 'below S: the fills, one kept duplicate, one kept orphan');
  const moved = await q('SELECT block_number::int AS n FROM trades WHERE taker = $1 AND price = $2', [straddleDown.d.taker, BigInt(straddleDown.d.price).toString()]);
  assert.deepStrictEqual(moved.map((r) => r.n), [fills.find((f) => f.d === straddleDown.d).n], 'a fill stamped above the edge moved to its block');
  assert.strictEqual((await q('SELECT count(*)::int AS c FROM trades WHERE taker = $1', [addr('orphan high')]))[0].c, 0, 'orphan above the edge deleted');
  assert.strictEqual(await cursor(), 118, 'cursor = last ingested block');
  await noDuplicates();
  await orderMatches(S);

  // A second start does not run the switchover again.
  assert.strictEqual((await ix.blockIngestor.bootstrap()).skipped, true);

  });
  await t.test('2. Following the head', async (t) => {
    build(119, 140, 'A', undefined, (n) => (n === 130 ? { tag: 'A130', account: addr('lp'), amount: 5n * 10n ** 18n } : null));
    await ix.blockCycle();
    await sameAsChain(S);
    await hashesMatch();
    await ix.indexVault();
    assert.deepStrictEqual(await q('SELECT block_number::int AS n, tx_hash FROM vault_deposits'), [{ n: 130, tx_hash: h('vault tx A130') }]);
    // Candles from these trades; an abandoned branch must not leave its prices in them.
    await ix.aggregateCandles();
  });
  await t.test('3. One-block replacement (tie-break at the head)', async (t) => {
    // Block 140 of B: other fills, one with a price no other block has.
    build(140, 140, 'B', (n) => [tradeOf(n, 'B', 0), { ...tradeOf(n, 'B', 1), price: hex(999999) }]);
    await ix.blockCycle();
    await sameAsChain(S, 'one-block replacement');
    await hashesMatch();
    await ix.aggregateCandles();
    assert.strictEqual((await q("SELECT count(*)::int AS c FROM candles WHERE high = 999999 AND resolution = '1m'"))[0].c, 1);
  });
  await t.test('4. A deeper switch than one batch: blocks 125-150 of C', async (t) => {
    // Block 140's 999999 fill is gone; block 133 of C re-includes A's fills of
    // block 128 (resubmitted) and one new fill; block 127 of C has no fills; the
    // vault deposit of block 130 moves to block 136.
    const a128 = chain[128].domainEvents.filter((e) => e.kind === 'trade').map((e) => e.data);
    build(125, 150, 'C', (n) => {
      if (n === 127) return [];
      if (n === 133) return [...a128, tradeOf(n, 'C', 7)];
      return Array.from({ length: (n + 1) % 3 }, (_, i) => tradeOf(n, 'C', i));
    }, (n) => (n === 136 ? { tag: 'A130', account: addr('lp'), amount: 5n * 10n ** 18n } : null));
    await ix.blockCycle();
    await sameAsChain(S, 'switch 26 blocks deep (batch 8)');
    await hashesMatch();
    await noDuplicates();
    await orderMatches(S);
    await ix.aggregateCandles();
    assert.strictEqual((await q('SELECT count(*)::int AS c FROM candles WHERE high = 999999'))[0].c, 0, 'no candle keeps a price of the abandoned branch');
    const vc = await q('SELECT count(*)::int AS c FROM candles WHERE trade_count > 0 AND open_time >= to_timestamp($1)', [BASE_TS + 2 * 125]);
    assert.ok(vc[0].c > 0, 'candles of the new branch');
    // The vault event of the abandoned block 130 is gone; it comes back from block 136.
    assert.deepStrictEqual(await q('SELECT block_number::int AS n FROM vault_deposits'), []);
    await ix.indexVault();
    assert.deepStrictEqual(await q('SELECT block_number::int AS n FROM vault_deposits'), [{ n: 136 }]);
  });
  await t.test('5. The node behind our tip (failover to a lagging node)', async (t) => {
    const tipBefore = await cursor();
    const saved = chain.slice();
    chain.length = 146; // same branch, shorter
    assert.strictEqual(await ix.blockCycle(), 0);
    assert.strictEqual(await cursor(), tipBefore, 'nothing deleted while the node is behind');
    chain = saved;
  });
  await t.test('6. A shorter branch that parts below the node\'s head', async (t) => {
    build(144, 147, 'D'); // head 147 < our tip 150
    await ix.blockCycle();
    await sameAsChain(S, 'shorter branch');
    await hashesMatch();
  });
  await t.test('7. The node switches branch in the middle of a batch', async (t) => {
    build(148, 170, 'D');
    afterServe = (n) => { if (n === 152) { afterServe = null; build(150, 172, 'E'); } };
    await ix.blockCycle(); // commits what links, stops at the switch
    await ix.blockCycle(); // finds the fork, rewinds, ingests E
    await sameAsChain(S, 'switch between two requests');
    await hashesMatch();
    await noDuplicates();
  });
  await t.test('8. Another chain behind RPC_URL: halt, delete nothing', async (t) => {
    const real = chain;
    chain = [];
    build(0, 400, 'other chain');
    const countBefore = (await q('SELECT count(*)::int AS c FROM trades'))[0].c;
    assert.strictEqual(await ix.blockCycle(), 0);
    assert.ok(ix.blockIngestor.status().halted, 'halted');
    assert.strictEqual((await q('SELECT count(*)::int AS c FROM trades'))[0].c, countBefore, 'nothing deleted');
    chain = real;
    build(173, 175, 'E');
    await ix.blockCycle();
    assert.strictEqual(ix.blockIngestor.status().halted, null, 'resumes on the right chain');
    await sameAsChain(S);
    await hashesMatch();
    await orderMatches(S);
  });
  await t.test('9. The report endpoint accepts and ignores reports', async (t) => {
    const srv = ix.startTradeReportServer();
    await new Promise((r) => (srv.listening ? r() : srv.once('listening', r)));
    t.after(() => srv.close());
    const post = (secret, body) => fetch(`http://127.0.0.1:${srv.address().port}/trades`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...(secret ? { 'X-Report-Secret': secret } : {}) }, body,
  });
  const n0 = (await q('SELECT count(*)::int AS c FROM trades'))[0].c;
  const report = JSON.stringify([{ market_id: 1, taker: addr('reporter'), maker: VAULT, side: 'buy', price: 1700, size: 3 }]);
  const ok = await post('test-secret', report);
  assert.strictEqual(ok.status, 200);
  assert.deepStrictEqual(await ok.json(), { ok: true, indexed: 0, source: 'blocks' });
  assert.strictEqual((await post('wrong', report)).status, 401, 'the secret is still required');
  assert.strictEqual((await q('SELECT count(*)::int AS c FROM trades'))[0].c, n0, 'report stored nothing');
  const health = await (await fetch(`http://127.0.0.1:${srv.address().port}/health`)).json();
  assert.strictEqual(health.source, 'blocks');
  assert.ok(health.rewinds >= 4, `rewinds counted (${health.rewinds})`);
  });
  await t.test('10. Push mode forgets the hashes (a later block-mode start runs the switchover again)', async () => {
    await ix.forgetBlockHashes();
    assert.strictEqual((await q('SELECT count(*)::int AS c FROM trade_blocks'))[0].c, 0);
  });
  await t.test('11. A fresh chain and an empty database: every block from 1', async () => {
    await ix.pool.query('TRUNCATE trades; UPDATE indexer_state SET last_block = 0');
    chain = [];
    build(0, 12, 'fresh');
    await ix.blockCycle();
    assert.deepStrictEqual(await rowsFrom(0), expectedRows(1));
    assert.strictEqual(await hashesMatch(), 0, 'anchored at the genesis block');
    build(13, 30, 'fresh');
    await ix.blockCycle();
    assert.deepStrictEqual(await rowsFrom(0), expectedRows(1));
    await hashesMatch();
    await orderMatches(1);
  });
  await t.test('12. Genesis day: the database reset, the chain already past the bootstrap depth, block 0 not served', async () => {
    await ix.forgetBlockHashes();
    await ix.pool.query('TRUNCATE trades, orders_history; UPDATE indexer_state SET last_block = 0');
    serveGenesis = false;
    chain = [];
    build(0, 75, 'genesis day'); // head 75 > SWITCHOVER_DEPTH 20 + edge
    await ix.blockCycle();
    await ix.blockCycle();
    await sameAsChain(1, 'every trade and order from block 1');
    const top = await q('SELECT number::int AS n, hash FROM trade_blocks ORDER BY number LIMIT 1');
    assert.deepStrictEqual(top[0], { n: 0, hash: chain[1].parentHash }, 'anchored at the genesis hash block 1 names');
    build(76, 90, 'genesis day');
    await ix.blockCycle();
    await sameAsChain(1);
    serveGenesis = true;
  });
});
