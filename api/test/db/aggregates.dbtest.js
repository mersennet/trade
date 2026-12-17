// The aggregate queries of the analytics, large-trades and competitions
// endpoints, run against a real Postgres (see ../../test-db.sh) holding the
// indexer's schema and synthetic fills, and compared with the same figures
// computed here in plain JavaScript from the same fills.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
global.fetch = async () => { throw new Error('offline (test)'); };
const pool = require('../../src/db/pool');
const chain = require('../../src/services/chain');
const analytics = require('../../src/services/accountAnalytics');
const largeTrades = require('../../src/services/largeTrades');
const sprint = require('../../src/services/sprint');

const INDEXER = path.join(__dirname, '..', '..', '..', 'indexer');
const NOW = Date.parse('2026-12-11T12:00:00Z'); // a Friday; the week began Mon 7 Dec
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const WEEK_START = Date.parse('2026-12-07T00:00:00Z');

// The live price scales (chain price = USD price x scale), so the division is exercised.
const MARKETS = [
  { id: 1, symbol: 'MRSN/USD', base: 'MRSN', priceScale: 100, usd: 0.6 },
  { id: 2, symbol: 'BTC/USD', base: 'BTC', priceScale: 1, usd: 47_000 },
  { id: 3, symbol: 'ETH/USD', base: 'ETH', priceScale: 1, usd: 1_450 },
  { id: 4, symbol: 'SOL/USD', base: 'SOL', priceScale: 100, usd: 59 },
  { id: 5, symbol: 'ARB/USD', base: 'ARB', priceScale: 10000, usd: 0.52 },
];
chain.MARKETS.length = 0;
chain.MARKETS.push(...MARKETS.map(({ usd, ...m }) => m));
chain.ALL_MARKETS.splice(0, chain.ALL_MARKETS.length, ...chain.MARKETS);

const addr = (n) => `0x${n.toString(16).padStart(40, '0')}`;
const PEOPLE = Array.from({ length: 12 }, (_, i) => addr(0xa000 + i));
const BOTS = Array.from({ length: 4 }, (_, i) => addr(0xb000 + i));
const VAULT = '0xe77f94c4bf7d6d2e2371afde440a0b9b8a567725';
const FORFEITED = addr(0xc000); // a person on the excluded list
const SYSTEM = '0x00000000000000000000000000000000000000ff';
const EXCLUDED = new Set([...BOTS, VAULT, FORFEITED]);
const isPerson = (a) => !a.startsWith('0x00000000000000000000000000000000000000') && !EXCLUDED.has(a);
const ARB_RELIST_BLOCK = 2_000; // ARB fills below this block carry the old listing's prices

// Deterministic pseudo-random numbers (mulberry32).
let seed = 20261211;
function rnd() {
  seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const pick = (list) => list[Math.floor(rnd() * list.length)];

/** 6,000 fills over the last 40 days, block numbers rising with time. */
function makeFills() {
  const fills = [];
  const N = 6_000;
  const everyone = [...PEOPLE, ...PEOPLE, ...BOTS, ...BOTS, VAULT, VAULT, FORFEITED, SYSTEM];
  for (let i = 0; i < N; i++) {
    const at = NOW - 40 * DAY + Math.floor(((i + rnd()) / N) * 40 * DAY);
    const m = pick(MARKETS);
    const taker = pick(everyone);
    // One fill in 40 is a wallet filling its own order.
    const maker = rnd() < 0.025 ? taker : pick(everyone);
    const usd = m.usd * (0.9 + rnd() * 0.2);
    const price = Math.max(1, Math.round(usd * m.priceScale));
    // Sizes from tiny to large, so the thresholds cut somewhere in the middle.
    const target = 10 ** (1.5 + rnd() * 4.2); // 30 to 500,000 USD
    const size = Math.max(1, Math.round(target / (price / m.priceScale)));
    // Old ARB fills at the old listing's absurd prices.
    const block = 100 + i;
    const old = m.id === 5 && block < ARB_RELIST_BLOCK;
    fills.push({
      block, at, marketId: m.id, taker, maker, side: rnd() < 0.5 ? 'buy' : 'sell',
      price: old ? price * 1_000_000 : price, size,
      notional: (old ? price * 1_000_000 : price) * size / m.priceScale,
      beforeRelist: old,
    });
  }
  return fills;
}
const FILLS = makeFills();
const live = (f) => !f.beforeRelist;
const close = (a, b, what) => assert.ok(Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(b)), `${what}: ${a} vs ${b}`);

test.before(async () => {
  await pool.query(fs.readFileSync(path.join(INDEXER, 'schema.sql'), 'utf8'));
  await pool.query(fs.readFileSync(path.join(INDEXER, 'migrations', '003_account_result_snapshots.sql'), 'utf8'));
  // Tables the indexer creates at run time (indexer/index.js), same definitions.
  await pool.query(`CREATE TABLE IF NOT EXISTS excluded_addresses (address TEXT PRIMARY KEY, reason TEXT, updated_at TIMESTAMPTZ DEFAULT NOW())`);
  await pool.query(`CREATE TABLE IF NOT EXISTS market_relists (market_id INT PRIMARY KEY, height BIGINT NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
  await pool.query(`CREATE TABLE IF NOT EXISTS weekly_sprint_awards (week_start DATE NOT NULL, address TEXT NOT NULL, rank INTEGER NOT NULL,
    volume NUMERIC(78,4) NOT NULL DEFAULT 0, points NUMERIC(20,4) NOT NULL, awarded_at TIMESTAMPTZ DEFAULT NOW(), PRIMARY KEY (week_start, address))`);
  await pool.query('TRUNCATE trades, excluded_addresses, market_relists, weekly_sprint_awards, account_result_snapshots');
  await pool.query(`INSERT INTO excluded_addresses (address, reason) SELECT UNNEST($1::text[]), 'bot'`, [[...EXCLUDED]]);
  await pool.query('INSERT INTO market_relists (market_id, height) VALUES (5, $1)', [ARB_RELIST_BLOCK]);
  for (let i = 0; i < FILLS.length; i += 1000) {
    const part = FILLS.slice(i, i + 1000);
    await pool.query(
      `INSERT INTO trades (block_number, block_timestamp, market_id, taker, maker, side, price, size)
       SELECT * FROM unnest($1::bigint[], $2::timestamptz[], $3::int[], $4::text[], $5::text[], $6::text[], $7::numeric[], $8::numeric[])`,
      [part.map((f) => f.block), part.map((f) => new Date(f.at).toISOString()), part.map((f) => f.marketId), part.map((f) => f.taker),
        part.map((f) => f.maker), part.map((f) => f.side), part.map((f) => String(f.price)), part.map((f) => String(f.size))]);
  }
  await pool.query('ANALYZE trades');
});
test.after(async () => { await pool.end(); });

// ---------------------------------------------------------------------------
// Account analytics
// ---------------------------------------------------------------------------

/** The analytics of `me` since `since` (ms or null), computed from the fills in memory. */
function referenceAnalytics(me, since) {
  const mine = FILLS.filter(live).filter((f) => (since == null || f.at >= since) && (f.taker === me || f.maker === me));
  const zero = () => ({ fills: 0, takerFills: 0, volume: 0, takerVolume: 0, buyVolume: 0 });
  const total = zero();
  const byDay = new Map();
  const byMarket = new Map();
  const byHour = new Map();
  let largest = 0;
  for (const f of mine) {
    const isTaker = f.taker === me; // one's own order counts once, as the taker
    const bought = isTaker ? f.side === 'buy' : f.side !== 'buy';
    const day = new Date(f.at).toISOString().slice(0, 10);
    const hour = new Date(f.at).getUTCHours();
    for (const [map, key] of [[null, null], [byDay, day], [byMarket, f.marketId], [byHour, hour]]) {
      const b = map ? (map.get(key) || map.set(key, zero()).get(key)) : total;
      b.fills += 1;
      b.volume += f.notional;
      if (isTaker) { b.takerFills += 1; b.takerVolume += f.notional; }
      if (bought) b.buyVolume += f.notional;
    }
    largest = Math.max(largest, f.notional);
  }
  return { total, byDay, byMarket, byHour, largest, count: mine.length };
}

for (const range of ['24h', '7d', '30d', 'all']) {
  test(`analytics, ${range}: totals, days, markets and hours equal the fills counted one by one`, async () => {
    for (const me of [PEOPLE[0], PEOPLE[5], PEOPLE[11]]) {
      const window = analytics.analyticsWindow({ range }, NOW);
      const got = await analytics.compute(me, window, NOW, pool);
      const ref = referenceAnalytics(me, window.since);
      assert.ok(ref.count > 0 || range === '24h', 'the synthetic wallet has fills');
      assert.equal(got.totals.fills, ref.total.fills);
      assert.equal(got.totals.takerFills, ref.total.takerFills);
      assert.equal(got.totals.makerFills, ref.total.fills - ref.total.takerFills);
      close(got.totals.volume, ref.total.volume, 'volume');
      close(got.totals.takerVolume, ref.total.takerVolume, 'taker volume');
      close(got.totals.makerVolume, ref.total.volume - ref.total.takerVolume, 'maker volume');
      close(got.totals.buyVolume, ref.total.buyVolume, 'buy volume');
      close(got.totals.sellVolume, ref.total.volume - ref.total.buyVolume, 'sell volume');
      if (ref.count) close(got.totals.largestFill, ref.largest, 'largest fill');
      // Days: every day of the answer, and no fill day missing from it.
      for (const d of got.byDay) {
        const r = ref.byDay.get(d.day) || { fills: 0, volume: 0, takerVolume: 0 };
        assert.equal(d.fills, r.fills, `${d.day} fills`);
        close(d.volume, r.volume, `${d.day} volume`);
        close(d.takerVolume, r.takerVolume, `${d.day} taker volume`);
      }
      for (const day of ref.byDay.keys()) assert.ok(got.byDay.some((d) => d.day === day), `${day} is in the answer`);
      assert.equal(got.byMarket.length, ref.byMarket.size);
      for (const m of got.byMarket) {
        assert.equal(m.fills, ref.byMarket.get(m.marketId).fills, `${m.symbol} fills`);
        close(m.volume, ref.byMarket.get(m.marketId).volume, `${m.symbol} volume`);
      }
      for (const h of got.byHour) {
        const r = ref.byHour.get(h.hour) || { fills: 0, volume: 0 };
        assert.equal(h.fills, r.fills, `hour ${h.hour} fills`);
        close(h.volume, r.volume, `hour ${h.hour} volume`);
      }
    }
  });
}

test('analytics: the taker volume of 7 days is the leaderboard\'s weekly volume (the indexer\'s rule: taker fills, relisted markets from their relist)', async () => {
  for (const me of [PEOPLE[1], PEOPLE[7]]) {
    const window = analytics.analyticsWindow({ range: '7d' }, NOW);
    const got = await analytics.compute(me, window, NOW, pool);
    // The leaderboard job's sum for one wallet (indexer/index.js updateLeaderboard), written out.
    const { rows: [lb] } = await pool.query(
      `SELECT COALESCE(SUM(price * size / ${chain.priceScaleSql('market_id')}), 0)::float8 AS volume, COUNT(*)::int AS trade_count
         FROM trades
        WHERE taker = $1 AND block_timestamp > $2::timestamptz
          AND NOT EXISTS (SELECT 1 FROM market_relists r WHERE r.market_id = trades.market_id AND trades.block_number < r.height)`,
      [me, new Date(window.since).toISOString()]);
    close(got.totals.takerVolume, lb.volume, 'taker volume vs leaderboard volume');
    assert.equal(got.totals.takerFills, lb.trade_count);
  }
});

test('analytics: a wallet that never traded, and the old ARB listing\'s fills are not counted', async () => {
  const none = await analytics.compute(addr(0xdead), analytics.analyticsWindow({ range: 'all' }, NOW), NOW, pool);
  assert.equal(none.totals.fills, 0);
  assert.equal(none.totals.volume, 0);
  assert.equal(none.mostTraded, null);
  const me = PEOPLE[0];
  const oldArb = FILLS.filter((f) => f.beforeRelist && (f.taker === me || f.maker === me));
  assert.ok(oldArb.length > 0, 'the wallet has fills on the old listing');
  const all = await analytics.compute(me, analytics.analyticsWindow({ range: 'all' }, NOW), NOW, pool);
  assert.equal(all.totals.fills, FILLS.filter((f) => f.taker === me || f.maker === me).length - oldArb.length);
  assert.ok(all.totals.volume < 1e9, 'no 1e6-times-too-large price in the sum');
});

test('analytics: a bot address gets the empty answer, marked automated, without the scan', async () => {
  const bot = [...BOTS][0];
  assert.ok(FILLS.some((f) => f.taker === bot || f.maker === bot), 'the bot has fills');
  const got = await analytics.compute(bot, analytics.analyticsWindow({ range: 'all' }, NOW), NOW, pool);
  assert.equal(got.automated, true);
  assert.equal(got.totals.fills, 0);
  const person = await analytics.compute(PEOPLE[0], analytics.analyticsWindow({ range: 'all' }, NOW), NOW, pool);
  assert.equal(person.automated, undefined);
});

test('analytics: the planner can serve both halves from the (taker, time) and (maker, time) indexes', async () => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SET LOCAL enable_seqscan = off');
    const { rows } = await client.query(`EXPLAIN ${analytics.analyticsSql()}`, [PEOPLE[0], new Date(NOW - 7 * DAY).toISOString()]);
    const plan = rows.map((r) => r['QUERY PLAN']).join('\n');
    assert.match(plan, /idx_trades_taker/);
    assert.match(plan, /idx_trades_maker/);
    assert.doesNotMatch(plan, /Seq Scan on trades/);
    await client.query('ROLLBACK');
  } finally { client.release(); }
});

// ---------------------------------------------------------------------------
// Large trades
// ---------------------------------------------------------------------------

const idOf = (f) => `${f.block}`; // one fill per block in the synthetic data
function referenceFeed({ marketId = null, minUsd = null, hours = 24, limit = 100 }) {
  const mins = Object.fromEntries(largeTrades.thresholds(chain.MARKETS).map((t) => [t.marketId, t.minUsd]));
  return FILLS.filter(live)
    .filter((f) => f.at >= NOW - hours * HOUR && (marketId == null || f.marketId === marketId))
    .filter((f) => f.notional >= (minUsd == null ? mins[f.marketId] : minUsd))
    .filter((f) => isPerson(f.taker) || isPerson(f.maker))
    .sort((a, b) => b.at - a.at || b.block - a.block)
    .slice(0, limit);
}

for (const filter of [
  { marketId: null, minUsd: null, hours: 24, limit: 100 },
  { marketId: null, minUsd: null, hours: 168, limit: 200 },
  { marketId: 2, minUsd: null, hours: 168, limit: 100 },
  { marketId: null, minUsd: 50_000, hours: 72, limit: 100 },
  { marketId: 4, minUsd: 1_000, hours: 48, limit: 25 },
]) {
  test(`large trades, ${JSON.stringify(filter)}: the same fills, newest first, each with a person as the trader`, async () => {
    const got = await largeTrades.computeFeed(filter, NOW, pool);
    const ref = referenceFeed(filter);
    assert.ok(ref.length > 0, 'the synthetic data has fills over the minimum');
    assert.deepEqual(got.trades.map((t) => String(t.block)), ref.map(idOf));
    got.trades.forEach((t, i) => {
      const f = ref[i];
      assert.ok(isPerson(t.trader), `${t.trader} is a person`);
      assert.equal(t.trader, isPerson(f.taker) ? f.taker : f.maker);
      assert.equal(t.role, isPerson(f.taker) ? 'taker' : 'maker');
      assert.equal(t.side, isPerson(f.taker) ? f.side : f.side === 'buy' ? 'sell' : 'buy');
      assert.equal(t.counterparty, isPerson(f.taker) && isPerson(f.maker) && f.maker !== f.taker ? f.maker : null);
      close(t.notional, f.notional, 'notional');
      close(t.price * t.size, f.notional, 'price x size');
      assert.equal(t.marketId, f.marketId);
    });
    assert.equal(got.thresholds.length, 5);
  });
}

test('large trades: no fill between two bots, the vault or a system account is ever listed', async () => {
  const got = await largeTrades.computeFeed({ marketId: null, minUsd: 1_000, hours: 168, limit: 200 }, NOW, pool);
  const botOnly = FILLS.filter(live).filter((f) => f.at >= NOW - 168 * HOUR && f.notional >= 1_000 && !isPerson(f.taker) && !isPerson(f.maker));
  assert.ok(botOnly.length > 20, 'the synthetic data has large fills without a person');
  const listed = new Set(got.trades.map((t) => t.block));
  for (const f of botOnly) assert.ok(!listed.has(f.block));
  for (const t of got.trades) assert.ok(![...EXCLUDED, SYSTEM].includes(t.trader));
});

test('large trades, last 24 hours: the ten largest fills by people and the twenty most active people', async () => {
  const got = await largeTrades.computeToday(NOW, pool);
  const day = FILLS.filter(live).filter((f) => f.at >= NOW - DAY);
  const largest = day.filter((f) => isPerson(f.taker) || isPerson(f.maker)).sort((a, b) => b.notional - a.notional || b.at - a.at).slice(0, 10);
  assert.deepEqual(got.largest.map((t) => String(t.block)), largest.map(idOf));
  const per = new Map();
  for (const f of day) {
    for (const a of f.taker === f.maker ? [f.taker] : [f.taker, f.maker]) {
      if (!isPerson(a)) continue;
      const p = per.get(a) || per.set(a, { fills: 0, volume: 0, largest: 0 }).get(a);
      p.fills += 1; p.volume += f.notional; p.largest = Math.max(p.largest, f.notional);
    }
  }
  const traders = [...per.entries()].sort((a, b) => b[1].volume - a[1].volume).slice(0, 20);
  assert.deepEqual(got.traders.map((t) => t.address), traders.map(([a]) => a));
  got.traders.forEach((t, i) => {
    assert.equal(t.rank, i + 1);
    assert.equal(t.fills, traders[i][1].fills);
    close(t.volume, traders[i][1].volume, 'volume');
    close(t.largestFill, traders[i][1].largest, 'largest fill');
  });
});

test('large trades: each market\'s fills come through the (market, time) index', async () => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SET LOCAL enable_seqscan = off');
    const t = largeTrades.thresholds(chain.MARKETS);
    const { rows } = await client.query(`EXPLAIN ${largeTrades.feedSql()}`, [t.map((x) => x.marketId), t.map((x) => x.minUsd), new Date(NOW - DAY).toISOString(), 100]);
    const plan = rows.map((r) => r['QUERY PLAN']).join('\n');
    assert.match(plan, /idx_trades_market_time/);
    assert.doesNotMatch(plan, /Seq Scan on trades/);
    await client.query('ROLLBACK');
  } finally { client.release(); }
});

// ---------------------------------------------------------------------------
// Weekly sprint
// ---------------------------------------------------------------------------

/** This week's volume per person, both sides of every fill, as /points/sprint counts it. */
function referenceStandings() {
  const per = new Map();
  for (const f of FILLS) {
    if (f.at < WEEK_START) continue;
    for (const a of [f.taker, f.maker]) { // one's own order counts on both sides, as the sprint always has
      if (!isPerson(a)) continue;
      const p = per.get(a) || per.set(a, { volume: 0, trades: 0 }).get(a);
      p.volume += f.notional; p.trades += 1;
    }
  }
  return [...per.entries()].sort((a, b) => b[1].volume - a[1].volume).map(([address, v], i) => ({ rank: i + 1, address, ...v }));
}

test('sprint: the standings of the running week are every person\'s volume since Monday 00:00 UTC, both sides of each fill', async () => {
  const got = await sprint.computeStandings(NOW, pool);
  const ref = referenceStandings();
  assert.equal(ref.length, PEOPLE.length);
  assert.deepEqual(got.map((s) => s.address), ref.map((s) => s.address));
  got.forEach((s, i) => { assert.equal(s.trades, ref[i].trades); close(s.volume, ref[i].volume, `${s.address} volume`); });
  assert.ok(!got.some((s) => EXCLUDED.has(s.address) || s.address === SYSTEM));
});

test('sprint: past winners per week, newest first; an empty week\'s marker and a forfeited winner are left out', async () => {
  await pool.query(`INSERT INTO weekly_sprint_awards (week_start, address, rank, volume, points) VALUES
    ('2026-11-30', $1, 1, 18295118, 3000), ('2026-11-30', $2, 2, 2230468.47, 2000), ('2026-11-30', $3, 3, 1831059.8856, 1000),
    ('2026-11-23', 'none', 0, 0, 0),
    ('2026-11-16', $2, 1, 500000, 3000), ('2026-11-16', $4, 2, 400000, 2000), ('2026-11-16', $1, 3, 300000, 1000)`,
  [PEOPLE[0], PEOPLE[1], PEOPLE[2], FORFEITED]);
  const weeks = await sprint.computeWinners(pool);
  assert.deepEqual(weeks.map((w) => w.weekStart), ['2026-11-30', '2026-11-16']);
  assert.deepEqual(weeks[0].winners.map((w) => [w.rank, w.address, w.volume, w.points]), [[1, PEOPLE[0], 18295118, 3000], [2, PEOPLE[1], 2230468.47, 2000], [3, PEOPLE[2], 1831059.8856, 1000]]);
  assert.deepEqual(weeks[1].winners.map((w) => [w.rank, w.address]), [[1, PEOPLE[1]], [3, PEOPLE[0]]]);
});

test('sprint: the board by result reads each wallet\'s snapshot at the week\'s start and its latest', async () => {
  const standings = await sprint.computeStandings(NOW, pool);
  const [a, b, c, d] = standings.map((s) => s.address);
  const at = (t) => new Date(Date.parse(t)).toISOString();
  const rowsToInsert = [
    // a: a snapshot before the week (the baseline), others during it, the latest decides.
    [a, at('2026-12-06T23:00:00Z'), at('2026-12-06T23:56:00Z'), 1000], [a, at('2026-12-09T10:00:00Z'), at('2026-12-09T10:56:00Z'), 5000], [a, at('2026-12-11T11:00:00Z'), at('2026-12-11T11:56:00Z'), 1250.5],
    // b: an old snapshot long before the week and one inside it: a loss.
    [b, at('2026-11-20T08:00:00Z'), at('2026-11-20T08:10:00Z'), 300], [b, at('2026-12-11T11:00:00Z'), at('2026-12-11T11:50:00Z'), -700],
    // c: history starts inside the week: measured from its first snapshot.
    [c, at('2026-12-10T17:00:00Z'), at('2026-12-10T17:57:00Z'), 40], [c, at('2026-12-11T11:00:00Z'), at('2026-12-11T11:56:00Z'), 100],
    // d: no snapshot at all.
  ];
  for (const [address, hour, takenAt, result] of rowsToInsert) {
    await pool.query('INSERT INTO account_result_snapshots (address, hour, result, equity, deposited, withdrawn, taken_at) VALUES ($1, $2, $3, $3, 0, 0, $4)', [address, hour, result, takenAt]);
  }
  const board = await sprint.computeResults(standings, NOW, pool);
  const row = (x) => board.rows.find((r) => r.address === x);
  assert.equal(board.eligible, standings.filter((s) => s.volume >= 10_000).length);
  assert.equal(board.unmeasured, board.eligible - 3);
  assert.deepEqual([row(a).result, row(a).partial, row(a).since], [250.5, false, '2026-12-07T00:00:00.000Z']);
  assert.deepEqual([row(b).result, row(b).partial], [-1000, false]);
  assert.deepEqual([row(c).result, row(c).partial, row(c).since], [60, true, '2026-12-10T17:57:00.000Z']);
  assert.equal(row(d), undefined);
  assert.deepEqual(board.rows.map((r) => r.address), [a, c, b]);
  assert.equal(board.updatedAt, '2026-12-11T11:56:00.000Z');
  assert.equal(board.historyShort, false);
  assert.equal(board.historySince, '2026-11-20T08:10:00.000Z');
  const o = sprint.shapeOverview({ standings, byResult: board, past: [], address: c, now: NOW });
  assert.equal(o.viewer.result.rank, 2);
  assert.equal(o.viewer.volume.rank, 3);
});
