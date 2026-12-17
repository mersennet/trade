const { Router } = require('express');
const pool = require('../db/pool');
const chain = require('../services/chain');
const { FEE_TIERS, FEES_CHARGED } = require('../services/feeTiers');
const { networkTotalsFrom } = require('../services/networkTotals');
const { sendError } = require('../middleware/httpError');
const { createSwrCache } = require('../services/swrCache');
const oiService = require('../services/openInterest');
const { dataCache } = require('../ws');

const router = Router();

// The aggregates below scan the whole trades table (COUNT, COUNT DISTINCT,
// 24 h / 7 d sums, DISTINCT ON) and took 0.9–1.9 s per call while every open
// terminal tab polled twice every 5 s. Compute at most once per STATS_TTL_MS
// and share the in-flight promise; the block height is refreshed per request
// because it is cheap and the status chips want it fresh.
const STATS_TTL_MS = Number(process.env.STATS_TTL_MS || 30_000);
let statsCache = { at: 0, body: null, inflight: null };

// Whole-table scans (all trades ever, distinct traders, 7 days of volume) change
// slowly: recomputed every 5 min in the background, the last value served meanwhile.
const slowStats = createSwrCache({
  ttlMs: Number(process.env.STATS_SLOW_TTL_MS || 300_000),
  fallback: null,
  load: async () => {
    const [vol7d, totalTrades, uniqueTraders] = await Promise.all([
      pool.query(`SELECT COALESCE(SUM(${chain.notionalSql('trades')}), 0)::float8 as v FROM trades WHERE block_timestamp > NOW() - interval '7 days'`),
      pool.query('SELECT COUNT(*) as c FROM trades'),
      pool.query('SELECT COUNT(DISTINCT taker) as c FROM trades'),
    ]);
    return { volume7d: Number(vol7d.rows[0].v), totalTrades: Number(totalTrades.rows[0].c), uniqueTraders: Number(uniqueTraders.rows[0].c) };
  },
});

/** Open interest across markets: the chain-based snapshot (services/openInterest.js) at each market's live mark. */
function totalOpenInterest() {
  let total = 0;
  for (const m of chain.MARKETS) {
    const mark = dataCache.tickers.get(m.id)?.markPrice || 0;
    total += oiService.openInterest(m.id, mark)?.openInterest || 0;
  }
  return total;
}

/** Vault NAV, total stake (self + delegated, every registered validator) and the insurance fund, in MRSN. */
async function networkTotals() {
  const [vault, vset, protocol] = await Promise.all([
    pool.query('SELECT total_tvl FROM vault_state ORDER BY id DESC LIMIT 1').then((r) => r.rows[0] || null).catch(() => null),
    chain.rpcCall('mersennet_validatorSet', []).catch(() => null),
    chain.getProtocol().catch(() => null),
  ]);
  return networkTotalsFrom(vault, vset, protocol, chain.unitsToMrsn);
}

async function computeStats() {
  const [vol24h, slow] = await Promise.all([
    pool.query(`SELECT COALESCE(SUM(${chain.notionalSql('trades')}), 0)::float8 as v FROM trades WHERE block_timestamp > NOW() - interval '24 hours'`),
    slowStats.get('all'),
  ]);
  if (!slow) throw new Error('stats not ready yet');
  const totals = await networkTotals();
  const openInterest = totalOpenInterest();
  return {
    volume24h: Number(vol24h.rows[0].v),
    volume7d: slow.volume7d,
    totalTrades: slow.totalTrades,
    uniqueTraders: slow.uniqueTraders,
    // MRSN, from the vault's last NAV, the validator set and the order-book protocol state
    // (null while a source is unreachable; these were fixed zeros until 10 Dec 2026).
    vaultTvl: totals.vaultTvl,
    totalStaked: totals.totalStaked,
    insuranceFund: totals.insuranceFund,
    openInterest,
  };
}

async function cachedStats() {
  const now = Date.now();
  if (statsCache.body && now - statsCache.at < STATS_TTL_MS) return statsCache.body;
  if (!statsCache.inflight) {
    statsCache.inflight = computeStats()
      .then((body) => { statsCache = { at: Date.now(), body, inflight: null }; return body; })
      .catch((e) => { statsCache.inflight = null; throw e; });
    // A caller served the stale body never awaits this refresh, so its failure
    // (on the replica, Postgres cancels queries that conflict with recovery)
    // would be an unhandled rejection, and Node exits on those.
    statsCache.inflight.catch(() => {});
  }
  // A stale body is better than a 1 s wait while the refresh runs.
  return statsCache.body || statsCache.inflight;
}

// Keep the cache warm so no request ever pays for the aggregate (first call
// after a restart included): refresh in the background every TTL.
setTimeout(() => cachedStats().catch(() => {}), 1500);
setInterval(() => { statsCache.at = 0; cachedStats().catch(() => {}); }, STATS_TTL_MS).unref?.();

async function handleStats(req, res) {
  try {
    const [agg, blockNum] = await Promise.all([cachedStats(), chain.getBlockNumber().catch(() => 0)]);
    res.set('Cache-Control', 'public, max-age=5');
    return res.json({
      volume24h: agg.volume24h,
      volume7d: agg.volume7d,
      totalTrades: agg.totalTrades,
      uniqueTraders: agg.uniqueTraders,
      markets: chain.MARKETS.length,
      blockHeight: blockNum,
      vaultTvl: agg.vaultTvl,
      totalStaked: agg.totalStaked,
      insuranceFund: agg.insuranceFund,
      // The testnet charges no maker/taker fee: no tiers are published until fees are charged.
      feeTiers: FEES_CHARGED ? FEE_TIERS : [],
      feesCharged: FEES_CHARGED,
      openInterest: agg.openInterest,
      statsAgeMs: Date.now() - statsCache.at,
      timestamp: Date.now(),
    });
  } catch (e) {
    return sendError(res, e, 'stats');
  }
}

router.get('/', handleStats);
router.get('/stats', handleStats);

router.get('/balance/:address', async (req, res) => {
  try {
    const balance = await chain.getBalance(req.params.address);
    res.json({ balance, timestamp: Date.now() });
  } catch (e) {
    sendError(res, e, 'stats');
  }
});

router.get('/block', async (req, res) => {
  try {
    const block = await chain.getBlockNumber();
    res.json({ blockNumber: block, timestamp: Date.now() });
  } catch (e) {
    sendError(res, e, 'stats');
  }
});

router.get('/health', async (req, res) => {
  try {
    await pool.query('SELECT 1');
    const block = await chain.getBlockNumber();
    res.json({ status: 'healthy', db: 'connected', chainBlock: block, timestamp: Date.now() });
  } catch (e) {
    res.status(503).json({ status: 'unhealthy', error: e.message });
  }
});

// /status — read-only mirror of the watchdog snapshot. Aggregates all critical
// signals (services, oracle, balances, disk, backups). Updated every minute by
// the systemd timer; falls back to live DB+chain probe if no snapshot present.
const fs = require('fs');
const STATUS_FILE = process.env.HEALTH_STATUS_FILE || '/var/log/mersennet-trade-health.json';
router.get('/status', async (req, res) => {
  try {
    if (fs.existsSync(STATUS_FILE)) {
      const raw = fs.readFileSync(STATUS_FILE, 'utf8');
      const snap = JSON.parse(raw);
      const ageSec = Math.floor((Date.now() - new Date(snap.timestamp).getTime()) / 1000);
      const stale = ageSec > 180;
      return res.status(snap.ok && !stale ? 200 : 503).json({
        ...snap,
        snapshot_age_s: ageSec,
        stale,
      });
    }
    await pool.query('SELECT 1');
    const block = await chain.getBlockNumber();
    res.json({ ok: true, fallback: true, db: 'connected', chainBlock: block, timestamp: Date.now() });
  } catch (e) {
    res.status(503).json({ ok: false, error: e.message });
  }
});

router.handleStats = handleStats;
module.exports = router;
