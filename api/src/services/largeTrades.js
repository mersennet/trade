/**
 * Large trades by people (the terminal's /whales page).
 *
 * "People" are the wallets the leaderboard, the points and the stats count:
 * everything except the `excluded_addresses` table (the network's market-making
 * and taker bots, the Maker Vault, forfeited wallets; written by the indexer)
 * and the legacy zero-prefixed system accounts. A fill is listed when its taker
 * or its maker is a person; most fills have a bot on the other side.
 *
 * "Large" is a USD notional (price x size at USD-quoted prices) at or above a
 * minimum per market, because the markets trade in very different sizes: one
 * BTC lot is about 47,000 USD, a typical SOL fill a few hundred. The defaults
 * below sit near the 90th percentile of people's fills per market (measured
 * 11 Dec 2026); WHALE_MIN_USD overrides them ("BTC=250000,ETH=20000,*=10000").
 * A request can ask for one minimum for every market instead (?min=).
 *
 * Fills of a market from before its relisting carry the old listing's prices
 * and are left out.
 */
const pool = require('../db/pool');
const chain = require('./chain');
const { createTtlCache } = require('./ttlCache');

const DEFAULT_MIN_USD = { BTC: 100_000, ETH: 15_000, MRSN: 25_000, SOL: 5_000, ARB: 7_500, '*': 10_000 };
/** A request's own minimum cannot go below this: the feed is for large trades, not a dump of the table. */
const MIN_FLOOR_USD = 1_000;
const MAX_HOURS = 168;
const HOUR_MS = 3_600_000;

const round = (n, d = 4) => Math.round((Number(n) || 0) * 10 ** d) / 10 ** d;
const iso = (t) => new Date(t).toISOString();
const toSize = (raw) => { try { return Number(BigInt(String(raw))); } catch { return Number(raw) || 0; } };

// ---------------------------------------------------------------------------
// Pure parts (tested in test/largeTrades.test.js)
// ---------------------------------------------------------------------------

/** "BTC=250000,ETH=20000,*=10000" -> { BTC: 250000, ETH: 20000, '*': 10000 }; bad entries are ignored. */
function parseMinimums(text) {
  const out = {};
  for (const part of String(text || '').split(',')) {
    const [key, value] = part.split('=').map((s) => s.trim());
    const n = Number(value);
    if (key && Number.isFinite(n) && n > 0) out[key.toUpperCase()] = n;
  }
  return out;
}

/** The minimum per listed market: [{ marketId, symbol, minUsd }]. */
function thresholds(markets, overrides = {}) {
  const table = { ...DEFAULT_MIN_USD, ...overrides };
  return (markets || []).map((m) => ({
    marketId: Number(m.id),
    symbol: m.symbol,
    minUsd: table[String(m.base || '').toUpperCase()] ?? table['*'],
  }));
}

/**
 * What a feed request asks for.
 *   market  a market id (default: every listed market)
 *   min     one USD minimum for every market (default: the per-market minimums);
 *           `min_value` is accepted as the older name
 *   hours   how far back, 1 to 168 (default 24)
 *   limit   rows, 1 to 200 (default 100)
 * Returns { marketId, minUsd, hours, limit } or { error }.
 */
function feedQuery(query, markets) {
  const q = query || {};
  let marketId = null;
  if (q.market != null && q.market !== '' && String(q.market).toLowerCase() !== 'all') {
    marketId = Number(q.market);
    if (!Number.isInteger(marketId) || !(markets || []).some((m) => Number(m.id) === marketId)) return { error: 'market must be the id of a listed market' };
  }
  let minUsd = null;
  const rawMin = q.min ?? q.min_value;
  if (rawMin != null && rawMin !== '') {
    minUsd = Number(rawMin);
    if (!Number.isFinite(minUsd) || minUsd < MIN_FLOOR_USD || minUsd > 1e12) return { error: `min must be a USD amount of at least ${MIN_FLOOR_USD}` };
  }
  let hours = 24;
  if (q.hours != null && q.hours !== '') {
    hours = Number(q.hours);
    if (!Number.isInteger(hours) || hours < 1 || hours > MAX_HOURS) return { error: `hours must be a whole number from 1 to ${MAX_HOURS}` };
  }
  let limit = 100;
  if (q.limit != null && q.limit !== '') {
    limit = Number(q.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) return { error: 'limit must be a whole number from 1 to 200' };
  }
  return { marketId, minUsd, hours, limit };
}

/**
 * One fill as the feed shows it. The trader is the person on the fill: the
 * taker when the taker is a person, otherwise the maker. `side` is the side
 * the trader took (the stored side is the taker's; the maker's is the
 * opposite). When both sides are people the maker is the counterparty.
 *   row  { id, block_number, block_timestamp, market_id, taker, maker, side,
 *          price, size, notional, taker_person, maker_person }
 */
function shapeTrade(row, markets = []) {
  const takerIsPerson = row.taker_person !== false;
  const takerSide = row.side === 'sell' ? 'sell' : 'buy';
  const m = markets.find((x) => Number(x.id) === Number(row.market_id));
  return {
    id: String(row.id),
    time: iso(row.block_timestamp),
    block: Number(row.block_number),
    marketId: Number(row.market_id),
    symbol: m ? m.symbol : `Market #${row.market_id}`,
    trader: takerIsPerson ? row.taker : row.maker,
    role: takerIsPerson ? 'taker' : 'maker',
    side: takerIsPerson ? takerSide : takerSide === 'buy' ? 'sell' : 'buy',
    counterparty: takerIsPerson && row.maker_person === true && row.maker !== row.taker ? row.maker : null,
    price: chain.toHumanPrice(row.market_id, row.price),
    size: toSize(row.size),
    notional: round(row.notional),
  };
}

/** The most active traders: [{ rank, address, fills, volume, largestFill, lastFill }]. */
function shapeTraders(rows) {
  return (rows || []).map((r, i) => ({
    rank: i + 1,
    address: r.address,
    fills: Number(r.fills) || 0,
    volume: round(r.volume),
    largestFill: round(r.largest),
    lastFill: r.last_at ? iso(r.last_at) : null,
  }));
}

// ---------------------------------------------------------------------------
// Database
// ---------------------------------------------------------------------------

/** SQL condition: the address in `col` is a person (not a bot, the vault, an excluded wallet or a system account). */
function personSql(col) {
  return `(${col} NOT LIKE '0x00000000000000000000000000000000000000%'
           AND NOT EXISTS (SELECT 1 FROM excluded_addresses x WHERE x.address = ${col}))`;
}
const BEFORE_RELIST = 'EXISTS (SELECT 1 FROM market_relists r WHERE r.market_id = t.market_id AND t.block_number < r.height)';
const notionalSql = () => `t.price * t.size / ${chain.priceScaleSql('t.market_id')}`;

/**
 * The feed, newest first. $1 = market ids, $2 = the minimum of each (same
 * order), $3 = start of the window, $4 = rows. Each market's fills are read
 * through idx_trades_market_time (market_id, block_timestamp).
 */
function feedSql() {
  return `
    SELECT t.id, t.block_number, t.block_timestamp, t.market_id, t.taker, t.maker, t.side, t.price, t.size,
           (${notionalSql()})::float8 AS notional,
           ${personSql('t.taker')} AS taker_person,
           ${personSql('t.maker')} AS maker_person
      FROM unnest($1::int[], $2::numeric[]) AS th(market_id, min_usd)
      JOIN trades t ON t.market_id = th.market_id
     WHERE t.block_timestamp >= $3::timestamptz
       AND ${notionalSql()} >= th.min_usd
       AND NOT ${BEFORE_RELIST}
       AND (${personSql('t.taker')} OR ${personSql('t.maker')})
     ORDER BY t.block_timestamp DESC, t.id DESC
     LIMIT $4`;
}

/** The largest fills by people in the window. $1 = market ids, $2 = start of the window, $3 = rows. */
function largestSql() {
  return `
    SELECT t.id, t.block_number, t.block_timestamp, t.market_id, t.taker, t.maker, t.side, t.price, t.size,
           (${notionalSql()})::float8 AS notional,
           ${personSql('t.taker')} AS taker_person,
           ${personSql('t.maker')} AS maker_person
      FROM trades t
     WHERE t.market_id = ANY($1::int[])
       AND t.block_timestamp >= $2::timestamptz
       AND NOT ${BEFORE_RELIST}
       AND (${personSql('t.taker')} OR ${personSql('t.maker')})
     ORDER BY notional DESC, t.block_timestamp DESC
     LIMIT $3`;
}

/**
 * The people who traded the most in the window, by volume. A fill counts for
 * its taker and for its maker (as in the weekly sprint); a fill of one's own
 * order counts once. $1 = market ids, $2 = start of the window, $3 = rows.
 */
function tradersSql() {
  return `
    SELECT s.address, COUNT(*)::int AS fills, SUM(s.notional)::float8 AS volume,
           MAX(s.notional)::float8 AS largest, MAX(s.at) AS last_at
      FROM (
        SELECT t.taker AS address, ${notionalSql()} AS notional, t.block_timestamp AS at
          FROM trades t
         WHERE t.market_id = ANY($1::int[]) AND t.block_timestamp >= $2::timestamptz AND NOT ${BEFORE_RELIST}
        UNION ALL
        SELECT t.maker, ${notionalSql()}, t.block_timestamp
          FROM trades t
         WHERE t.market_id = ANY($1::int[]) AND t.block_timestamp >= $2::timestamptz AND NOT ${BEFORE_RELIST}
           AND t.maker <> t.taker
      ) s
     WHERE ${personSql('s.address')}
     GROUP BY s.address
     ORDER BY volume DESC
     LIMIT $3`;
}

const currentThresholds = () => thresholds(chain.MARKETS, parseMinimums(process.env.WHALE_MIN_USD));

async function computeFeed(filter, now = Date.now(), db = pool) {
  const all = currentThresholds();
  const chosen = all.filter((t) => filter.marketId == null || t.marketId === filter.marketId);
  const { rows } = chosen.length === 0 ? { rows: [] } : await db.query(feedSql(), [
    chosen.map((t) => t.marketId),
    chosen.map((t) => (filter.minUsd == null ? t.minUsd : filter.minUsd)),
    iso(now - filter.hours * HOUR_MS),
    filter.limit,
  ]);
  return {
    trades: rows.map((r) => shapeTrade(r, chain.MARKETS)),
    thresholds: all,
    filter: { market: filter.marketId, minUsd: filter.minUsd, hours: filter.hours, limit: filter.limit },
    generatedAt: iso(now),
  };
}

async function computeToday(now = Date.now(), db = pool) {
  const ids = chain.MARKETS.map((m) => Number(m.id));
  const since = iso(now - 24 * HOUR_MS);
  // One after the other: two scans of a day of fills on one connection.
  const largest = await db.query(largestSql(), [ids, since, 10]);
  const traders = await db.query(tradersSql(), [ids, since, 20]);
  return {
    since,
    hours: 24,
    largest: largest.rows.map((r) => shapeTrade(r, chain.MARKETS)),
    traders: shapeTraders(traders.rows),
    generatedAt: iso(now),
  };
}

// The page polls the feed every 15 seconds; every viewer with the same filter shares one query.
const feedCache = createTtlCache({ ttlMs: 15_000, max: 200 });
const todayCache = createTtlCache({ ttlMs: 60_000, max: 1 });
const feed = (filter) => feedCache.get(`${filter.marketId}:${filter.minUsd}:${filter.hours}:${filter.limit}`, () => computeFeed(filter));
const today = () => todayCache.get('today', () => computeToday());

module.exports = {
  feed, today, computeFeed, computeToday, feedSql, largestSql, tradersSql, personSql,
  feedQuery, thresholds, parseMinimums, shapeTrade, shapeTraders,
  DEFAULT_MIN_USD, MIN_FLOOR_USD, MAX_HOURS,
};
