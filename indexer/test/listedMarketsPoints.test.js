// From a block on, trades in a market somebody created earn nothing; earlier ones keep their
// points. Needs a scratch Postgres: ./test-reorg.sh. Never point it at a real database.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const FROM = 5000;
const A = '0x' + 'a1'.repeat(20);
const B = '0x' + 'b2'.repeat(20);
const R = '0x' + 'c3'.repeat(20);

test('only listed markets earn points from the announced block', async (t) => {
  delete process.env.TRADE_SOURCE;
  Object.assign(process.env, { REPORT_SECRET: 'test-secret', REPORT_PORT: '0', RPC_URL: 'http://127.0.0.1:1', POINTS_LISTED_ONLY_FROM: String(FROM) });
  delete process.env.SEASON1_FREEZE_HEIGHT;
  const ix = require('../index');
  t.after(() => ix.pool.end());
  const q = async (sql, p) => (await ix.pool.query(sql, p)).rows;
  await ix.pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  for (const f of ['schema.sql', 'migrations/002_app_state_tables.sql']) await ix.pool.query(fs.readFileSync(path.join(__dirname, '..', f), 'utf8'));
  await ix.ensurePriceScaleSchema();
  await ix.ensurePointsSchema();
  const trade = (block, market, price) => ix.pool.query(
    `INSERT INTO trades (block_number, block_timestamp, market_id, taker, maker, side, price, size) VALUES ($1, NOW() - interval '1 hour', $2, $3, $4, 'buy', $5, 1)`,
    [block, market, A, B, price]);
  await ix.pool.query(`INSERT INTO referrals (referee, referrer, code, attributed_at) VALUES ($1, $2, 'CODE', NOW() - interval '1 day')`, [A, R]);
  await trade(FROM - 1, 8, 100);   // a created market, before: kept
  await trade(FROM, 8, 7000);      // the same market, from the block on: nothing
  await trade(FROM, 2, 30);        // a listed market: counts
  await ix.awardPoints();
  const rows = Object.fromEntries((await q('SELECT address, trading_points::float8 AS t, referral_points::float8 AS r FROM points_balance')).map((x) => [x.address, [x.t, x.r]]));
  assert.deepEqual(rows[A], [130, 0]);
  assert.deepEqual(rows[B], [130, 0]);
  assert.deepEqual(rows[R], [0, 13]);
});
