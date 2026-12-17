/**
 * A wallet's own trading activity, aggregated from its fills in the `trades`
 * table: volume and number of fills per day, per market and per hour of the
 * day, the taker and maker shares, the buy and sell sides. Read by
 * GET /api/v1/account/:address/analytics (the terminal's /analytics page).
 *
 * How a fill is counted:
 *   - once per fill, for the wallet that asks: as the taker, or as the maker of
 *     somebody else's order. A fill of the wallet's own order (taker = maker)
 *     counts once, as the taker (the rule of the fills export);
 *   - notional = price x size at USD-quoted prices (the market's price scale
 *     divided out);
 *   - fills of a market from before its relisting are left out: they carry the
 *     old listing's prices. The leaderboard leaves them out too, so the taker
 *     volume here is the leaderboard's volume for the same window.
 *
 * Nothing is estimated. No fee is stored per fill on any chain, so a total of
 * fees paid exists only where the order book charges none (then it is 0).
 */
const pool = require('../db/pool');
const chain = require('./chain');
const { FEES_CHARGED } = require('./feeTiers');
const { RANGE_MS } = require('./accountResults');
const { createTtlCache } = require('./ttlCache');

const DAY_MS = 86_400_000;
const DEFAULT_RANGE = '30d';
const round = (n, d = 4) => Math.round((Number(n) || 0) * 10 ** d) / 10 ** d;
const iso = (t) => new Date(t).toISOString();
const dayOf = (t) => iso(t).slice(0, 10);

// ---------------------------------------------------------------------------
// Pure parts (tested in test/accountAnalytics.test.js)
// ---------------------------------------------------------------------------

/**
 * The window a request asks for: ?range=24h|7d|30d|all (default 30d).
 * Returns { range, since: ms or null } or { error }.
 */
function analyticsWindow(query, now = Date.now()) {
  const raw = query && query.range;
  const range = raw == null || raw === '' ? DEFAULT_RANGE : String(raw).toLowerCase();
  if (!Object.prototype.hasOwnProperty.call(RANGE_MS, range)) return { error: `range must be one of ${Object.keys(RANGE_MS).join(', ')}` };
  return { range, since: RANGE_MS[range] == null ? null : now - RANGE_MS[range] };
}

/** Percentage of `whole` that `part` is, one decimal; null when there is no whole. */
function share(part, whole) {
  return whole > 0 ? Math.round((part / whole) * 1000) / 10 : null;
}

function emptyBucket() {
  return { fills: 0, takerFills: 0, makerFills: 0, volume: 0, takerVolume: 0, makerVolume: 0, buyVolume: 0, sellVolume: 0 };
}

/** One aggregate row of the query as numbers: maker and sell figures are what is left of the totals. */
function bucketOf(row) {
  const fills = Number(row.fills) || 0;
  const takerFills = Number(row.taker_fills) || 0;
  const volume = Number(row.volume) || 0;
  const takerVolume = Number(row.taker_volume) || 0;
  const buyVolume = Number(row.buy_volume) || 0;
  return {
    fills,
    takerFills,
    makerFills: fills - takerFills,
    volume: round(volume),
    takerVolume: round(takerVolume),
    makerVolume: round(volume - takerVolume),
    buyVolume: round(buyVolume),
    sellVolume: round(volume - buyVolume),
  };
}

/**
 * Every UTC day from `from` to `to` (YYYY-MM-DD, both included), oldest first,
 * with the buckets that exist and zeros for the days without a fill.
 */
function fillDays(byDay, from, to) {
  const out = [];
  const start = Date.parse(`${from}T00:00:00Z`);
  const end = Date.parse(`${to}T00:00:00Z`);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return out;
  for (let t = start; t <= end; t += DAY_MS) {
    const day = dayOf(t);
    out.push({ day, ...(byDay.get(day) || emptyBucket()) });
  }
  return out;
}

/**
 * The response body from the aggregate rows.
 *   rows     the query's rows: { kind: 'day'|'market'|'hour', day, market_id, hour,
 *            fills, taker_fills, volume, taker_volume, buy_volume, largest, first_at, last_at }
 *   since    start of the window (ms) or null for all time
 *   markets  [{ id, symbol }] for the market names
 * The totals are the sum of the day rows (each fill is in exactly one day).
 */
function shapeAnalytics(rows, { address, range, since = null, now = Date.now(), markets = [], feesCharged = false } = {}) {
  const days = new Map();
  const perMarket = [];
  const hours = Array.from({ length: 24 }, (_, hour) => ({ hour, ...emptyBucket() }));
  let largest = 0;
  let first = null;
  let last = null;
  for (const row of rows || []) {
    const b = bucketOf(row);
    if (row.kind === 'day') {
      days.set(String(row.day), b);
      largest = Math.max(largest, Number(row.largest) || 0);
      const f = row.first_at == null ? NaN : new Date(row.first_at).getTime();
      const l = row.last_at == null ? NaN : new Date(row.last_at).getTime();
      if (Number.isFinite(f) && (first == null || f < first)) first = f;
      if (Number.isFinite(l) && (last == null || l > last)) last = l;
    } else if (row.kind === 'market') {
      const id = Number(row.market_id);
      const m = markets.find((x) => Number(x.id) === id);
      perMarket.push({ marketId: id, symbol: m ? m.symbol : `Market #${id}`, ...b });
    } else if (row.kind === 'hour') {
      const h = Number(row.hour);
      if (Number.isInteger(h) && h >= 0 && h < 24) hours[h] = { hour: h, ...b };
    }
  }

  const totals = emptyBucket();
  for (const b of days.values()) for (const k of Object.keys(totals)) totals[k] += b[k];
  for (const k of Object.keys(totals)) totals[k] = k.endsWith('Fills') || k === 'fills' ? totals[k] : round(totals[k]);

  // The chart's days: the window's own days, or from the first fill for all time.
  const today = dayOf(now);
  const firstDay = since != null ? dayOf(since) : days.size ? [...days.keys()].sort()[0] : today;
  const byDay = fillDays(days, firstDay, today);

  const byMarket = perMarket
    .sort((a, b) => b.volume - a.volume || b.fills - a.fills || a.marketId - b.marketId)
    .map((m) => ({ ...m, share: share(m.volume, totals.volume) }));
  const top = byMarket[0] && byMarket[0].fills > 0 ? byMarket[0] : null;
  // Busiest hour: the most fills; between equals the larger volume, then the earlier hour.
  const busiest = hours.reduce((best, h) => (h.fills > best.fills || (h.fills === best.fills && h.volume > best.volume) ? h : best), hours[0]);

  return {
    address: String(address || '').toLowerCase(),
    range,
    since: since == null ? null : iso(since),
    until: iso(now),
    totals: {
      ...totals,
      takerShare: share(totals.takerVolume, totals.volume),
      makerShare: share(totals.makerVolume, totals.volume),
      averageFill: totals.fills > 0 ? round(totals.volume / totals.fills) : null,
      largestFill: totals.fills > 0 ? round(largest) : null,
      firstFill: first == null ? null : iso(first),
      lastFill: last == null ? null : iso(last),
      activeDays: [...days.values()].filter((b) => b.fills > 0).length,
    },
    byDay,
    byMarket,
    byHour: hours,
    mostTraded: top ? { marketId: top.marketId, symbol: top.symbol, volume: top.volume, fills: top.fills, share: top.share } : null,
    busiestHour: busiest.fills > 0 ? { hour: busiest.hour, fills: busiest.fills, volume: busiest.volume } : null,
    // No fee is stored per fill. Where the order book charges none the total is 0;
    // where it charges one there is no exact figure to give, so none is given.
    fees: feesCharged ? { charged: true, paid: null } : { charged: false, paid: 0 },
  };
}

// ---------------------------------------------------------------------------
// Database
// ---------------------------------------------------------------------------

/** The aggregate query. $1 = address (lower-case), $2 = start of the window ('-infinity' for all time). */
function analyticsSql() {
  const scale = chain.priceScaleSql('t.market_id');
  // A market's fills from before its relisting (market_relists, written by the indexer).
  const beforeRelist = 'EXISTS (SELECT 1 FROM market_relists r WHERE r.market_id = t.market_id AND t.block_number < r.height)';
  return `
    WITH fills AS (
      -- The wallet as the taker: index idx_trades_taker (taker, block_timestamp).
      SELECT t.block_timestamp AS at, t.market_id, TRUE AS is_taker, (t.side = 'buy') AS bought,
             t.price * t.size / ${scale} AS notional
        FROM trades t
       WHERE t.taker = $1 AND t.block_timestamp >= $2::timestamptz AND NOT ${beforeRelist}
      UNION ALL
      -- The wallet as the maker of somebody else's order: index idx_trades_maker
      -- (maker, block_timestamp). The stored side is the taker's, so the maker
      -- bought when the taker sold.
      SELECT t.block_timestamp, t.market_id, FALSE, (t.side <> 'buy'),
             t.price * t.size / ${scale}
        FROM trades t
       WHERE t.maker = $1 AND t.taker <> $1 AND t.block_timestamp >= $2::timestamptz AND NOT ${beforeRelist}
    )
    -- One pass over the fills, three groupings: per UTC day, per market, per UTC
    -- hour of the day. GROUPING() tells which one a row belongs to.
    SELECT CASE GROUPING(f.day, f.market_id, f.hour) WHEN 3 THEN 'day' WHEN 5 THEN 'market' ELSE 'hour' END AS kind,
           f.day, f.market_id, f.hour,
           COUNT(*)::int AS fills,
           (COUNT(*) FILTER (WHERE f.is_taker))::int AS taker_fills,
           COALESCE(SUM(f.notional), 0)::float8 AS volume,
           COALESCE(SUM(f.notional) FILTER (WHERE f.is_taker), 0)::float8 AS taker_volume,
           COALESCE(SUM(f.notional) FILTER (WHERE f.bought), 0)::float8 AS buy_volume,
           MAX(f.notional)::float8 AS largest,
           MIN(f.at) AS first_at, MAX(f.at) AS last_at
      FROM (SELECT fills.*,
                   to_char(fills.at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day,
                   EXTRACT(HOUR FROM fills.at AT TIME ZONE 'UTC')::int AS hour
              FROM fills) f
     GROUP BY GROUPING SETS ((f.day), (f.market_id), (f.hour))`;
}

// The trading bots and the vault are not people: their fills run into the
// millions and nobody opens this page as one of them, so they get the empty
// answer (marked `automated`) without the scan.
// The list is short and changes rarely: read whole, kept five minutes.
const automatedCache = createTtlCache({ ttlMs: 300_000, max: 1 });
async function isAutomated(addr, db = pool) {
  const load = async () => new Set((await db.query('SELECT address FROM excluded_addresses')).rows.map((r) => String(r.address).toLowerCase()));
  const set = db === pool ? await automatedCache.get('all', load) : await load();
  return set.has(addr);
}

async function compute(address, window, now = Date.now(), db = pool) {
  const addr = String(address).toLowerCase();
  if (await isAutomated(addr, db)) {
    return { ...shapeAnalytics([], { address: addr, range: window.range, since: window.since, now, markets: chain.ALL_MARKETS, feesCharged: FEES_CHARGED }), automated: true };
  }
  const { rows } = await db.query(analyticsSql(), [addr, window.since == null ? '-infinity' : iso(window.since)]);
  return shapeAnalytics(rows, { address: addr, range: window.range, since: window.since, now, markets: chain.ALL_MARKETS, feesCharged: FEES_CHARGED });
}

// One computation per wallet and range per minute, whoever asks.
const cache = createTtlCache({ ttlMs: 60_000, max: 400 });
function analytics(address, window) {
  const addr = String(address).toLowerCase();
  return cache.get(`${addr}:${window.range}`, () => compute(addr, window));
}

module.exports = { analytics, compute, analyticsSql, analyticsWindow, shapeAnalytics, fillDays, bucketOf, share, DEFAULT_RANGE };
