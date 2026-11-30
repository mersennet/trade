/**
 * Protocol upgrades — the height-activated consensus switches, as a record.
 *
 * Two jobs:
 *  1. While an upgrade is ahead, keep an hourly snapshot of the ETA we showed
 *     for it (`protocol_upgrade_estimates`), so the estimate is on record
 *     before the real time exists.
 *  2. Once the height has passed, read the block's timestamp (the actual
 *     activation time) and report it against the estimates: the one of
 *     record (announced, or the earliest live one at least six hours out)
 *     and the last one shown before activation.
 *
 * Read by GET /api/v1/protocol/upgrades (explorer /upgrades page, terminal
 * staking panel). `upcomingSwitches()` in chain.js stays the live schedule.
 */
const pool = require('../db/pool');
const chain = require('./chain');

const STANDBY = process.env.API_ROLE === 'standby';

/** Everything the RPC exposes as a switch, past or future, by key → height. */
const VSET_KEYS = ['activationHeight', 'benchHeight', 'jailEscalationHeight', 'rewardsToOperatorHeight', 'maxValidatorsHeight'];
async function allSwitches() {
  const [p, vset] = await Promise.all([
    chain.getProtocol(),
    chain.rpcCall('mersennet_validatorSet', []).catch(() => null),
  ]);
  if (!p) return null;
  const all = { ...(p.switches || {}), ...chain.BUILTIN_SWITCHES }; // network schedule wins
  const vp = vset && vset.params;
  if (vp) for (const k of VSET_KEYS) if (typeof vp[k] === 'number' && vp[k] > 0) all[k] = vp[k];
  return { height: Number(p.height) || 0, all };
}

/** Label (one line) and what changed (one sentence) per switch key. */
const META = {
  activationHeight: ['Open validator set', 'Permissionless registration: any node with the minimum self-stake can register; the top validators by stake produce blocks, recomputed every epoch.'],
  rewardsToOperatorHeight: ['Block rewards to the operator wallet', 'Rewards are credited to the operator address instead of the node identity.'],
  benchHeight: ['Benching after 3 missed leader slots', 'A validator that misses three leader slots leaves the rotation until the epoch boundary.'],
  jailEscalationHeight: ['Escalating jail', 'Consecutive jails last 1, 2, 4, 8, 16 then 24 epochs.'],
  maxValidatorsHeight: ['Up to 50 validators', 'The active set grows from 12 to 50 slots at the epoch boundary: every registered validator with the minimum self-stake produces blocks, still ranked by stake if more than 50 register.'],
  agentDelegationHeight: ['Agent keys for one-click trading', 'setAgent / revokeAgent on the order-book precompile: a delegated key trades for the owner until its expiry.'],
  priceScaleHeight: ['$0.01 ticks on MRSN, SOL and ARB', 'Those markets move to priceScale 100; on-chain prices are human × 100 and the order books are rescaled in place.'],
  frameCallerHeight: ['Contracts own their CLOB accounts', 'Precompiles authorise the calling frame (msg.sender), not the transaction origin — contracts such as the Maker Vault act as themselves.'],
  settlementHeight: ['Settlement, margin and liquidations', 'One collateral unit = one MRSN, realized PnL settles into collateral at every fill, 10% initial / 5% maintenance margin, keeper liquidations, self-trade prevention.'],
  revertReasonsHeight: ['Order-book errors as reverts', 'A refused order-book or staking call returns its reason (Error(string)) and charges only its base gas, instead of failing silently and burning the whole gas limit. Wallets and the terminal show why an order was refused.'],
  mrsnRepairHeight: ['MRSN/USD repair', 'Every node cancelled the MRSN/USD orders outside $34.50–$345, re-entered the positions opened on the broken book at $115 and reset the mark to $115.'],
  rejoinWindowHeight: ['Liquidation accounting made one value on every node', 'Until block 2,850,900, a node whose liquidation accounting still carries the 26 units the 8 Oct repair left on some nodes gives them back, so every node holds the same state.'],
  securityForkHeight: ['Signature checks on every block, order price band', "Every node checks the signature on every transaction in a block and that the block's hash matches its contents; a resting order whose owner cannot cover the fill is cancelled instead of blocking the book; orders priced more than 10x from the last trade are refused."],
  markPriceHeight: ['Bounded mark price, circuit breaker; ARB relisted at its real price', "Positions are marked at a mark that moves at most 2% a block toward the median of the last trade and the best bid and ask, so one print cannot move it. A mark that reaches 3x (or a third of) the epoch's opening halts the market until a repair, with positions held at the opening mark. A liquidation fills only within 5% of the mark; the rest is closed on the keeper's next call. ARB/USD is relisted on $0.0001 ticks at its real price: at this block its resting orders are cancelled and open ARB positions close at the last trade, profit or loss settled as any close. From this block anyone can add MRSN to the insurance fund (contributeInsurance); it pays down bad debt first."],
  usdcMarginOffHeight: ['Test USDC stops counting as margin', 'The test USDC is free to mint: from this block it counts 0 toward margin and new deposits of it are refused. USDC already deposited can be withdrawn any time.'],
  feeFloorHeight: ['Gas-price floor and fee split', 'The base fee never falls below 1 gwei (it still rises with usage). Of the base fee each block collects, 50% goes to the protocol treasury, 25% to the block proposer and 25% is burned. A transaction priced under the floor is refused; a block declaring a lower base fee is invalid.'],
  restartGraceHeight: ['Restart grace for validators', 'One bad epoch (a restart, an upgrade, a short outage) no longer jails a validator: it is jailed only when a second bad epoch follows the first.'],
  delegatorShareHeight: ['Delegators earn their full share', "Delegators earn D / (S + D) of their validator's block reward before commission (S self-stake, D delegations); before this block the split paid them D / (S + 2D). Delegators underpaid since 27 Oct are made whole from the treasury."],
  precompileRollbackHeight: ['Contract calls into the order-book and staking precompiles', 'A consensus fix for how the order-book and staking precompiles handle calls made from contracts (release 0b3596d).'],
  timestampOrderHeight: ['Block timestamps never go back', "A block stamped earlier than its parent is invalid, and a leader's failover clock counts from the newer of the head and its parent, so one late clock cannot stall the next leaders."],
};
const labelOf = (k) => (META[k] ? META[k][0] : k);
const detailOf = (k) => (META[k] ? META[k][1] : '');

// ---- estimates -----------------------------------------------------------

async function ensureSchema() {
  if (STANDBY) return;
  await pool.query(`CREATE TABLE IF NOT EXISTS protocol_upgrade_estimates (
    id bigserial PRIMARY KEY,
    key text NOT NULL,
    height bigint NOT NULL,
    recorded_at timestamptz NOT NULL,
    eta_at timestamptz NOT NULL,
    blocks_left integer,
    block_time numeric,
    source text NOT NULL DEFAULT 'live',
    UNIQUE (key, height, recorded_at, source)
  )`);
  await pool.query('CREATE INDEX IF NOT EXISTS protocol_upgrade_estimates_kh ON protocol_upgrade_estimates (key, height, recorded_at)');
  await pool.query(`CREATE TABLE IF NOT EXISTS protocol_upgrade_activations (
    height bigint PRIMARY KEY,
    activated_at timestamptz NOT NULL,
    block_hash text,
    source text NOT NULL DEFAULT 'rpc',
    recorded_at timestamptz NOT NULL DEFAULT now()
  )`);
}

/** One live snapshot per upcoming switch per hour (the first one immediately). */
async function snapshot() {
  const s = await chain.upcomingSwitches();
  if (!s || !s.switches.length) return 0;
  let n = 0;
  for (const sw of s.switches) {
    const { rows } = await pool.query(
      `SELECT max(recorded_at) AS last FROM protocol_upgrade_estimates WHERE key = $1 AND height = $2 AND source = 'live'`,
      [sw.key, sw.height],
    );
    const last = rows[0] && rows[0].last ? new Date(rows[0].last).getTime() : 0;
    if (Date.now() - last < 55 * 60_000) continue;
    await pool.query(
      `INSERT INTO protocol_upgrade_estimates (key, height, recorded_at, eta_at, blocks_left, block_time, source)
       VALUES ($1, $2, now(), $3, $4, $5, 'live') ON CONFLICT DO NOTHING`,
      [sw.key, sw.height, sw.etaAt, sw.blocksLeft, s.blockTimeSec],
    );
    n++;
  }
  return n;
}

async function estimatesFor(key, height) {
  const { rows } = await pool.query(
    `SELECT source, recorded_at, eta_at, blocks_left, block_time FROM protocol_upgrade_estimates
     WHERE key = $1 AND height = $2 ORDER BY recorded_at`,
    [key, height],
  );
  return rows.map((r) => ({
    source: r.source,
    recordedAt: new Date(r.recorded_at).toISOString(),
    etaAt: new Date(r.eta_at).toISOString(),
    blocksLeft: r.blocks_left == null ? null : Number(r.blocks_left),
    blockTimeSec: r.block_time == null ? null : Number(r.block_time),
  }));
}

// ---- actual activation time ------------------------------------------------

// Activation times are kept in protocol_upgrade_activations: the public RPC
// only serves the last ~1,000 blocks until the history release ships, so the
// block at an upgrade height must be read while it is in that window (the
// snapshot job does this every 5 min) — or from the explorer indexer, which
// holds every block since genesis in the sibling database.
const { Pool } = require('pg');
let explorerPool = null;
function explorerDb() {
  if (explorerPool) return explorerPool;
  const url = process.env.EXPLORER_DATABASE_URL
    || (process.env.DATABASE_URL || '').replace(/\/[^/?]+(\?.*)?$/, '/mersennet_explorer$1');
  if (!url) return null;
  explorerPool = new Pool({ connectionString: url, max: 2, idleTimeoutMillis: 30_000, connectionTimeoutMillis: 4000 });
  explorerPool.on('error', (e) => console.log('[upgrades] explorer db:', e.message));
  return explorerPool;
}

const blockTimeCache = new Map(); // height → { at, hash } (finalized blocks never change)
async function activatedAt(height) {
  if (blockTimeCache.has(height)) return blockTimeCache.get(height).at;
  // 1. our own record
  try {
    const { rows } = await pool.query('SELECT activated_at, block_hash FROM protocol_upgrade_activations WHERE height = $1', [height]);
    if (rows[0]) { const v = { at: new Date(rows[0].activated_at).toISOString(), hash: rows[0].block_hash }; blockTimeCache.set(height, v); return v.at; }
  } catch { /* table may not exist yet on a fresh standby */ }
  let found = null;
  // 2. the node, while the block is inside its served window
  const b = await chain.rpcCall('eth_getBlockByNumber', ['0x' + height.toString(16), false]).catch(() => null);
  if (b && b.timestamp) found = { at: new Date(parseInt(b.timestamp, 16) * 1000).toISOString(), hash: b.hash || null, source: 'rpc' };
  // 3. the explorer indexer (every block since genesis)
  if (!found) {
    const db = explorerDb();
    if (db) {
      try {
        const { rows } = await db.query('SELECT timestamp, hash FROM blocks WHERE number = $1', [height]);
        if (rows[0]) found = { at: new Date(Number(rows[0].timestamp) * 1000).toISOString(), hash: rows[0].hash || null, source: 'indexer' };
      } catch (e) { console.log('[upgrades] explorer db lookup:', e.message); }
    }
  }
  if (!found) return null;
  blockTimeCache.set(height, found);
  if (!STANDBY) {
    await pool.query(
      `INSERT INTO protocol_upgrade_activations (height, activated_at, block_hash, source) VALUES ($1, $2, $3, $4) ON CONFLICT (height) DO NOTHING`,
      [height, found.at, found.hash, found.source],
    ).catch((e) => console.log('[upgrades] store activation:', e.message));
  }
  return found.at;
}

/** Resolve and store activation times for every switch whose height has passed. */
async function recordActivations() {
  const sw = await allSwitches();
  if (!sw) return 0;
  let n = 0;
  for (const height of new Set(Object.values(sw.all))) {
    if (height > sw.height) continue;
    if (blockTimeCache.has(height)) continue;
    if (await activatedAt(height)) n++;
  }
  return n;
}

/**
 * Estimate of record: the announced one if there is one; otherwise the
 * earliest live snapshot taken at least six hours before activation;
 * otherwise the earliest snapshot at all. `final` is the last one shown.
 */
function pick(estimates, actualMs) {
  if (!estimates.length) return { record: null, dayBefore: null, final: null };
  const announced = estimates.find((e) => e.source === 'announced');
  const live = estimates.filter((e) => e.source === 'live');
  const lead = (e) => actualMs - new Date(e.recordedAt).getTime();
  const early = live.find((e) => lead(e) >= 6 * 3600_000);
  const record = announced || early || estimates[0];
  // The live estimate closest to one day out (within 18–30 h), when there is one.
  const dayBefore = live
    .filter((e) => lead(e) >= 18 * 3600_000 && lead(e) <= 30 * 3600_000)
    .sort((a, b) => Math.abs(lead(a) - 24 * 3600_000) - Math.abs(lead(b) - 24 * 3600_000))[0] || null;
  const before = live.filter((e) => lead(e) >= 0);
  const final = before.length ? before[before.length - 1] : null;
  return {
    record,
    dayBefore: dayBefore && dayBefore !== record ? dayBefore : null,
    final: final && final !== record && final !== dayBefore ? final : null,
  };
}

const deltaSec = (actualIso, etaIso) => Math.round((new Date(actualIso).getTime() - new Date(etaIso).getTime()) / 1000);

// ---- the report --------------------------------------------------------------

let reportCache = { at: 0, value: null };
async function report() {
  if (reportCache.value && Date.now() - reportCache.at < 20_000) return reportCache.value;
  const [sw, live] = await Promise.all([allSwitches(), chain.upcomingSwitches()]);
  if (!sw) return { blockTimeSec: live.blockTimeSec, height: null, upcoming: [], completed: [] };

  const upcoming = live.switches.map((s) => ({ ...s, label: labelOf(s.key), detail: detailOf(s.key) }));
  // Announced estimate (if any) next to the live one, so the UI can show drift while it is still ahead.
  for (const u of upcoming) {
    const est = await estimatesFor(u.key, u.height);
    const announced = est.find((e) => e.source === 'announced');
    const first = est.find((e) => e.source === 'live');
    u.announcedAt = announced ? announced.etaAt : null;
    u.firstEstimateAt = first ? first.etaAt : null;
    u.firstEstimateRecordedAt = first ? first.recordedAt : null;
  }

  const completed = [];
  for (const [key, height] of Object.entries(sw.all)) {
    if (height > sw.height) continue;
    const actual = await activatedAt(height);
    const estimates = await estimatesFor(key, height);
    const { record, dayBefore, final } = pick(estimates, actual ? new Date(actual).getTime() : Date.now());
    const withDelta = (e) => (e ? { ...e, deltaSec: actual ? deltaSec(actual, e.etaAt) : null } : null);
    completed.push({
      key, label: labelOf(key), detail: detailOf(key), height,
      activatedAt: actual,
      estimate: withDelta(record),
      dayBeforeEstimate: withDelta(dayBefore),
      finalEstimate: withDelta(final),
      estimates,
    });
  }
  completed.sort((a, b) => b.height - a.height || a.key.localeCompare(b.key));
  const value = { blockTimeSec: live.blockTimeSec, height: sw.height, upcoming, completed };
  reportCache = { at: Date.now(), value };
  return value;
}

function start() {
  if (STANDBY) return;
  const tick = async () => {
    const n = await snapshot();
    const a = await recordActivations();
    if (n || a) console.log(`[upgrades] ${n} new estimate snapshot(s), ${a} activation(s) recorded`);
  };
  ensureSchema()
    .then(tick)
    .then(() => console.log('[upgrades] estimates and activations on record'))
    .catch((e) => console.log('[upgrades] init:', e.message));
  setInterval(() => tick().catch((e) => console.log('[upgrades] tick:', e.message)), 5 * 60_000).unref();
}

module.exports = { start, report, snapshot, recordActivations, labelOf, detailOf, META };
