// Trades from blocks (TRADE_SOURCE=blocks).
//
// The indexer reads every block with eth_getBlockByNumber(n, false) and takes
// the fills from its `domainEvents` (domain mersennet_orders, kind trade), so
// each trade carries its real block number and the block's own timestamp. The
// hash of every ingested block is stored (trade_blocks); each cycle the hash of
// the last ingested block is compared with the node's. A node can give up
// unfinalized blocks (after a network split heals, the losing side rolls back up
// to 256 blocks and follows the other branch; a one-block tie-break replaces a
// block): on a difference the indexer walks back to where the two agree,
// deletes what it derived from the blocks above that point (trades, vault
// events, the block hashes) in one transaction, repairs the candles of that
// time and ingests the node's branch from there. A batch whose parent hashes
// do not link to what is stored is not committed (the node switched branch
// between two requests); the next cycle settles it.
//
// Switchover from push mode (WebSocket + report endpoint, approximate block
// numbers): see bootstrap() below.
'use strict';

const EPOCH = "TIMESTAMPTZ '1970-01-01'";
const RESOLUTIONS = [
  ['1m', '1 minute'], ['5m', '5 minutes'], ['15m', '15 minutes'], ['1h', '1 hour'],
  ['4h', '4 hours'], ['1d', '1 day'], ['1w', '1 week'],
];
const ADDRESS = /^0x[0-9a-f]{40}$/;

const toNum = (hex) => Number(BigInt(hex));
const hexBlock = (n) => '0x' + n.toString(16);
const blockTime = (b) => new Date(toNum(b.timestamp) * 1000).toISOString();
const blockSecs = (b) => toNum(b.timestamp);

/** Integer (hex string, decimal string or safe number) -> decimal string; null unless > 0. */
function positiveDecimal(v) {
  let b;
  try {
    if (typeof v === 'number' && Number.isSafeInteger(v)) b = BigInt(v);
    else if (typeof v === 'string' && /^(0x[0-9a-f]+|[0-9]+)$/i.test(v)) b = BigInt(v);
    else return null;
  } catch { return null; }
  return b > 0n ? b.toString() : null;
}

/**
 * The fills of one block, in event order, as trades rows (price/size decimal).
 * `index` is the fill's position in the block: it is stored as microseconds
 * after the block's timestamp, so every "ORDER BY block_timestamp" (last
 * price, recent trades, candle open/close) keeps the matching order inside a
 * block while the time shown stays the block's own second.
 */
function tradesOfBlock(block) {
  const out = [];
  for (const ev of block.domainEvents || []) {
    if ((ev.domain || '').toLowerCase() !== 'mersennet_orders' || (ev.kind || '').toLowerCase() !== 'trade') continue;
    const d = ev.data || {};
    const marketId = positiveDecimal(d.market_id ?? d.marketId);
    const price = positiveDecimal(d.price);
    const size = positiveDecimal(d.size);
    const taker = String(d.taker || '').toLowerCase();
    const maker = String(d.maker || '').toLowerCase();
    if (!marketId || Number(marketId) > 2147483647 || !price || !size || !ADDRESS.test(taker) || !ADDRESS.test(maker)) continue;
    out.push({ index: out.length, marketId: Number(marketId), taker, maker, side: String(d.side || 'buy').toLowerCase(), price, size });
  }
  return out;
}

/** Insert trades rows [{ n, secs, index, marketId, taker, maker, side, price, size }]; returns rows written. */
async function insertTrades(client, list) {
  if (list.length === 0) return 0;
  const col = (f) => list.map(f);
  const r = await client.query(
    `INSERT INTO trades (block_number, block_timestamp, market_id, taker, maker, side, price, size)
     SELECT n, to_timestamp(secs) + i * interval '1 microsecond', m, tk, mk, sd, px, sz
       FROM unnest($1::bigint[], $2::bigint[], $3::int[], $4::int[], $5::text[], $6::text[], $7::text[], $8::numeric[], $9::numeric[])
         AS x(n, secs, i, m, tk, mk, sd, px, sz)
     ON CONFLICT DO NOTHING`,
    [col((t) => t.n), col((t) => t.secs), col((t) => t.index), col((t) => t.marketId), col((t) => t.taker), col((t) => t.maker),
      col((t) => t.side), col((t) => t.price), col((t) => t.size)]);
  return r.rowCount;
}

const FINAL_TIF = new Set(['ioc', 'fok']);

/**
 * The orders of one block (domain mersennet_orders): placed (order_submitted)
 * and cancelled (order_cancelled), in event order, for the terminal's order
 * history. The owner is the account, not the sender: an agent key (setAgent)
 * places orders for its account. Owners in `skip` (the Maker Vault and the bots: thousands of quotes
 * a day that nobody reads back) are left out. Status at placement: `filled`
 * (nothing left), `open` (a remainder rests on the book), or for IOC/FOK, whose
 * remainder never rests, `partial` / `unfilled`. A resting order that later
 * fills emits no order event; the API checks open orders on the chain.
 */
function ordersOfBlock(block, skip = new Set()) {
  const placed = [];
  const cancelled = [];
  const n = toNum(block.number);
  (block.domainEvents || []).forEach((ev, i) => {
    if ((ev.domain || '').toLowerCase() !== 'mersennet_orders') return;
    const kind = (ev.kind || '').toLowerCase();
    if (kind !== 'order_submitted' && kind !== 'order_cancelled') return;
    const d = ev.data || {};
    const owner = String(d.owner || '').toLowerCase();
    if (!ADDRESS.test(owner) || skip.has(owner)) return;
    // An order filled in full never rests and gets no id (order_id null): it
    // is keyed by its block and event position instead ("<block>:<index>").
    const chainId = positiveDecimal(d.order_id ?? d.orderId);
    if (kind === 'order_cancelled') { if (chainId) cancelled.push(chainId); return; }
    const orderId = chainId || `${n}:${i}`;
    const marketId = positiveDecimal(d.market_id ?? d.marketId);
    const price = positiveDecimal(d.price);
    const size = positiveDecimal(d.size);
    if (!marketId || Number(marketId) > 2147483647 || !price || !size) return;
    const filled = positiveDecimal(d.filled) || '0';
    const remaining = positiveDecimal(d.remaining) || '0';
    const tif = String(d.tif || 'gtc').toLowerCase().slice(0, 16);
    const status = remaining === '0' ? 'filled'
      : FINAL_TIF.has(tif) ? (filled === '0' ? 'unfilled' : 'partial')
        : 'open';
    placed.push({ orderId, owner, marketId: Number(marketId), side: String(d.side || 'buy').toLowerCase() === 'sell' ? 'sell' : 'buy', price, size, filled, status, tif });
  });
  return { placed, cancelled };
}

/** Write the orders of a run of blocks: [{ n, ts, placed, cancelled }] (placed first, then the cancels). */
async function insertOrders(client, list) {
  const p = { id: [], n: [], owner: [], m: [], side: [], price: [], size: [], filled: [], status: [], tif: [], ts: [] };
  const c = { id: [], n: [], ts: [] };
  for (const { n, ts, placed, cancelled } of list) {
    for (const o of placed) {
      p.id.push(o.orderId); p.n.push(n); p.owner.push(o.owner); p.m.push(o.marketId); p.side.push(o.side);
      p.price.push(o.price); p.size.push(o.size); p.filled.push(o.filled); p.status.push(o.status); p.tif.push(o.tif); p.ts.push(ts);
    }
    for (const id of cancelled) { c.id.push(id); c.n.push(n); c.ts.push(ts); }
  }
  if (p.id.length) {
    await client.query(
      `INSERT INTO orders_history (order_id, block_number, owner, market_id, side, price, size, filled, status, tif, created_at, updated_at)
       SELECT id, n, owner, m, side, price, size, filled, status, tif, ts, ts
         FROM unnest($1::text[], $2::bigint[], $3::text[], $4::int[], $5::text[], $6::numeric[], $7::numeric[], $8::numeric[], $9::text[], $10::text[], $11::timestamptz[])
           AS u(id, n, owner, m, side, price, size, filled, status, tif, ts)
       ON CONFLICT (order_id) DO NOTHING`,
      [p.id, p.n, p.owner, p.m, p.side, p.price, p.size, p.filled, p.status, p.tif, p.ts]);
  }
  if (c.id.length) {
    await client.query(
      `UPDATE orders_history o SET status = 'cancelled', closed_block = u.n, updated_at = u.ts
         FROM unnest($1::text[], $2::bigint[], $3::timestamptz[]) AS u(id, n, ts)
        WHERE o.order_id = u.id AND o.status = 'open'`,
      [c.id, c.n, c.ts]);
  }
  return p.id.length;
}

/**
 * Store a linked run of blocks: their hashes, and the trades of those at or
 * above `firstWithTrades` (the bootstrap's anchor block below it is a hash
 * only). Returns { fills, inserted }.
 */
async function insertBlocks(client, blocks, { firstWithTrades = 0, orders = null } = {}) {
  const trades = [];
  const meta = { n: [], h: [], p: [], t: [], c: [] };
  const orderRuns = [];
  for (const b of blocks) {
    const n = toNum(b.number);
    const ts = blockTime(b);
    const own = n >= firstWithTrades ? tradesOfBlock(b) : [];
    for (const t of own) trades.push({ n, secs: blockSecs(b), ...t });
    meta.n.push(n); meta.h.push(b.hash); meta.p.push(b.parentHash); meta.t.push(ts); meta.c.push(own.length);
    if (orders && n >= firstWithTrades) orderRuns.push({ n, ts, ...ordersOfBlock(b, orders.skip) });
  }
  const inserted = await insertTrades(client, trades);
  if (orderRuns.length) await insertOrders(client, orderRuns);
  await client.query(
    `INSERT INTO trade_blocks (number, hash, parent_hash, timestamp, trades)
     SELECT * FROM unnest($1::bigint[], $2::text[], $3::text[], $4::timestamptz[], $5::int[])`,
    [meta.n, meta.h, meta.p, meta.t, meta.c]);
  return { fills: trades.length, inserted };
}

function createBlockIngestor(opts) {
  const {
    pool, rpc,
    log = console,
    batch = 50,               // blocks per committed batch
    concurrency = 5,          // parallel eth_getBlockByNumber requests
    searchDepth = 1024,       // how far below the stored tip a branch switch is looked for
    keep = 20000,             // block hashes kept (more than searchDepth)
    bootstrapDepth = 600,     // K: blocks re-ingested below the push-mode cursor at the switchover
    edgeWindow = 30,          // D: bound on |push stamp - true block| around the switchover height (inclusive)
    bootstrapMax = 5000,      // blocks ingested inside the switchover transaction (the rest by batches)
    onRewind = null,          // async (fork, fromTimestamp) => void, after a rewind commits
    orderSkip = [],           // owners whose orders are not kept in orders_history (vault, bots)
    orderDays = 90,           // orders_history kept this many days (0: forever)
  } = opts;
  const skipOwners = new Set(orderSkip.map((a) => String(a).toLowerCase()));

  // One chain-reading job at a time (ingestion, switchover, the vault index):
  // a rewind must never interleave with a batch that is being written.
  let queue = Promise.resolve();
  function exclusive(fn) {
    const run = queue.then(fn, fn);
    queue = run.catch(() => {});
    return run;
  }

  let hasVault = false; // vault tables present (rewinds delete vault events too)
  let orders = null;    // { skip } once orders_history is ready: orders are taken from the blocks too
  let prunedAt = 0;     // last orders_history retention pass (ms)
  let halted = null;    // reason while ingestion refuses to continue
  let lastHead = null;  // node head seen by the last cycle
  let missingCycles = 0; // cycles in a row the node did not serve the next block below its head
  const stats = { batches: 0, blocks: 0, trades: 0, collapsed: 0, rewinds: 0, removed: 0 };

  async function ensureSchema() {
    await pool.query(`CREATE TABLE IF NOT EXISTS trade_blocks (
      number      BIGINT PRIMARY KEY,
      hash        TEXT NOT NULL,
      parent_hash TEXT NOT NULL,
      timestamp   TIMESTAMPTZ NOT NULL,
      trades      INTEGER NOT NULL DEFAULT 0,
      ingested_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`);
    const v = await pool.query(`SELECT to_regclass('vault_deposits') IS NOT NULL AND to_regclass('vault_index_state') IS NOT NULL
      AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'vault_deposits' AND column_name = 'block_number') AS ok`);
    hasVault = v.rows[0].ok;
    // Rewinds delete vault events by block (index.js stores the block number).
    if (hasVault) await pool.query('CREATE INDEX IF NOT EXISTS idx_vault_deposits_block ON vault_deposits (block_number)');
    const o = await pool.query(`SELECT to_regclass('orders_history') IS NOT NULL AS ok`);
    if (o.rows[0].ok) {
      // closed_block: the block that closed an open order (a cancel), undone by a rewind.
      await pool.query('ALTER TABLE orders_history ADD COLUMN IF NOT EXISTS closed_block BIGINT');
      await pool.query('CREATE INDEX IF NOT EXISTS idx_orders_history_block ON orders_history (block_number)');
      await pool.query('CREATE INDEX IF NOT EXISTS idx_orders_history_closed ON orders_history (closed_block) WHERE closed_block IS NOT NULL');
      await pool.query('CREATE INDEX IF NOT EXISTS idx_orders_history_owner_block ON orders_history (owner, block_number DESC)');
      orders = { skip: skipOwners };
    }
  }

  async function tip(client = pool) {
    const r = await client.query('SELECT number, hash FROM trade_blocks ORDER BY number DESC LIMIT 1');
    return r.rows[0] ? { number: Number(r.rows[0].number), hash: r.rows[0].hash } : null;
  }

  async function hashAt(n) {
    const r = await pool.query('SELECT hash FROM trade_blocks WHERE number = $1', [n]);
    return r.rows[0]?.hash || null;
  }

  async function getBlock(n) {
    const b = await rpc('eth_getBlockByNumber', [hexBlock(n), false]);
    if (!b || !b.hash || !b.number || toNum(b.number) !== n) return null;
    return b;
  }

  async function getBlocks(from, to) {
    if (to < from) return [];
    const out = new Array(to - from + 1).fill(null);
    let next = from;
    const worker = async () => {
      while (next <= to) {
        const n = next++;
        out[n - from] = await getBlock(n);
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, to - from + 1) }, worker));
    return out;
  }

  /**
   * Where the stored branch and the node's part: { fork } = the lowest stored
   * height the node no longer holds; null when they agree (or the node cannot
   * tell yet: behind, failing over); { halt } when no common block is found
   * within searchDepth (another chain, or a node reset deeper than that):
   * then nothing is deleted.
   */
  async function findFork(top, head) {
    // A node behind our tip (failover to a lagging node) is compared where it is.
    const at = Math.min(top.number, head);
    const mineAt = at === top.number ? top.hash : await hashAt(at);
    if (!mineAt) return null;
    const nodeAt = await getBlock(at);
    if (!nodeAt || nodeAt.hash === mineAt) return null;
    const floor = Math.max(0, at - searchDepth);
    const rows = await pool.query('SELECT number, hash FROM trade_blocks WHERE number >= $1 AND number < $2', [floor, at]);
    const stored = new Map(rows.rows.map((r) => [Number(r.number), r.hash]));
    for (let n = at - 1; n >= floor; n--) {
      const mine = stored.get(n);
      if (!mine) continue;
      const b = await getBlock(n);
      if (!b) return null; // the node stopped answering: decide next cycle
      if (b.hash === mine) return { fork: n + 1 };
    }
    return { halt: `no common block with the node in the ${searchDepth} blocks below ${at}` };
  }

  /** Delete everything derived from blocks >= fork (one transaction). */
  async function rewindTo(fork, reason) {
    const client = await pool.connect();
    let fromTs = null;
    try {
      await client.query('BEGIN');
      fromTs = (await client.query('SELECT MIN(timestamp) AS t FROM trade_blocks WHERE number >= $1', [fork])).rows[0]?.t || null;
      const t = await client.query('DELETE FROM trades WHERE block_number >= $1', [fork]);
      let vault = 0;
      if (hasVault) {
        vault = (await client.query('DELETE FROM vault_deposits WHERE block_number >= $1', [fork])).rowCount;
        await client.query('UPDATE vault_index_state SET last_block = LEAST(last_block, $1) WHERE id = 1', [fork - 1]);
      }
      let ord = 0;
      if (orders) {
        ord = (await client.query('DELETE FROM orders_history WHERE block_number >= $1', [fork])).rowCount;
        await client.query(`UPDATE orders_history SET status = 'open', closed_block = NULL WHERE closed_block >= $1`, [fork]);
      }
      const b = await client.query('DELETE FROM trade_blocks WHERE number >= $1', [fork]);
      await client.query('UPDATE indexer_state SET last_block = $1, last_indexed_at = NOW() WHERE id = 1', [fork - 1]);
      await client.query('COMMIT');
      stats.rewinds++;
      stats.removed += t.rowCount;
      log.warn(`[blocks] REORG: the node no longer holds blocks from ${fork} (${reason}); removed ${b.rowCount} blocks, ${t.rowCount} trades, ${vault} vault events, ${ord} orders; ingesting from ${fork}`);
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      client.release();
    }
    if (onRewind && fromTs) await onRewind(fork, fromTs).catch((e) => log.error('[blocks] after rewind:', e.message));
  }

  /** Write one linked run of blocks with their trades (one transaction). */
  async function commit(blocks) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      // The run must continue the stored tip (always true under the lock; this
      // guards against a second indexer on the same database).
      const top = await tip(client);
      const first = blocks[0];
      if (!top || toNum(first.number) !== top.number + 1 || first.parentHash !== top.hash) {
        await client.query('ROLLBACK');
        return null;
      }
      const r = await insertBlocks(client, blocks, { orders });
      await client.query('UPDATE indexer_state SET last_block = $1, last_indexed_at = NOW() WHERE id = 1', [toNum(blocks[blocks.length - 1].number)]);
      await client.query('COMMIT');
      stats.batches++;
      stats.blocks += blocks.length;
      stats.trades += r.inserted;
      // Identical fills (same market, taker, maker, price, size) in one block
      // share the trades unique key and are stored once, as in push mode.
      stats.collapsed += r.fills - r.inserted;
      return r;
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      client.release();
    }
  }

  /** One cycle: branch check, then batches up to the node's head. Returns blocks ingested. */
  async function syncOnce({ maxBatches = 200 } = {}) {
    return exclusive(async () => {
      let top = await tip();
      if (!top) throw new Error('trade_blocks is empty: the switchover (bootstrap) has not run');
      const head = toNum(await rpc('eth_blockNumber', []));
      lastHead = head;
      const f = await findFork(top, head);
      if (f && f.halt) {
        if (halted !== f.halt) log.error(`[blocks] HALT: ${f.halt}; nothing deleted, not ingesting (wrong chain behind RPC_URL, or a node reset deeper than the search depth: needs an operator)`);
        halted = f.halt;
        return 0;
      }
      halted = null;
      if (f) {
        await rewindTo(f.fork, 'it followed another branch');
        top = await tip();
      }
      let done = 0;
      for (let i = 0; i < maxBatches && top.number < head; i++) {
        const from = top.number + 1;
        const fetched = await getBlocks(from, Math.min(head, top.number + batch));
        const run = [];
        let prev = top.hash;
        for (const b of fetched) {
          if (!b || b.parentHash !== prev) break; // missing (node behind, failover) or not linked
          run.push(b);
          prev = b.hash;
        }
        if (run.length === 0) {
          if (fetched[0]) log.warn(`[blocks] block ${from} does not continue the stored chain (the node switched branch); checking again next cycle`);
          else if (++missingCycles % 60 === 1) log.warn(`[blocks] the node (head ${head}) does not serve block ${from} (${missingCycles} cycle(s)): failing over or pruned?`);
          break;
        }
        missingCycles = 0;
        if (!(await commit(run))) break;
        done += run.length;
        top = { number: toNum(run[run.length - 1].number), hash: run[run.length - 1].hash };
        if (run.length < fetched.length) break;
      }
      if (done > 0 && keep > 0) {
        await pool.query('DELETE FROM trade_blocks WHERE number < $1', [top.number - keep]);
      }
      if (orders && orderDays > 0 && Date.now() - prunedAt > 3_600_000) {
        prunedAt = Date.now();
        await pool.query(`DELETE FROM orders_history WHERE created_at < NOW() - make_interval(days => $1)`, [orderDays]);
      }
      return done;
    });
  }

  /**
   * First start in block mode (trade_blocks empty). Rows written in push mode
   * carry an approximate block number: the cursor when the push was handled,
   * the true block minus 0 to a few (dry run 30 Nov: 0 or -1 for 99.7 %, at
   * most -4). The switchover re-ingests from S = cursor - K, where K exceeds
   * the node's rollback window (256 blocks): every block a node can still
   * replace is then hash-tracked, blocks below S are settled.
   *   - rows stamped >= S + D are deleted (their fill is in a block >= S);
   *   - rows stamped < S - D stay as they are (their fill is below S);
   *   - rows stamped in [S - D, S + D) are matched one to one, by (market,
   *     taker, maker, price, size) and nearest block, to the chain's fills of
   *     blocks [S - 2D, S + 2D): a row whose fill is in a block >= S is deleted
   *     (it comes back from its block), a row stamped >= S whose fill is below
   *     S is moved to its true block, the others stay. A row with no fill on
   *     the chain (a duplicate push, an orphan) stays below S, goes above.
   * The blocks from S to the head are ingested in the same transaction, so the
   * recent trades are never missing. Exact while |stamp - block| <= D around S.
   */
  async function bootstrap() {
    return exclusive(async () => {
      const existing = await tip();
      if (existing) return { skipped: true, tip: existing.number };
      const cursor = Number((await pool.query('SELECT last_block FROM indexer_state WHERE id = 1')).rows[0]?.last_block || 0);
      const head = toNum(await rpc('eth_blockNumber', []));
      const D = edgeWindow;
      if (cursor > 0 && head < cursor - D) {
        throw new Error(`node head ${head} is below the push cursor ${cursor}: waiting for the node before the switchover`);
      }
      // An empty database (no push-mode cursor: a new chain, or the tables
      // reset for one) takes every block from 1; push-mode history starts K
      // blocks below its cursor.
      const S = cursor > 0 ? Math.max(1, Math.min(cursor, head) - bootstrapDepth) : 1;
      const lo = Math.max(0, S - 2 * D);
      const end = Math.min(head, S + Math.max(bootstrapMax, 2 * D) - 1);
      if (end < S) throw new Error(`the chain is at block ${head}: nothing to ingest yet`);
      const blocks = await getBlocks(lo, end);
      // Our nodes do not serve block 0: anchor at the genesis hash block 1 names.
      if (lo === 0 && !blocks[0] && blocks[1]) {
        blocks[0] = { number: '0x0', hash: blocks[1].parentHash, parentHash: '0x' + '00'.repeat(32), timestamp: blocks[1].timestamp, domainEvents: [] };
      }
      for (let i = 0; i < blocks.length; i++) {
        if (!blocks[i]) throw new Error(`the node does not serve block ${lo + i}; retrying`);
        if (i > 0 && blocks[i].parentHash !== blocks[i - 1].hash) throw new Error('the node switched branch during the switchover; retrying');
      }
      const byNumber = (n) => blocks[n - lo];
      const probeLo = Math.max(0, S - Math.floor(D / 2));
      const key = (t) => [t.marketId, t.taker, t.maker, t.price, t.size].join('|');

      const fills = new Map(); // key -> [{ n, secs, trade }]: the chain's fills of the edge blocks
      for (let n = lo; n < Math.min(S + 2 * D, end + 1); n++) {
        const b = byNumber(n);
        for (const t of tradesOfBlock(b)) {
          if (!fills.has(key(t))) fills.set(key(t), []);
          fills.get(key(t)).push({ n, secs: blockSecs(b), trade: t });
        }
      }

      const last = end;
      const c = { deletedAbove: 0, edgeReread: 0, edgeMoved: 0, edgeKept: 0, unmatchedKept: 0, unmatchedDeleted: 0, fillsBelowWithoutRow: 0, inserted: 0 };
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        // Nothing else may write trades while the edge is settled.
        await client.query('LOCK TABLE trades IN SHARE ROW EXCLUSIVE MODE');
        const edge = await client.query(
          `SELECT id, block_number, market_id, taker, maker, price::text AS price, size::text AS size
             FROM trades WHERE block_number >= $1 AND block_number < $2 ORDER BY block_number, id`,
          [S - D, S + D]);
        const drop = [];
        const moved = [];
        for (const r of edge.rows) {
          const stamp = Number(r.block_number);
          const cands = fills.get(key({ marketId: Number(r.market_id), taker: r.taker, maker: r.maker, price: r.price, size: r.size })) || [];
          let best = -1;
          for (let i = 0; i < cands.length; i++) {
            if (best < 0 || Math.abs(cands[i].n - stamp) < Math.abs(cands[best].n - stamp)) best = i;
          }
          if (best >= 0 && Math.abs(cands[best].n - stamp) <= D) {
            const fill = cands.splice(best, 1)[0];
            if (fill.n >= S) { drop.push(r.id); c.edgeReread++; }
            else if (stamp >= S) { drop.push(r.id); moved.push({ n: fill.n, secs: fill.secs, ...fill.trade }); c.edgeMoved++; }
            else c.edgeKept++;
          } else if (stamp >= S) { drop.push(r.id); c.unmatchedDeleted++; }
          else c.unmatchedKept++;
        }
        // Fills just below S (within D/2, so their rows fall in the band) that no
        // push row stands for: push mode lost them, or stamped them far away.
        // Reported, not added (a far-stamped row would then be doubled).
        for (const list of fills.values()) c.fillsBelowWithoutRow += list.filter((f) => f.n >= probeLo && f.n < S).length;
        if (drop.length) await client.query('DELETE FROM trades WHERE id = ANY($1::bigint[])', [drop]);
        c.deletedAbove = (await client.query('DELETE FROM trades WHERE block_number >= $1', [S + D])).rowCount;
        await insertTrades(client, moved);
        c.inserted = (await insertBlocks(client, blocks.slice(S - 1 - lo, last - lo + 1), { firstWithTrades: S, orders })).inserted;
        await client.query('UPDATE indexer_state SET last_block = $1, last_indexed_at = NOW() WHERE id = 1', [last]);
        await client.query('COMMIT');
      } catch (e) {
        await client.query('ROLLBACK').catch(() => {});
        throw e;
      } finally {
        client.release();
      }
      log.log(`[blocks] switchover: trades from blocks since ${S} (push cursor ${cursor}, head ${head}, K=${bootstrapDepth}, D=${D}): ` +
        `deleted ${c.deletedAbove} rows stamped >= ${S + D}; edge rows: ${c.edgeReread} re-read from their block, ${c.edgeMoved} moved below ${S}, ` +
        `${c.edgeKept} kept, unmatched ${c.unmatchedKept} kept / ${c.unmatchedDeleted} deleted; ${c.fillsBelowWithoutRow} fills of blocks ${probeLo}-${S - 1} without a push row; ` +
        `ingested blocks ${S}-${last} (${c.inserted} trades)${c.unmatchedKept + c.unmatchedDeleted + c.fillsBelowWithoutRow > 0 ? ' (the push stamps were not calm around the switchover height: see these counts)' : ''}`);
      return { start: S, cursor, head, ingestedTo: last, K: bootstrapDepth, D, ...c };
    });
  }

  return {
    ensureSchema, bootstrap, syncOnce, exclusive, tip, hashAt,
    status: () => ({ halted, head: lastHead, ...stats }),
  };
}

const BUCKET_MS = { '1m': 60e3, '5m': 300e3, '15m': 900e3, '1h': 3600e3, '4h': 14400e3, '1d': 86400e3, '1w': 604800e3 };
const DAY_MS = 86400e3;
// A relisted market's chart starts at its relist block (market_relists,
// written by syncPriceScales): its earlier trades stay out of the candles.
const CHARTED = `NOT EXISTS (SELECT 1 FROM market_relists r
                             WHERE r.market_id = trades.market_id AND trades.block_number < r.height)`;

/**
 * One statement: the candles of resolution `res` for the buckets inside
 * [from, to) (`to` null: no upper bound), each computed from ALL the trades of
 * its own time range. `from` and `to` are bucket boundaries (rebuildCandles
 * aligns them), so no bucket is ever read in part. Prices are taken as stored
 * (trades and candles both carry chain prices at the market's current scale).
 *   write        upsert the buckets (a row is rewritten only when it differs)
 *   removeEmpty  delete trade candles of the range left without trades
 * Returns one row: buckets (with trades), written (new or changed; without
 * `write`: how many would be), stale (trade candles without trades; deleted
 * with removeEmpty).
 */
function candleStatement(res, iv, from, to, markets, { write = true, removeEmpty = false } = {}) {
  const values = [res, new Date(from).toISOString()];
  let trades = 'block_timestamp >= $2::timestamptz';
  let candles = 'c.resolution = $1 AND c.trade_count > 0 AND c.open_time >= $2::timestamptz';
  if (to != null) {
    values.push(new Date(to).toISOString());
    trades += ` AND block_timestamp < $${values.length}::timestamptz`;
    candles += ` AND c.open_time < $${values.length}::timestamptz`;
  }
  if (markets) {
    values.push(markets);
    trades += ` AND market_id = ANY($${values.length}::int[])`;
    candles += ` AND c.market_id = ANY($${values.length}::int[])`;
  }
  const noTrades = `${candles} AND NOT EXISTS (SELECT 1 FROM agg a WHERE a.market_id = c.market_id AND a.open_time = c.open_time)`;
  const upsert =
    `INSERT INTO candles AS c (market_id, resolution, open_time, open, high, low, close, volume, trade_count)
       SELECT market_id, $1, open_time, open, high, low, close, volume, trade_count FROM agg
       ON CONFLICT (market_id, resolution, open_time) DO UPDATE SET
         open = EXCLUDED.open, high = EXCLUDED.high, low = EXCLUDED.low, close = EXCLUDED.close,
         volume = EXCLUDED.volume, trade_count = EXCLUDED.trade_count
       WHERE (c.open, c.high, c.low, c.close, c.volume, c.trade_count)
             IS DISTINCT FROM (EXCLUDED.open, EXCLUDED.high, EXCLUDED.low, EXCLUDED.close, EXCLUDED.volume, EXCLUDED.trade_count)
       RETURNING 1`;
  const wouldWrite =
    `SELECT 1 FROM agg a LEFT JOIN candles c ON c.market_id = a.market_id AND c.resolution = $1 AND c.open_time = a.open_time
        WHERE c.market_id IS NULL
           OR (c.open, c.high, c.low, c.close, c.volume, c.trade_count)
              IS DISTINCT FROM (a.open, a.high, a.low, a.close, a.volume, a.trade_count)`;
  const text =
    `WITH agg AS (
       SELECT market_id, open_time, p[1] AS open, high, low, p[cardinality(p)] AS close, volume, trade_count::int AS trade_count
         FROM (SELECT market_id, date_bin('${iv}', block_timestamp, ${EPOCH}) AS open_time,
                      array_agg(price ORDER BY block_timestamp, id) AS p,
                      MAX(price) AS high, MIN(price) AS low, SUM(size) AS volume, COUNT(*) AS trade_count
                 FROM trades
                WHERE ${trades}
                  AND ${CHARTED}
                GROUP BY 1, 2) b
     ), stale AS (
       ${removeEmpty ? `DELETE FROM candles c WHERE ${noTrades} RETURNING 1` : `SELECT 1 FROM candles c WHERE ${noTrades}`}
     ), up AS (
       ${write ? upsert : wouldWrite}
     )
     SELECT (SELECT count(*) FROM agg)::int AS buckets, (SELECT count(*) FROM up)::int AS written,
            (SELECT count(*) FROM stale)::int AS stale`;
  return { text, values };
}

/**
 * Candles from the trades stored, for every bucket that holds time in
 * [from, to] (`to` null: everything from `from` on, one statement per
 * resolution). A bucket is only ever written from ALL the trades inside its
 * own time range: the range is widened to whole buckets of each resolution,
 * then walked in steps of one day (one bucket for 1w), one short statement
 * each. The regular aggregation (index.js), the repair after a rewind and the
 * one-off scripts/reaggregate-candles.js all write trade candles through here,
 * so they produce the same rows.
 *   markets      only these market ids (default: all)
 *   removeEmpty  delete trade candles of the range left without trades
 *   dryRun       write nothing; `written` counts what would be
 *   onStep       called after each statement: { res, from, to, buckets, written, stale, done, steps }
 *   pauseMs      wait between statements
 * Returns { buckets, written, stale, steps }.
 */
async function rebuildCandles(db, {
  from, to = null, markets = null, removeEmpty = false, dryRun = false, resolutions = RESOLUTIONS, onStep = null, pauseMs = 0,
}) {
  const lo = new Date(from).getTime();
  const hi = to == null ? null : new Date(to).getTime();
  if (!Number.isFinite(lo) || (hi != null && !(hi >= lo))) throw new Error('rebuildCandles: bad time range');
  const plan = [];
  for (const [res, iv] of resolutions) {
    const bucket = BUCKET_MS[res];
    const start = Math.floor(lo / bucket) * bucket;
    if (hi == null) { plan.push([res, iv, start, null]); continue; }
    const end = (Math.floor(hi / bucket) + 1) * bucket;
    const step = Math.max(bucket, DAY_MS);
    for (let s = Math.floor(start / step) * step; s < end; s += step) plan.push([res, iv, Math.max(s, start), Math.min(s + step, end)]);
  }
  const total = { buckets: 0, written: 0, stale: 0, steps: plan.length };
  let done = 0;
  for (const [res, iv, a, b] of plan) {
    const r = (await db.query(candleStatement(res, iv, a, b, markets, { write: !dryRun, removeEmpty: removeEmpty && !dryRun }))).rows[0];
    total.buckets += r.buckets; total.written += r.written; total.stale += r.stale;
    done += 1;
    if (onStep) onStep({ res, from: new Date(a), to: b == null ? null : new Date(b), ...r, done, steps: plan.length });
    if (pauseMs > 0) await new Promise((ok) => setTimeout(ok, pauseMs));
  }
  return total;
}

/**
 * Candles after a rewind: every bucket that holds time >= fromTs is computed
 * again from the trades now stored (the whole bucket, replaced), and a trade
 * bucket left without trades is removed. Older buckets are untouched.
 */
async function repairCandles(pool, fromTs) {
  await rebuildCandles(pool, { from: fromTs, removeEmpty: true });
}

module.exports = { createBlockIngestor, repairCandles, rebuildCandles, RESOLUTIONS, tradesOfBlock, ordersOfBlock, insertOrders, positiveDecimal };
