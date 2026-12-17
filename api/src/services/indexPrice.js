/**
 * The outside market's price of each listed asset, shown next to the mark as "Index".
 * Display only: the chain knows no outside price, nothing is margined or liquidated by it.
 * One request for all assets every 15 s at most, and only while somebody asks; Binance's
 * USDT pairs, Coinbase's USD prices when Binance does not answer. MRSN has no outside listing.
 */
const chain = require('./chain');

const TTL_MS = 15_000;
const STALE_MS = 120_000;
let cache = { at: 0, prices: {} };
let inflight = null;

async function getJson(url) {
  const c = new AbortController();
  const t = setTimeout(() => c.abort(), 4000);
  try {
    const r = await fetch(url, { signal: c.signal });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await r.json();
  } finally { clearTimeout(t); }
}

/** { BTC: 45075.9, ... } for `bases`, from one source at a time. Exported for tests. */
async function readPrices(bases, get = getJson) {
  try {
    const symbols = encodeURIComponent(JSON.stringify(bases.map((b) => `${b}USDT`)));
    const rows = await get(`https://api.binance.com/api/v3/ticker/price?symbols=${symbols}`);
    const out = {};
    for (const r of rows) { const p = Number(r.price); if (p > 0) out[String(r.symbol).replace(/USDT$/, '')] = p; }
    if (Object.keys(out).length) return out;
    throw new Error('no prices');
  } catch {
    const d = await get('https://api.coinbase.com/v2/exchange-rates?currency=USD');
    const out = {};
    for (const b of bases) { const rate = Number(d?.data?.rates?.[b]); if (rate > 0) out[b] = 1 / rate; }
    return out;
  }
}

/** { prices: { marketId: usd }, at }. A market without an outside price, or one older than two minutes, is left out. */
async function indexPrices() {
  const listed = chain.MARKETS.filter((m) => m.base !== 'MRSN');
  if (Date.now() - cache.at > TTL_MS && listed.length) {
    inflight = inflight || readPrices(listed.map((m) => m.base))
      .then((prices) => { cache = { at: Date.now(), prices }; })
      .catch(() => { /* keep the last ones until they are stale */ })
      .finally(() => { inflight = null; });
    await inflight;
  }
  const prices = {};
  if (Date.now() - cache.at <= STALE_MS) for (const m of listed) if (cache.prices[m.base]) prices[m.id] = cache.prices[m.base];
  return { prices, at: cache.at || null };
}

module.exports = { indexPrices, readPrices };
