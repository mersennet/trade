const { Router } = require('express');
const pool = require('../db/pool');
const chain = require('../services/chain');
const { sendError } = require('../middleware/httpError');

const router = Router();

router.get('/export/:address', async (req, res) => {
  try {
    const addr = req.params.address.toLowerCase();
    const result = await pool.query(
      `SELECT t.block_timestamp, t.market_id, t.side, t.price, t.size
       FROM trades t
       WHERE t.taker = $1 OR t.maker = $1
       ORDER BY t.block_timestamp DESC`,
      [addr]
    );

    const marketMap = {};
    for (const m of chain.MARKETS) marketMap[m.id] = m.symbol;

    const lines = ['Date,Market,Side,Price,Size,Fee,CashFlow'];
    for (const r of result.rows) {
      const date = new Date(r.block_timestamp).toISOString();
      const market = marketMap[r.market_id] || `Market #${r.market_id}`;
      const price = chain.toHumanPrice(r.market_id, r.price);
      const size  = (() => { try { return Number(BigInt(String(r.size))); } catch { return Number(r.size) || 0; } })();
      const fee = (price * size * 0.0005).toFixed(6);
      // Cash-flow PnL model (same as the leaderboard): a sell brings cash in,
      // a buy sends cash out. Summed over a flat position this IS realized PnL.
      const cashFlow = (r.side === 'sell' ? 1 : -1) * price * size;
      lines.push(`${date},${market},${r.side},${price},${size},${fee},${cashFlow}`);
    }

    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', `attachment; filename="trades-${addr}.csv"`);
    res.send(lines.join('\n'));
  } catch (e) {
    sendError(res, e, 'trades');
  }
});

// Order-history export: every order lifecycle event (placed/filled/cancelled)
// with block numbers — the audit-trail counterpart to the fills export.
router.get('/export-orders/:address', async (req, res) => {
  try {
    const addr = req.params.address.toLowerCase();
    if (!/^0x[0-9a-f]{40}$/.test(addr)) return res.status(400).json({ error: 'Invalid address' });
    const result = await pool.query(
      `SELECT created_at, updated_at, order_id, market_id, side, price, size, filled, status, tif, block_number
       FROM orders_history WHERE owner = $1 ORDER BY block_number DESC, created_at DESC, order_id DESC LIMIT 5000`,
      [addr]
    );
    const { historyRows, openOrderIds } = require('./orders');
    const openIds = result.rows.some((r) => r.status === 'open') ? await openOrderIds(addr) : null;
    const rows = historyRows(result.rows, openIds);
    const lines = ['Date,OrderId,Market,Side,Price,Size,Filled at placement,Status,TIF,Block'];
    for (const r of rows) {
      lines.push([
        new Date(r.created_at).toISOString(),
        r.order_id, r.market, r.side, r.price, r.size, r.filled, r.status, r.tif, r.block_number,
      ].join(','));
    }
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', `attachment; filename="orders-${addr}.csv"`);
    res.send(lines.join('\n'));
  } catch (e) {
    sendError(res, e, 'trades');
  }
});

router.get('/:marketId', async (req, res) => {
  try {
    const { marketId } = req.params;
    const limit = Math.min(Number(req.query.limit) || 50, 500);
    const offset = Number(req.query.offset) || 0;

    const result = await pool.query(
      `SELECT id, block_number, block_timestamp, market_id, taker, maker, side, price, size
       FROM trades WHERE market_id = $1
       ORDER BY block_timestamp DESC LIMIT $2 OFFSET $3`,
      [marketId, limit, offset]
    );

    const count = await pool.query(
      'SELECT COUNT(*) FROM trades WHERE market_id = $1', [marketId]
    );

    // Prices are stored in chain units (human × priceScale); sizes as plain integers.
    const toUsd = (raw) => chain.toHumanPrice(marketId, raw);
    const toBase = (raw) => { try { return Number(BigInt(String(raw))); } catch { return Number(raw) || 0; } };

    res.json({
      trades: result.rows.map(r => ({
        id: r.id,
        block: r.block_number,
        time: r.block_timestamp,
        marketId: r.market_id,
        taker: r.taker,
        maker: r.maker,
        side: r.side,
        price: toUsd(r.price),
        size: toBase(r.size),
      })),
      total: Number(count.rows[0].count),
      limit, offset,
    });
  } catch (e) {
    sendError(res, e, 'trades');
  }
});

router.get('/user/:address', async (req, res) => {
  try {
    const addr = req.params.address.toLowerCase();
    const limit = Math.min(Number(req.query.limit) || 50, 500);
    const offset = Number(req.query.offset) || 0;

    const result = await pool.query(
      `SELECT id, block_number, block_timestamp, market_id, taker, maker, side, price, size
       FROM trades WHERE taker = $1 OR maker = $1
       -- id breaks ties: a client paging with limit/offset (the portfolio's CSV
       -- export) gets every row once.
       ORDER BY block_timestamp DESC, id DESC LIMIT $2 OFFSET $3`,
      [addr, limit, offset]
    );

    const toBase = (r) => { try { return Number(BigInt(String(r))); } catch { return Number(r) || 0; } };

    res.json({
      trades: result.rows.map(r => ({
        id: r.id, block: r.block_number, time: r.block_timestamp,
        marketId: r.market_id, taker: r.taker, maker: r.maker, side: r.side,
        price: chain.toHumanPrice(r.market_id, r.price), size: toBase(r.size),
      })),
      limit, offset,
    });
  } catch (e) {
    sendError(res, e, 'trades');
  }
});

module.exports = router;
