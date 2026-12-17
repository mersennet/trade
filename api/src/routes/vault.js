const { Router } = require('express');
const pool = require('../db/pool');
const chain = require('../services/chain');
const { strictLimiter } = require('../middleware/rateLimit');
const { sendError } = require('../middleware/httpError');

const router = Router();
const ETH_ADDR_RE = /^0x[0-9a-fA-F]{40}$/;

function validateAddress(addr) {
  return typeof addr === 'string' && ETH_ADDR_RE.test(addr);
}

// The vault is an on-chain contract now (MakerVault). Deposits and
// withdrawals are wallet-signed transactions to it; the indexer tails its
// events into vault_deposits / vault_state. These endpoints tell old clients.
const VAULT_ADDRESS = process.env.VAULT_ADDRESS || '0xe77F94c4Bf7D6d2E2371aFdE440a0b9b8a567725';
const gone = (_req, res) => res.status(410).json({
  error: 'The strategy vault is on-chain: send deposit()/withdraw(shares) to the MakerVault contract from your wallet.',
  vault: VAULT_ADDRESS,
});
router.post('/deposit', strictLimiter, gone);
router.post('/withdraw', strictLimiter, gone);

router.get('/info', async (_req, res) => {
  // Deposits work once contracts act as themselves on the CLOB (frame-caller switch).
  let activeFromBlock = null; let active = false; let height = null;
  try {
    const v = await chain.rpcCall('mersennet_orders_getAgents', [VAULT_ADDRESS]);
    activeFromBlock = Number(v?.frameCallerHeight || 0) || null; active = !!v?.frameCallerActive; height = Number(v?.height || 0) || null;
  } catch { /* leave unknown */ }
  res.json({
  address: VAULT_ADDRESS,
  activeFromBlock, active, height,
  symbol: 'mvMRSN',
  asset: 'MRSN',
  minDepositMrsn: 1,
  reserveBps: Number(process.env.VAULT_RESERVE_BPS || 1000),
  lpPointsPerMrsnDay: Number(process.env.LP_POINTS_PER_MRSN_DAY || 0.1),
  });
});

// A yearly rate is only shown once the vault has this much history: a 9% week
// compounded over a year reads as 9,000%, which says nothing about the vault.
const APY_MIN_HISTORY_DAYS = 90;
const DAY_MS = 86_400_000;

/**
 * The performance fields of /vault/state.
 *   return7d / return30d  share-price change over the window, in percent (as indexed)
 *   apy7d / apy30d        null until the vault has APY_MIN_HISTORY_DAYS of history;
 *                         then the window's return scaled to a year, not compounded
 *                         (return x 365 / days). The keys stay for old clients.
 * `firstEventAt`: time of the vault's first on-chain deposit, or null.
 */
function vaultPerformance(row, firstEventAt, now = Date.now()) {
  const num = (v) => { const n = Number(v ?? 0); return Number.isFinite(n) ? n : 0; };
  const return7d = num(row && row.return_7d);
  const return30d = num(row && row.return_30d);
  const first = firstEventAt == null ? NaN : new Date(firstEventAt).getTime();
  const historyDays = Number.isFinite(first) ? Math.max(0, (now - first) / DAY_MS) : 0;
  const yearly = (ret, days) => (historyDays >= APY_MIN_HISTORY_DAYS ? Math.round(ret * (365 / days) * 1e6) / 1e6 : null);
  return { apy7d: yearly(return7d, 7), apy30d: yearly(return30d, 30), return7d, return30d };
}

router.get('/state', async (req, res) => {
  try {
    const [state, first] = await Promise.all([
      pool.query('SELECT * FROM vault_state WHERE id = 1'),
      pool.query('SELECT MIN(created_at) AS at FROM vault_deposits WHERE tx_hash IS NOT NULL'),
    ]);
    const s = state.rows[0];
    if (!s) return res.json({ totalShares: 0, totalTvl: 0, totalPnl: 0, apy7d: null, apy30d: null, return7d: 0, return30d: 0, depositors: 0, updatedAt: null });
    res.json({
      totalShares: Number(s.total_shares),
      totalTvl: Number(s.total_tvl),
      totalPnl: Number(s.total_pnl),
      ...vaultPerformance(s, first.rows[0] && first.rows[0].at),
      depositors: s.depositors,
      updatedAt: s.updated_at,
    });
  } catch (e) {
    console.error('[vault] GET /state error:', e.message);
    sendError(res, e, 'vault');
  }
});

router.get('/user/:address', async (req, res) => {
  try {
    const addr = req.params.address.toLowerCase();
    if (!validateAddress(addr)) return res.status(400).json({ error: 'Invalid address' });

    const deposits = await pool.query(
      `SELECT action, amount, shares, vault_tvl_after, created_at, tx_hash
       FROM vault_deposits WHERE address = $1 ORDER BY created_at DESC LIMIT 50`,
      [addr]
    );

    const netShares = await pool.query(
      `SELECT COALESCE(SUM(CASE WHEN action = 'deposit' THEN shares ELSE -shares END), 0) as net_shares
       FROM vault_deposits WHERE address = $1`,
      [addr]
    );

    const state = await pool.query('SELECT total_shares, total_tvl FROM vault_state WHERE id = 1');
    const totalShares = Number(state.rows[0]?.total_shares || 1);
    const totalTvl = Number(state.rows[0]?.total_tvl || 0);
    const userShares = Number(netShares.rows[0]?.net_shares || 0);
    const userValue = totalShares > 0 ? (userShares / totalShares) * totalTvl : 0;

    res.json({
      address: addr,
      shares: userShares,
      value: userValue,
      shareOfVault: totalShares > 0 ? ((userShares / totalShares) * 100).toFixed(4) : '0',
      lpPoints: await pool.query('SELECT COALESCE(SUM(lp_points), 0)::float8 AS p FROM points_balance WHERE address = $1', [addr]).then((r) => Number(r.rows[0].p)).catch(() => 0),
      history: deposits.rows,
    });
  } catch (e) {
    console.error('[vault] GET /user error:', e.message);
    sendError(res, e, 'vault');
  }
});

module.exports = router;
module.exports.vaultPerformance = vaultPerformance;
module.exports.APY_MIN_HISTORY_DAYS = APY_MIN_HISTORY_DAYS;
