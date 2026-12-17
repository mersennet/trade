/**
 * Stale-while-revalidate cache for slow per-market figures (open interest, 24h
 * volume): a stale value is returned at once while one background load
 * replaces it, so a refresh that runs every block never waits on a heavy sum.
 * Only the very first read of a key waits for its load. A failed load keeps
 * the old value (or `fallback` when there is none).
 *
 *   const oi = createSwrCache({ ttlMs: 30_000, load: (id) => heavySum(id), fallback: { oi: 0 } });
 *   const v = await oi.get(marketId);
 */
function createSwrCache({ ttlMs, load, fallback = null, now = Date.now }) {
  const entries = new Map(); // key -> { value, ts }
  const inflight = new Map(); // key -> Promise

  function refresh(key, ...args) {
    if (inflight.has(key)) return inflight.get(key);
    const p = Promise.resolve()
      .then(() => load(key, ...args))
      .then((value) => { entries.set(key, { value, ts: now() }); return value; })
      .catch(() => (entries.has(key) ? entries.get(key).value : fallback))
      .finally(() => inflight.delete(key));
    inflight.set(key, p);
    return p;
  }

  async function get(key, ...args) {
    const e = entries.get(key);
    if (!e) return refresh(key, ...args);
    if (now() - e.ts >= ttlMs) refresh(key, ...args);
    return e.value;
  }

  return { get, refresh };
}

module.exports = { createSwrCache };
