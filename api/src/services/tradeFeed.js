/**
 * Live trade feed for the WebSocket: new rows of `trades` are pushed to their
 * channels as soon as the indexer has written them, in id order (the order the
 * indexer stored them), independent of the slower ticker and order book refresh.
 *
 *   const feed = createTradeFeed({ query, broadcast, toHumanPrice });
 *   setInterval(feed.poll, 500);
 *
 * - The first successful poll only finds the newest id: history is never
 *   replayed to clients when the API starts.
 * - At most `limit` rows per poll; the next poll continues from the last one
 *   sent, so a burst is delivered in order without losing trades.
 * - A poll that starts while another runs does nothing (no duplicates).
 * - A failed query leaves the cursor where it was; the next poll retries.
 */
function createTradeFeed({ query, broadcast, toHumanPrice, limit = 500, log = console }) {
  let cursor = null; // last trade id sent; null until the first poll succeeds
  let running = false;
  let failures = 0;

  function message(row) {
    return {
      type: 'trade', id: row.id, marketId: row.market_id,
      side: row.side, price: toHumanPrice(row.market_id, row.price), size: Number(row.size),
      time: row.block_timestamp, taker: row.taker, maker: row.maker,
    };
  }

  async function poll() {
    if (running) return 0;
    running = true;
    try {
      if (cursor === null) {
        const r = await query('SELECT COALESCE(MAX(id), 0) AS id FROM trades');
        cursor = Number(r.rows[0]?.id || 0);
        return 0;
      }
      const r = await query(
        `SELECT id, block_number, block_timestamp, market_id, taker, maker, side, price, size
           FROM trades WHERE id > $1 ORDER BY id ASC LIMIT $2`,
        [cursor, limit]
      );
      for (const row of r.rows) {
        const data = message(row);
        broadcast(`trades:${row.market_id}`, data);
        if (row.taker) broadcast(`trades:followed:${String(row.taker).toLowerCase()}`, data);
        if (row.maker) broadcast(`trades:followed:${String(row.maker).toLowerCase()}`, data);
        cursor = Number(row.id);
      }
      if (failures > 0) log.log(`[ws] trade feed back after ${failures} failed poll(s)`);
      failures = 0;
      return r.rows.length;
    } catch (e) {
      failures++;
      if (failures === 1 || failures % 120 === 0) log.error(`[ws] trade feed poll failed (${failures}):`, e.message);
      return 0;
    } finally {
      running = false;
    }
  }

  return { poll, cursor: () => cursor };
}

module.exports = { createTradeFeed };
