/**
 * A small cache for aggregates that are asked for per wallet or per filter:
 * a value is computed at most once per `ttlMs` per key, callers that arrive
 * while it is being computed share the same promise, and at most `max` keys
 * are kept (the one written longest ago goes first), so a crawl over many
 * addresses cannot grow it without bound. A failed load is not cached.
 *
 *   const cache = createTtlCache({ ttlMs: 60_000, max: 500 });
 *   const value = await cache.get(`${address}:${range}`, () => heavyQuery());
 */
function createTtlCache({ ttlMs, max = 500, now = Date.now }) {
  const entries = new Map(); // key -> { at, promise }; insertion order = age

  function get(key, load) {
    const hit = entries.get(key);
    if (hit && now() - hit.at < ttlMs) return hit.promise;
    const promise = Promise.resolve().then(load);
    const entry = { at: now(), promise };
    entries.delete(key);
    entries.set(key, entry);
    promise.catch(() => { if (entries.get(key) === entry) entries.delete(key); });
    while (entries.size > max) entries.delete(entries.keys().next().value);
    return promise;
  }

  return { get, size: () => entries.size, clear: () => entries.clear() };
}

module.exports = { createTtlCache };
