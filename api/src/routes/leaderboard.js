const { Router } = require('express');
const pool = require('../db/pool');
const chain = require('../services/chain');
const results = require('../services/accountResults');
const { sendError } = require('../middleware/httpError');

const router = Router();

router.get('/', async (req, res) => {
  try {
    const period = req.query.period || 'alltime';
    const sortBy = req.query.sort || 'pnl';
    const limit = Math.min(Number(req.query.limit) || 50, 200);
    const offset = Number(req.query.offset) || 0;

    const validPeriods = ['daily', 'weekly', 'monthly', 'alltime'];
    const validSorts = ['pnl', 'volume', 'trade_count', 'pnl_pct'];
    if (!validPeriods.includes(period)) return res.status(400).json({ error: 'Invalid period' });
    if (!validSorts.includes(sortBy)) return res.status(400).json({ error: 'Invalid sort' });

    // Discover available columns once per request so this route never 500s on
    // older deployments that haven't run the schema migration yet.
    const cols = await pool.query(
      `SELECT column_name FROM information_schema.columns WHERE table_name = 'leaderboard'`
    );
    const has = new Set(cols.rows.map((r) => r.column_name));
    const col = (name, def = '0') => (has.has(name) ? name : `${def} AS ${name}`);

    // Map sortBy through the same column-presence guard so a stale schema
    // doesn't make a sort option crash the page.
    const sortExpr = has.has(sortBy) ? sortBy : 'pnl';

    // pnl and pnl_pct are written by the API's results job (services/accountResults.js):
    // the wallet's exchange result (equity + withdrawals - deposits) over the period
    // and that figure as a percentage of its deposits. volume and trade_count are the
    // indexer's. The win/loss and best/worst columns came from the old cash-flow
    // method and are no longer read.
    const result = await pool.query(
      `SELECT address,
              ${col('pnl')},
              ${col('pnl_pct')},
              ${col('volume')},
              ${col('trade_count')},
              ${has.has('updated_at') ? 'updated_at' : 'NOW() AS updated_at'}
       FROM leaderboard
       WHERE period = $1
       ORDER BY ${sortExpr} DESC
       LIMIT $2 OFFSET $3`,
      [period, limit, offset]
    );

    const countResult = await pool.query(
      'SELECT COUNT(*) FROM leaderboard WHERE period = $1', [period]
    );

    // Where the period's PnL is measured from: the start of the window, or the first
    // snapshot on record while history is shorter than the window (pnlHistoryShort).
    const since = results.pnlSince(period, await results.oldestSnapshotAt().catch(() => null));

    res.json({
      period, sortBy,
      pnlSince: since.since,
      pnlHistoryShort: since.short,
      traders: result.rows.map((r, i) => ({
        rank: offset + i + 1,
        address: r.address,
        pnl: Number(r.pnl) || 0,
        pnlPct: Number(r.pnl_pct) || 0, // return on deposits, percent
        volume: Number(r.volume) || 0,
        trades: Number(r.trade_count) || 0,
        // Kept for clients that still print it (copy-trading page): there is no win
        // rate any more, and "-" is not a made-up zero.
        winRate: '-',
      })),
      total: Number(countResult.rows[0].count),
      limit, offset,
    });
  } catch (e) {
    console.error('[leaderboard] error:', e.message);
    sendError(res, e, 'leaderboard');
  }
});

router.get('/trader/:address', async (req, res) => {
  try {
    const addr = req.params.address.toLowerCase();
    const result = await pool.query(
      `SELECT * FROM leaderboard WHERE address = $1`, [addr]
    );

    const tradeHistory = await pool.query(
      `SELECT id, block_number, block_timestamp, market_id, taker, maker, side, price, size
       FROM trades WHERE taker = $1 ORDER BY block_timestamp DESC LIMIT 20`,
      [addr]
    );

    // trades.price / trades.size are integer chain units; prices are × the
    // market's priceScale (100 on MRSN, SOL, ARB), sizes are whole lots.
    const toNum = (raw) => { try { return Number(BigInt(String(raw))); } catch { return Number(raw) || 0; } };

    res.json({
      address: addr,
      stats: result.rows.reduce((acc, r) => { acc[r.period] = r; return acc; }, {}),
      recentTrades: tradeHistory.rows.map(r => ({
        id: r.id,
        block: r.block_number,
        time: r.block_timestamp,
        marketId: r.market_id,
        taker: r.taker,
        maker: r.maker,
        side: r.side,
        price: chain.toHumanPrice(r.market_id, r.price),
        size: toNum(r.size),
      })),
    });
  } catch (e) {
    sendError(res, e, 'leaderboard');
  }
});

module.exports = router;
