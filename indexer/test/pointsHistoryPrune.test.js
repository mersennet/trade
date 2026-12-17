// Without a freeze (SEASON1_FREEZE_HEIGHT unset) the points job works as
// before, with one difference: the 30-day prune of the history removes only
// the rows written every run (trading, referral, node). A bug bounty or a
// sprint prize is written once and is the only record of why it was given;
// the Season 2 starting bonus reads the bounty rows.
//
// Needs a scratch Postgres: ./test-reorg.sh. Never point it at a real database.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const A = '0x' + 'a1'.repeat(20);
const B = '0x' + 'b2'.repeat(20);
const W = '0x' + 'e5'.repeat(20);

test('no freeze: every block counts, and the prune keeps bounty and sprint rows', async (t) => {
  delete process.env.TRADE_SOURCE;
  delete process.env.SEASON1_FREEZE_HEIGHT;
  Object.assign(process.env, { REPORT_SECRET: 'test-secret', REPORT_PORT: '0', RPC_URL: 'http://127.0.0.1:9' });
  const ix = require('../index');
  t.after(() => ix.pool.end());
  const q = async (sql, p) => (await ix.pool.query(sql, p)).rows;
  await ix.pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  for (const f of ['schema.sql', 'migrations/002_app_state_tables.sql']) await ix.pool.query(fs.readFileSync(path.join(__dirname, '..', f), 'utf8'));
  await ix.ensurePriceScaleSchema();
  await ix.ensurePointsSchema();

  await ix.pool.query(
    `INSERT INTO trades (block_number, block_timestamp, market_id, taker, maker, side, price, size) VALUES
       (900, NOW() - interval '2 days', 2, $1, $2, 'buy', 100, 1), (5000000, NOW() - interval '1 hour', 2, $1, $2, 'buy', 1000, 1)`, [A, B]);
  await ix.pool.query(
    `INSERT INTO points (address, season, point_type, amount, reason, created_at)
     SELECT $1, 1, t, 5, 'old row', NOW() - interval '60 days' FROM unnest(ARRAY['bounty', 'competition', 'trading', 'referral', 'node']) AS t`, [W]);

  await ix.awardPoints();
  const a = (await q(`SELECT trading_points::float8 AS trading FROM points_balance WHERE address = $1 AND season = 1`, [A]))[0];
  assert.equal(a.trading, 1100, 'both trades count');
  const old = (await q(`SELECT point_type FROM points WHERE created_at < NOW() - interval '30 days' ORDER BY 1`)).map((r) => r.point_type);
  assert.deepEqual(old, ['bounty', 'competition'], 'old bounty and sprint rows stay; old trading, referral and node rows go');
});
