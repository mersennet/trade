/**
 * 24h high and low of a market for the ticker: the highest and lowest price
 * that TRADED on its book in the last 24 hours (the same table and window as
 * volume24h / trades24h).
 *
 * From `trades`, not `candles`: candles also hold rows drawn from the oracle
 * and from other exchanges (trade_count = 0), prices that never traded here.
 *
 *   const getDayRange = createDayRangeReader({ db: pool });
 *   const { high24h, low24h } = await getDayRange(marketId); // human prices, or nulls
 */
const chain = require('./chain');
const { createSwrCache } = require('./swrCache');

const NO_DAY_RANGE = Object.freeze({ high24h: null, low24h: null });

// One index range scan (idx_trades_market_time: market_id, block_timestamp).
// `price` is the raw chain price (human × the market's priceScale); the scale
// is applied in dayRange(). Both columns are NULL when nothing traded.
const DAY_RANGE_SQL = `
  SELECT MAX(price) AS high, MIN(price) AS low
    FROM trades
   WHERE market_id = $1 AND block_timestamp > NOW() - interval '24 hours'`;

/**
 * One row { high, low } of chain prices (NUMERIC strings; null when nothing
 * traded) → human prices. Anything that is not a pair of positive prices with
 * high >= low gives nulls, so the header shows "-" and never a made-up number.
 */
function dayRange(marketId, row) {
  if (!row || row.high == null || row.low == null) return NO_DAY_RANGE;
  const high24h = chain.toHumanPrice(marketId, row.high);
  const low24h = chain.toHumanPrice(marketId, row.low);
  if (!(high24h > 0) || !(low24h > 0) || high24h < low24h) return NO_DAY_RANGE;
  return { high24h, low24h };
}

/**
 * Cached reader. A value younger than `ttlMs` is reused; an older one is
 * returned at once while one background read replaces it (swrCache), so a
 * request never adds a query of its own. A market nobody asked about for
 * `maxStaleMs` waits for a fresh read instead of serving an old range.
 * Only listed markets are read and kept: an arbitrary id costs nothing.
 */
function createDayRangeReader({
  db,
  ttlMs = 30_000, // the ticker broadcast's day figures use the same interval
  maxStaleMs = 5 * 60_000,
  now = Date.now,
  isListed = (id) => chain.MARKETS.some((m) => m.id === id),
}) {
  const readAt = new Map(); // marketId -> time of the last good read
  const cache = createSwrCache({
    ttlMs,
    now,
    fallback: NO_DAY_RANGE,
    load: async (marketId) => {
      const r = await db.query(DAY_RANGE_SQL, [marketId]);
      readAt.set(marketId, now());
      return dayRange(marketId, r.rows[0]);
    },
  });
  return async function getDayRange(marketId) {
    if (!isListed(marketId)) return NO_DAY_RANGE;
    const last = readAt.get(marketId);
    const tooOld = last == null || now() - last > maxStaleMs;
    return tooOld ? cache.refresh(marketId) : cache.get(marketId);
  };
}

module.exports = { dayRange, createDayRangeReader, NO_DAY_RANGE, DAY_RANGE_SQL };
