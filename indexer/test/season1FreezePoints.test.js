// The Season 1 freeze in the points job itself, against a real database: with
// SEASON1_FREEZE_HEIGHT set and the chain past the block, trades in later
// blocks earn nothing (trading points, referral share), a sprint week that
// ends after the freeze is not awarded, vault days count up to the freeze
// block's time, the history is not pruned, and a second run changes nothing.
//
// Needs a scratch Postgres: ./test-reorg.sh. Never point it at a real database.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');

const DAY = 86_400_000;
const FREEZE = 1000;
const FREEZE_AT = Math.floor((Date.now() - 14 * DAY) / 1000) * 1000; // the freeze block's time: two weeks ago
const A = '0x' + 'a1'.repeat(20); // trader (taker), referred by R
const B = '0x' + 'b2'.repeat(20); // trader (maker)
const R = '0x' + 'c3'.repeat(20); // A's referrer
const H = '0x' + 'd4'.repeat(20); // vault depositor
const W = '0x' + 'e5'.repeat(20); // bug bounty winner, long ago

test('Season 1 points stop at the freeze block', async (t) => {
  // The node: it has the freeze block, with its time.
  const node = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const { id, method, params } = JSON.parse(body);
      const result = method === 'eth_getBlockByNumber' && parseInt(params[0], 16) === FREEZE ? { number: params[0], timestamp: '0x' + (FREEZE_AT / 1000).toString(16) } : null;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ jsonrpc: '2.0', id, result }));
    });
  }).listen(0, '127.0.0.1');
  await new Promise((r) => node.once('listening', r));
  t.after(() => node.close());

  delete process.env.TRADE_SOURCE;
  Object.assign(process.env, { REPORT_SECRET: 'test-secret', REPORT_PORT: '0', RPC_URL: `http://127.0.0.1:${node.address().port}`, SEASON1_FREEZE_HEIGHT: String(FREEZE) });
  const ix = require('../index');
  t.after(() => ix.pool.end());
  const q = async (sql, p) => (await ix.pool.query(sql, p)).rows;
  await ix.pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  for (const f of ['schema.sql', 'migrations/002_app_state_tables.sql']) await ix.pool.query(fs.readFileSync(path.join(__dirname, '..', f), 'utf8'));
  await ix.ensurePriceScaleSchema();
  await ix.ensurePointsSchema();
  await ix.ensureVaultSchema();

  // Market 2 (price scale 1): 100 USD two days before the freeze, 50 USD in the freeze block
  // itself, 1,000 USD one block later.
  const trade = (block, ms, price) => ix.pool.query(
    `INSERT INTO trades (block_number, block_timestamp, market_id, taker, maker, side, price, size) VALUES ($1, to_timestamp($2 / 1000.0), 2, $3, $4, 'buy', $5, 1)`,
    [block, ms, A, B, price]);
  await trade(900, FREEZE_AT - 2 * DAY, 100);
  await trade(FREEZE, FREEZE_AT, 50);
  await trade(FREEZE + 1, FREEZE_AT + 2000, 1000);
  await ix.pool.query(`INSERT INTO referrals (referee, referrer, code, attributed_at) VALUES ($1, $2, 'CODE', to_timestamp($3 / 1000.0))`, [A, R, FREEZE_AT - 10 * DAY]);
  // History rows from long before: a bug bounty and an old trading row.
  await ix.pool.query(`INSERT INTO points_balance (address, season, total_points, bonus_points) VALUES ($1, 1, 6000, 6000)`, [W]);
  await ix.pool.query(
    `INSERT INTO points (address, season, point_type, amount, reason, created_at) VALUES
       ($1, 1, 'bounty', 6000, 'Bug bounty', NOW() - interval '60 days'), ($2, 1, 'trading', 10, 'Trading volume', NOW() - interval '60 days')`, [W, B]);

  const balances = async () => Object.fromEntries((await q(
    `SELECT address, trading_points::float8 AS trading, referral_points::float8 AS referral, lp_points::float8 AS lp, bonus_points::float8 AS bonus, total_points::float8 AS total
       FROM points_balance WHERE season = 1 ORDER BY address`)).map((r) => [r.address, r]));

  await ix.awardPoints();
  const first = await balances();
  assert.equal(first[A].trading, 150, 'the taker: 100 + 50, not the 1,000 after the freeze');
  assert.equal(first[B].trading, 150, 'the maker too');
  assert.equal(first[R].referral, 15, 'the referrer: 10% of what its referee earned up to the freeze');
  assert.equal(first[A].total, 150);
  assert.equal(first[W].total, 6000, 'a bounty is untouched');

  // The last completed week ended after the freeze: no sprint award, and no "nobody traded" marker either.
  assert.equal((await q('SELECT COUNT(*)::int AS n FROM weekly_sprint_awards'))[0].n, 0);
  // Nothing is pruned after the freeze: the season's record stays.
  const history = await q(`SELECT point_type, COUNT(*)::int AS n FROM points WHERE created_at < NOW() - interval '30 days' GROUP BY 1 ORDER BY 1`);
  assert.deepEqual(history, [{ point_type: 'bounty', n: 1 }, { point_type: 'trading', n: 1 }]);

  // Later runs, and more trading after the freeze, change nothing.
  await trade(FREEZE + 50, FREEZE_AT + 100_000, 5000);
  await ix.awardPoints();
  await ix.awardPoints();
  assert.deepEqual(await balances(), first);

  // The Maker Vault: 1,000 MRSN in the vault, last credited one day before the freeze. One day counts, no more.
  await ix.pool.query(`ALTER TABLE vault_deposits ADD COLUMN IF NOT EXISTS tx_hash TEXT`);
  await ix.pool.query(`INSERT INTO vault_deposits (address, action, amount, shares, vault_tvl_after, tx_hash) VALUES ($1, 'deposit', 1000, 1000, 1000, '0xabc')`, [H]);
  await ix.pool.query(`INSERT INTO vault_index_state (id, last_block, lp_points_at) VALUES (1, 0, to_timestamp($1 / 1000.0))
                       ON CONFLICT (id) DO UPDATE SET lp_points_at = EXCLUDED.lp_points_at`, [FREEZE_AT - DAY]);
  await ix.awardLpPoints(1000, 1000);
  const lp1 = (await balances())[H];
  assert.ok(Math.abs(lp1.lp - 100) < 1e-6, `one day of 1,000 MRSN is 100 points, got ${lp1.lp}`);
  const at = (await q('SELECT EXTRACT(EPOCH FROM lp_points_at) * 1000 AS ms FROM vault_index_state WHERE id = 1'))[0].ms;
  assert.equal(Math.round(Number(at)), FREEZE_AT, 'credited up to the freeze, not up to now');
  await ix.awardLpPoints(1000, 1000);
  assert.deepEqual((await balances())[H], lp1, 'no vault day after the freeze counts');
});
