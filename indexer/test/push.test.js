// Push mode (the default, TRADE_SOURCE unset) keeps today's behaviour: the
// report endpoint stores fills at the cursor block, and a block-mode run's
// hashes are forgotten so a later block-mode start runs the switchover again.
//
// Needs a scratch Postgres: ./test-reorg.sh. Never point it at a real database.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

test('push mode: the report endpoint stores fills as before', async (t) => {
  delete process.env.TRADE_SOURCE;
  Object.assign(process.env, { REPORT_SECRET: 'test-secret', REPORT_PORT: '0', RPC_URL: 'http://127.0.0.1:9' });
  const ix = require('../index');
  t.after(() => ix.pool.end());
  assert.strictEqual(ix.TRADE_SOURCE, 'push');
  const q = async (sql, p) => (await ix.pool.query(sql, p)).rows;
  await ix.pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await ix.pool.query(fs.readFileSync(path.join(__dirname, '..', 'schema.sql'), 'utf8'));
  await ix.pool.query('UPDATE indexer_state SET last_block = 777');

  const srv = ix.startTradeReportServer();
  await new Promise((r) => (srv.listening ? r() : srv.once('listening', r)));
  t.after(() => srv.close());
  const url = `http://127.0.0.1:${srv.address().port}`;
  const fill = { market_id: 2, taker: '0x' + 'ab'.repeat(20), maker: '0x' + 'cd'.repeat(20), side: 'sell', price: 59316, size: 2 };
  const r = await fetch(`${url}/trades`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Report-Secret': 'test-secret' }, body: JSON.stringify([fill]) });
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual(await r.json(), { ok: true, indexed: 1 });
  assert.deepStrictEqual(await q('SELECT block_number::int AS n, market_id, side, price::text AS p, size::text AS s FROM trades'),
    [{ n: 777, market_id: 2, side: 'sell', p: '59316', s: '2' }]);
  assert.deepStrictEqual(await (await fetch(`${url}/health`)).json(), { ok: true, trades: 1 });

  // No trade_blocks table: nothing to forget. With one: emptied.
  await ix.forgetBlockHashes();
  await ix.pool.query(`CREATE TABLE trade_blocks (number BIGINT PRIMARY KEY, hash TEXT NOT NULL, parent_hash TEXT NOT NULL, timestamp TIMESTAMPTZ NOT NULL, trades INTEGER NOT NULL DEFAULT 0, ingested_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
  await ix.pool.query(`INSERT INTO trade_blocks (number, hash, parent_hash, timestamp) VALUES (1, '0x1', '0x0', NOW())`);
  await ix.forgetBlockHashes();
  assert.strictEqual((await q('SELECT count(*)::int AS c FROM trade_blocks'))[0].c, 0);
});
