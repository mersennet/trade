// Candles from trades: a bucket is only ever written from ALL the trades of
// its own time range. The regular aggregation used to re-aggregate a sliding
// one-day window and overwrite each bucket's volume, so a bucket lost volume
// as the window slid past it (the bucket at the window's edge was written from
// the part of its trades still inside). Also: late rows, a relisted market,
// oracle candles, and the one-off scripts/reaggregate-candles.js, which must
// write exactly what the regular aggregation writes.
//
// Needs a scratch Postgres: ./test-reorg.sh. Never point it at a real database.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const BUCKET_MS = { '1m': 60e3, '5m': 300e3, '15m': 900e3, '1h': 3600e3, '4h': 14400e3, '1d': 86400e3, '1w': 604800e3 };
const SCRIPT = path.join(__dirname, '..', 'scripts', 'reaggregate-candles.js');
const NOW = Date.now();
const HOUR = 3600e3;

test('candles are written from whole buckets only', async (t) => {
  delete process.env.TRADE_SOURCE;
  Object.assign(process.env, { REPORT_SECRET: 'test-secret', REPORT_PORT: '0', RPC_URL: 'http://127.0.0.1:9' });
  const ix = require('../index');
  t.after(() => ix.pool.end());
  const q = async (sql, p) => (await ix.pool.query(sql, p)).rows;
  await ix.pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await ix.pool.query(fs.readFileSync(path.join(__dirname, '..', 'schema.sql'), 'utf8'));
  await ix.ensurePriceScaleSchema();

  let block = 1000;
  /** Store trades [{ ms, market, price, size, block? }] in this order (ids rise with it). */
  const store = async (list) => {
    const col = (f) => list.map(f);
    await ix.pool.query(
      `INSERT INTO trades (block_number, block_timestamp, market_id, taker, maker, side, price, size)
       SELECT n, to_timestamp(ms / 1000.0), m, '0x' || repeat('a', 40), '0x' || repeat('b', 40), 'buy', px, sz
         FROM unnest($1::bigint[], $2::double precision[], $3::int[], $4::numeric[], $5::numeric[]) WITH ORDINALITY AS x(n, ms, m, px, sz, i)
        ORDER BY i`,
      [col((x) => x.block ?? block++), col((x) => x.ms), col((x) => x.market), col((x) => x.price), col((x) => x.size)]);
  };
  /** What every trade candle must hold: computed here from the trades table, bucket by bucket. */
  const expected = async () => {
    const rows = await q(
      `SELECT t.market_id AS m, (extract(epoch FROM t.block_timestamp) * 1000)::float8 AS ms, t.price::float8 AS px, t.size::float8 AS sz
         FROM trades t
        WHERE NOT EXISTS (SELECT 1 FROM market_relists r WHERE r.market_id = t.market_id AND t.block_number < r.height)
        ORDER BY t.block_timestamp, t.id`);
    const out = new Map();
    for (const [res, bucket] of Object.entries(BUCKET_MS)) {
      for (const r of rows) {
        const key = `${r.m}|${res}|${Math.floor(r.ms / bucket) * bucket}`;
        const c = out.get(key);
        if (!c) out.set(key, { o: r.px, h: r.px, l: r.px, c: r.px, v: r.sz, n: 1 });
        else { c.h = Math.max(c.h, r.px); c.l = Math.min(c.l, r.px); c.c = r.px; c.v += r.sz; c.n += 1; }
      }
    }
    return out;
  };
  const stored = async (where = 'trade_count > 0') => new Map((await q(
    `SELECT market_id AS m, resolution AS res, (extract(epoch FROM open_time) * 1000)::float8 AS ms,
            open::float8 AS o, high::float8 AS h, low::float8 AS l, close::float8 AS c, volume::float8 AS v, trade_count AS n
       FROM candles WHERE ${where}`)).map((r) => [`${r.m}|${r.res}|${r.ms}`, { o: r.o, h: r.h, l: r.l, c: r.c, v: r.v, n: r.n }]));
  /** Every trade candle stored holds exactly the trades of its whole bucket. */
  const wholeBuckets = async (msg) => {
    const want = await expected();
    const have = await stored();
    assert.ok(have.size > 0, 'trade candles exist');
    for (const [key, c] of have) assert.deepStrictEqual(c, want.get(key), `${msg}: candle ${key}`);
    return { want, have };
  };
  const run = (...args) => execFileSync(process.execPath, [SCRIPT, ...args], { env: process.env, encoding: 'utf8' });
  const wrote = (out) => Number(/^\s+all\s+[\d,]+ buckets with trades\s+(?:wrote|would write)\s+([\d,]+)/m.exec(out)[1].replace(/,/g, ''));

  // Two markets, one fill every 30 s for the last 40 hours (4,800 rows each).
  const steady = [];
  for (let ms = NOW - 40 * HOUR, i = 0; ms <= NOW - 60e3; ms += 30e3, i++) {
    steady.push({ ms, market: 2, price: 60000 + ((i * 37) % 900), size: 1 + (i % 4) });
    steady.push({ ms: ms + 7, market: 3, price: 3000 + ((i * 11) % 200), size: 2 + (i % 3) });
  }

  await t.test('1. The first run writes the buckets at the edge of the last day from all their trades', async () => {
    await store(steady);
    await ix.aggregateCandles();
    const { want, have } = await wholeBuckets('first run');
    // The 1d and 1w buckets that hold "24 hours ago" reach further back than
    // the last day: they carry every trade of their own range.
    for (const res of ['1h', '4h', '1d', '1w']) {
      const key = `2|${res}|${Math.floor((NOW - 24 * HOUR) / BUCKET_MS[res]) * BUCKET_MS[res]}`;
      assert.ok(have.has(key), `${res} bucket of 24 hours ago is written`);
      assert.strictEqual(have.get(key).n, want.get(key).n, `${res} bucket of 24 hours ago counts all its trades`);
    }
    assert.ok([...have.keys()].filter((k) => k.startsWith('2|1h|')).length >= 24, 'a day of hourly candles');
  });

  await t.test('2. Later runs leave older buckets whole', async () => {
    const before = await stored();
    const hourAgo25 = `2|1h|${Math.floor((NOW - 25 * HOUR) / HOUR) * HOUR}`;
    assert.strictEqual(before.get(hourAgo25).n, 120, 'an hour of fills every 30 s');
    await store([{ ms: NOW - 30e3, market: 2, price: 61234, size: 9 }, { ms: NOW - 20e3, market: 3, price: 3111, size: 4 }]);
    await ix.aggregateCandles();
    await ix.aggregateCandles(); // nothing new: no change
    const { have } = await wholeBuckets('second run');
    assert.deepStrictEqual(have.get(hourAgo25), before.get(hourAgo25), 'the hour of 25 hours ago is untouched');
    const minute = `2|1m|${Math.floor((NOW - 30e3) / 60e3) * 60e3}`;
    assert.strictEqual(have.get(minute).c, 61234, 'the new fill closes its minute');
  });

  await t.test('3. A fill stored late (old time, new id) rebuilds its whole bucket', async () => {
    const t0 = Math.floor((NOW - 70 * HOUR) / HOUR) * HOUR;
    await store([1, 2, 3, 4, 5].map((i) => ({ ms: t0 + i * 60e3, market: 4, price: 150 + i, size: 10 })));
    await ix.aggregateCandles();
    await store([{ ms: t0 + 30e3, market: 4, price: 149, size: 7 }, { ms: NOW - 10e3, market: 4, price: 160, size: 1 }]);
    await ix.aggregateCandles();
    const { have } = await wholeBuckets('late fill');
    assert.deepStrictEqual(have.get(`4|1h|${t0}`), { o: 149, h: 155, l: 149, c: 155, v: 57, n: 6 });
  });

  await t.test('4. A relisted market is charted from its relist block; an oracle candle gives way to trades only', async () => {
    const t0 = Math.floor((NOW - 5 * HOUR) / HOUR) * HOUR;
    await ix.pool.query('INSERT INTO market_relists (market_id, height) VALUES (5, 150)');
    await store([
      { ms: t0 + 1e3, market: 5, price: 9_000_000_000, size: 5, block: 149 }, // before the relist: not charted
      { ms: t0 + 2e3, market: 5, price: 31, size: 2, block: 150 },
      { ms: t0 + 3e3, market: 5, price: 33, size: 3, block: 151 },
    ]);
    // Oracle candles (trade_count 0): one in a bucket that gets trades, one in a bucket without.
    await ix.pool.query(
      `INSERT INTO candles (market_id, resolution, open_time, open, high, low, close, volume, trade_count)
       VALUES (5, '1h', to_timestamp($1 / 1000.0), 40, 45, 39, 41, 0, 0), (5, '1h', to_timestamp($2 / 1000.0), 40, 45, 39, 41, 0, 0)`,
      [t0, t0 - 30 * 24 * HOUR]);
    await ix.aggregateCandles();
    const { have } = await wholeBuckets('relist');
    assert.deepStrictEqual(have.get(`5|1h|${t0}`), { o: 31, h: 33, l: 31, c: 33, v: 5, n: 2 });
    assert.deepStrictEqual([...(await stored('trade_count = 0')).values()], [{ o: 40, h: 45, l: 39, c: 41, v: 0, n: 0 }]);
  });

  await t.test('5. The one-off script rebuilds damaged candles, twice the same, and matches the regular aggregation', async () => {
    const good = await stored('TRUE');
    // What the sliding window left behind: old buckets with a few trades' volume, some rows gone.
    await ix.pool.query("UPDATE candles SET volume = 3, trade_count = 2 WHERE trade_count > 0 AND open_time < NOW() - interval '20 hours'");
    await ix.pool.query("DELETE FROM candles WHERE trade_count > 0 AND resolution = '15m' AND market_id = 3");
    // A trade candle in a bucket without trades (market 7 has none).
    await ix.pool.query(
      `INSERT INTO candles (market_id, resolution, open_time, open, high, low, close, volume, trade_count)
       VALUES (7, '1h', to_timestamp($1 / 1000.0), 5, 5, 5, 5, 9, 4)`, [Math.floor((NOW - 9 * HOUR) / HOUR) * HOUR]);
    const damaged = await stored('TRUE');

    const dry = run('--dry-run');
    assert.ok(wrote(dry) > 0, 'the dry run counts rows to write');
    assert.deepStrictEqual(await stored('TRUE'), damaged, 'the dry run writes nothing');

    const out = run();
    assert.strictEqual(wrote(out), wrote(dry), 'the run writes what the dry run counted');
    assert.match(out, /1 trade candles without trades/);
    const want = await expected();
    const have = await stored('trade_count > 0 AND market_id <> 7');
    assert.deepStrictEqual(have, want, 'every bucket with trades holds exactly its trades (all resolutions, all time)');
    const after = await stored('TRUE');
    for (const [key, c] of good) assert.deepStrictEqual(after.get(key), c, `as the regular aggregation wrote it: ${key}`);
    assert.strictEqual(after.get([...damaged.keys()].find((k) => k.startsWith('7|'))).n, 4, 'the stale trade candle is kept by default');

    assert.strictEqual(wrote(run()), 0, 'a second run writes nothing');
    assert.deepStrictEqual(await stored('TRUE'), after);

    // A range and one resolution: only those buckets are read and written.
    await ix.pool.query("UPDATE candles SET volume = 0 WHERE trade_count > 0 AND resolution IN ('1h', '4h')");
    const from = new Date(NOW - 6 * HOUR).toISOString();
    const part = run('--from', from, '--to', new Date(NOW - 3 * HOUR).toISOString(), '--resolution', '1h', '--market', '2');
    assert.strictEqual(wrote(part), 4, 'four hourly buckets of market 2 hold time in a three-hour range');
    const left = (await q('SELECT count(*)::int AS c FROM candles WHERE volume = 0 AND trade_count > 0 AND market_id <> 7'))[0].c;
    assert.ok(left > 4);
    assert.strictEqual(wrote(run('--resolution', '1h,4h')), left, 'the rest of the two resolutions');

    run('--drop-stale');
    assert.strictEqual((await q('SELECT count(*)::int AS c FROM candles WHERE market_id = 7'))[0].c, 0, '--drop-stale deletes it');
    assert.deepStrictEqual(await stored('trade_count > 0'), want);

    // From an empty candles table: the regular aggregation over every trade
    // (cursor at 0) and the script write the same rows.
    await ix.pool.query('TRUNCATE candles; UPDATE candle_aggregation SET last_trade_id = 0');
    await ix.aggregateCandles();
    const regular = await stored('TRUE');
    await ix.pool.query('TRUNCATE candles');
    run();
    assert.deepStrictEqual(await stored('TRUE'), regular, 'script = regular aggregation');
    assert.deepStrictEqual(regular, want);
  });
});
