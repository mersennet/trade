const WebSocket = require('ws');
const chain = require('./services/chain');
const pool = require('./db/pool');
const { getCachedChange24hPct } = require('./services/change24h');
const { createTradeFeed } = require('./services/tradeFeed');

const WS_CHAIN_URL = process.env.WS_URL || 'wss://rpc.mersennet.com';
const HEARTBEAT_INTERVAL = 30000;
// Tickers and order books follow the chain's 2 s blocks; trades are pushed on their own
// as soon as the indexer has written them (services/tradeFeed.js).
const UPDATE_THROTTLE = Number(process.env.WS_UPDATE_MS || 2_000);
const TRADES_POLL_MS = Number(process.env.WS_TRADES_POLL_MS || 500);
const VALID_CHANNELS = /^(blocks|ticker:\d+|orderbook:\d+|trades:\d+|trades:followed:0x[0-9a-fA-F]{40})$/;

// OI + long/short account ratios are aggregated from full trade history —
// too heavy for the per-block refresh, so they are recomputed on a 30s cadence and
// merged into every ticker broadcast in between.
const OI_CACHE_MS = 30_000;
const oiCache = new Map(); // marketId -> { openInterest, longAccounts, shortAccounts, ts }

async function getOiStats(marketId, markPrice) {
  const cached = oiCache.get(marketId);
  if (cached && Date.now() - cached.ts < OI_CACHE_MS) return cached;
  try {
    const r = await pool.query(
      `WITH fills AS (
         SELECT taker AS account, CASE WHEN side = 'buy' THEN size ELSE -size END AS signed
         FROM trades WHERE market_id = $1
         UNION ALL
         SELECT maker AS account, CASE WHEN side = 'buy' THEN -size ELSE size END AS signed
         FROM trades WHERE market_id = $1
       ), net AS (
         SELECT account, SUM(signed)::float8 AS net_size FROM fills GROUP BY account
       )
       SELECT
         COALESCE(SUM(GREATEST(net_size, 0)), 0)::float8 AS long_size,
         COUNT(*) FILTER (WHERE net_size > 0) AS longs,
         COUNT(*) FILTER (WHERE net_size < 0) AS shorts
       FROM net`,
      [marketId]
    );
    const row = r.rows[0] || {};
    const out = {
      openInterest: Math.round(Number(row.long_size || 0) * (markPrice || 0)),
      longAccounts: Number(row.longs || 0),
      shortAccounts: Number(row.shorts || 0),
      ts: Date.now(),
    };
    oiCache.set(marketId, out);
    return out;
  } catch {
    return cached || { openInterest: 0, longAccounts: 0, shortAccounts: 0, ts: 0 };
  }
}

// 24h volume and the candle reference for the change: sums over a day of
// trades, recomputed every 30 s and reused by the per-block ticker in between.
const DAY_STATS_MS = 30_000;
const dayStatsCache = new Map(); // marketId -> { volume24h, trades24h, refClose, lastClose, ts }

async function getDayStats(marketId, scale) {
  const cached = dayStatsCache.get(marketId);
  if (cached && Date.now() - cached.ts < DAY_STATS_MS) return cached;
  try {
    const [volR, chgR] = await Promise.all([
      pool.query(
        `SELECT COALESCE(SUM(price * size), 0)::float8 / $2 as volume,
                COUNT(*) as trades
           FROM trades
           WHERE market_id = $1 AND block_timestamp > NOW() - interval '24 hours'`,
        [marketId, scale]
      ),
      // Reference candle from ~24h ago and the latest candle, both in
      // the SAME chain price units, so the % is unit-consistent.
      pool.query(
        `SELECT
           (SELECT close FROM candles
              WHERE market_id = $1 AND resolution = '1h'
                AND open_time <= NOW() - interval '24 hours'
              ORDER BY open_time DESC LIMIT 1) AS ref_close,
           (SELECT close FROM candles
              WHERE market_id = $1 AND resolution = '1h'
              ORDER BY open_time DESC LIMIT 1) AS last_close`,
        [marketId]
      ),
    ]);
    const out = {
      volume24h: Number(volR.rows[0]?.volume || 0),
      trades24h: Number(volR.rows[0]?.trades || 0),
      refClose: Number(chgR.rows[0]?.ref_close || 0),
      lastClose: Number(chgR.rows[0]?.last_close || 0),
      ts: Date.now(),
    };
    dayStatsCache.set(marketId, out);
    return out;
  } catch {
    return cached || { volume24h: 0, trades24h: 0, refClose: 0, lastClose: 0, ts: 0 };
  }
}

// Shared cache that REST endpoints can also import
const dataCache = {
  tickers: new Map(),
  orderbooks: new Map(),
};

function setupWebSocket(server) {
  // Frames are tiny control messages; 16 KiB is generous. Without a cap the
  // library accepts 100 MiB frames, i.e. one client could take the heap.
  const wss = new WebSocket.Server({ server, path: '/ws', maxPayload: 16 * 1024 });
  const subscriptions = new Map();
  const MAX_CONNECTIONS = Number(process.env.WS_MAX_CONNECTIONS || 5000);
  const MAX_CHANNELS_PER_CLIENT = 64;
  wss.on('error', (e) => console.error('[ws] server error:', e.message));
  let chainWs = null;
  let reconnectTimer = null;
  let heartbeatTimer = null;
  let isUpdating = false;
  let lastUpdateStart = 0;
  let lastRefreshLog = 0;

  function connectChainWs() {
    if (chainWs) try { chainWs.close(); } catch (_) {}

    chainWs = new WebSocket(WS_CHAIN_URL);

    chainWs.on('open', () => {
      console.log('[ws] Connected to chain WebSocket');
      chainWs.send(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_subscribe', params: ['newHeads'] }));
    });

    chainWs.on('message', (data) => {
      try {
        const msg = JSON.parse(data.toString());
        if (msg.method === 'eth_subscription' && msg.params?.result?.number) {
          broadcastToChannel('blocks', { type: 'newBlock', block: msg.params.result });
          throttledUpdate();
        }
      } catch (e) {
        console.error('[ws] Chain message parse error:', e.message);
      }
    });

    chainWs.on('close', () => {
      console.log('[ws] Chain WS disconnected, reconnecting...');
      if (reconnectTimer) clearTimeout(reconnectTimer);
      reconnectTimer = setTimeout(connectChainWs, 5000);
    });

    chainWs.on('error', (e) => {
      console.error('[ws] Chain WS error:', e.message);
    });
  }

  function throttledUpdate() {
    const now = Date.now();
    if (isUpdating || (now - lastUpdateStart) < UPDATE_THROTTLE) return;
    lastUpdateStart = now;
    updateAllParallel();
  }

  async function updateAllParallel() {
    if (isUpdating) return;
    isUpdating = true;
    const start = Date.now();

    try {
      // Chain prices are human × the market's priceScale; sizes are plain integers.
      const toUsdFor = (marketId) => (v) => { const n = chain.toHumanPrice(marketId, v); return n > 0 ? n : 0; };
      const toBase = (v) => {
        if (v == null) return 0;
        const s = String(v);
        const n = s.startsWith('0x') ? Number(BigInt(s)) : Number(s);
        return Number.isFinite(n) && n > 0 ? n : 0;
      };

      const tickerPromises = chain.MARKETS.map(async (m) => {
        try {
          const toUsd = toUsdFor(m.id);
          const scale = chain.priceScaleOf(m.id);
          const [{ bestBid, bestAsk }, oraclePx] = await Promise.all([
            chain.getBestBidAsk(m.id),
            chain.getOraclePriceForDisplay(m.id).catch(() => ({ price: '0', age: 0 })),
          ]);
          const bid = toUsd(bestBid);
          const ask = toUsd(bestAsk);
          const oracleUsd = oraclePx.price !== '0' ? toUsd(oraclePx.price) : 0;
          // Mark price policy:
          //  - Two-sided book within 5% of oracle: use mid-of-book
          //  - Anything else: use oracle (one-sided book or stale resting orders
          //    can otherwise drag the mark away from reality during early beta).
          let markPrice;
          if (bid > 0 && ask > 0 && oracleUsd > 0) {
            const mid = (bid + ask) / 2;
            const dev = Math.abs(mid - oracleUsd) / oracleUsd;
            markPrice = dev < 0.05 ? mid : oracleUsd;
          } else {
            markPrice = oracleUsd || bid || ask;
          }
          const live = await chain.chainMarkOf(m.id).catch(() => null);
          if (live) markPrice = live.usd;

          // trades.price and trades.size are plain integer chain units.
          const day = await getDayStats(m.id, scale);
          const { volume24h, trades24h } = day;

          // 24h change: prefer the real public-exchange feed for markets
          // that have one (BTC/ETH/SOL/ARB). For MRSN (no external feed)
          // derive it from our own candles using a 24h-ago reference in
          // matching units — never by mixing USD mark with chain-unit
          // candles, which produced nonsense values like +125%.
          let change24h = 0;
          const cached = getCachedChange24hPct(m.id);
          if (Number.isFinite(cached)) {
            change24h = Math.round(cached * 100) / 100;
          } else {
            const ref = day.refClose / scale;
            const last = day.lastClose / scale;
            if (ref > 0 && last > 0) {
              change24h = Math.round(((last - ref) / ref) * 10000) / 100;
            }
          }

          const oi = await getOiStats(m.id, markPrice);
          const ticker = {
            type: 'ticker', marketId: m.id, bestBid: bid, bestAsk: ask,
            markPrice, ...(live && live.halted ? { halted: true } : {}),
            volume24h, trades24h, change24h,
            oracleMarkUsd: oracleUsd, oracleAgeSec: oraclePx.age,
            openInterest: oi.openInterest,
            longAccounts: oi.longAccounts,
            shortAccounts: oi.shortAccounts,
            timestamp: Date.now(),
          };
          dataCache.tickers.set(m.id, ticker);
          broadcastToChannel(`ticker:${m.id}`, ticker);
        } catch (e) {
          // silent — stale data stays in cache
        }
      });

      const orderbookPromises = chain.MARKETS.map(async (m) => {
        try {
          const book = await chain.getOrderBook(m.id);
          const toUsd = toUsdFor(m.id);
          const parseLevel = (l) => {
            if (Array.isArray(l)) return [toUsd(l[0]), toBase(l[1])];
            return [toUsd(l.price), toBase(l.size)];
          };
          const parsed = {
            type: 'orderbook', marketId: m.id,
            bids: (book?.bids || []).map(parseLevel),
            asks: (book?.asks || []).map(parseLevel),
            timestamp: Date.now(),
          };
          dataCache.orderbooks.set(m.id, parsed);
          broadcastToChannel(`orderbook:${m.id}`, parsed);
        } catch (e) {
          // silent
        }
      });

      await Promise.allSettled([...tickerPromises, ...orderbookPromises]);

      const elapsed = Date.now() - start;
      // Every block would flood the log: report a slow refresh, else one line a minute.
      if (elapsed > UPDATE_THROTTLE || start - lastRefreshLog >= 60_000) {
        lastRefreshLog = start;
        console.log(`[ws] Data refresh: ${elapsed}ms (${chain.MARKETS.length} markets)`);
      }
    } catch (e) {
      console.error('[ws] Update error:', e.message);
    } finally {
      isUpdating = false;
    }
  }

  // Messages name their channel: a trade goes out on its market's channel and on
  // each followed party's, and one shared client socket must tell them apart.
  function broadcastToChannel(channel, data) {
    const msg = JSON.stringify({ ...data, channel });
    for (const [ws, channels] of subscriptions) {
      if (channels.has(channel) && ws.readyState === WebSocket.OPEN) {
        try {
          ws.send(msg);
        } catch (e) {
          console.error('[ws] Broadcast error:', e.message);
        }
      }
    }
  }

  function startHeartbeat() {
    heartbeatTimer = setInterval(() => {
      for (const [ws] of subscriptions) {
        if (ws.readyState === WebSocket.OPEN) {
          if (ws._isAlive === false) {
            subscriptions.delete(ws);
            ws.terminate();
            continue;
          }
          ws._isAlive = false;
          ws.ping();
        }
      }
    }, HEARTBEAT_INTERVAL);
  }

  wss.on('connection', (ws) => {
    // A socket error with no listener would throw and take the API down.
    ws.on('error', (e) => { if (e && e.code !== 'ECONNRESET') console.error('[ws] client error:', e.message); });
    if (wss.clients.size > MAX_CONNECTIONS) {
      try { ws.close(1013, 'Try again later'); } catch (_) {}
      return;
    }
    ws._isAlive = true;
    subscriptions.set(ws, new Set());

    ws.on('pong', () => { ws._isAlive = true; });

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString());
        const channels = subscriptions.get(ws);
        if (!channels) return;

        if (msg.action === 'subscribe' && msg.channel) {
          if (typeof msg.channel !== 'string' || !VALID_CHANNELS.test(msg.channel)) {
            ws.send(JSON.stringify({ type: 'error', message: 'Invalid channel' }));
            return;
          }
          if (channels.size >= MAX_CHANNELS_PER_CLIENT && !channels.has(msg.channel)) {
            ws.send(JSON.stringify({ type: 'error', message: `At most ${MAX_CHANNELS_PER_CLIENT} channels per connection` }));
            return;
          }
          channels.add(msg.channel);
          ws.send(JSON.stringify({ type: 'subscribed', channel: msg.channel }));

          // Send cached data immediately on subscribe
          const match = msg.channel.match(/^(ticker|orderbook):(\d+)$/);
          if (match) {
            const [, type, id] = match;
            const cached = type === 'ticker'
              ? dataCache.tickers.get(Number(id))
              : dataCache.orderbooks.get(Number(id));
            if (cached) {
              try { ws.send(JSON.stringify({ ...cached, channel: msg.channel })); } catch (_) {}
            }
          }
        } else if (msg.action === 'unsubscribe' && msg.channel) {
          channels.delete(msg.channel);
          ws.send(JSON.stringify({ type: 'unsubscribed', channel: msg.channel }));
        } else if (msg.action === 'ping') {
          ws.send(JSON.stringify({ type: 'pong', timestamp: Date.now() }));
        }
      } catch (e) {
        console.error('[ws] Client message parse error:', e.message);
      }
    });

    ws.on('close', () => {
      subscriptions.delete(ws);
    });

    ws.send(JSON.stringify({ type: 'connected', timestamp: Date.now(), channels: ['blocks', 'ticker:{marketId}', 'orderbook:{marketId}', 'trades:{marketId}'] }));
  });

  connectChainWs();
  startHeartbeat();

  // Start initial cache warm-up
  setTimeout(() => updateAllParallel(), 2000);

  // Reliable polling fallback (WS events may not flow through Nginx proxy)
  setInterval(() => throttledUpdate(), UPDATE_THROTTLE);

  // Trades: pushed as soon as the indexer has written them, not with the refresh.
  const tradeFeed = createTradeFeed({ query: (sql, params) => pool.query(sql, params), broadcast: broadcastToChannel, toHumanPrice: chain.toHumanPrice });
  setInterval(() => tradeFeed.poll(), TRADES_POLL_MS);

  wss.on('close', () => {
    if (heartbeatTimer) clearInterval(heartbeatTimer);
  });

  console.log(`[ws] WebSocket server ready on /ws (heartbeat: ${HEARTBEAT_INTERVAL / 1000}s, book and ticker every ${UPDATE_THROTTLE} ms, trades every ${TRADES_POLL_MS} ms)`);
  return wss;
}

module.exports = { setupWebSocket, dataCache };
