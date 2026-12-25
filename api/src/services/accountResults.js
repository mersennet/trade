/**
 * Exchange result per wallet, on record.
 *
 * The leaderboard, the portfolio and the trader page used to show the signed
 * cash flow of taker fills as "PnL" (a wallet that sold more than it bought
 * read as millions in profit). The real figure is the one the account page
 * computes (accountSummary.js): equity on the order book plus withdrawals
 * minus deposits. This job measures it for every wallet on the leaderboard
 * every 10 minutes and keeps one snapshot per wallet per hour, so a period's
 * PnL is "result now minus result at the start of the window".
 *
 *   account_result_snapshots (indexer/migrations/003_account_result_snapshots.sql)
 *     one row per (address, hour); the row of the current hour is overwritten
 *     by each run, so a past hour holds the last value measured in it
 *     (taken_at says when).
 *   leaderboard.pnl / pnl_pct
 *     rewritten after each run from the snapshots: alltime = latest result,
 *     daily/weekly/monthly = latest result minus the snapshot taken at or just
 *     before the start of the window (the oldest snapshot while history is
 *     shorter than the window). pnl_pct = pnl / total deposited, in percent.
 *     The indexer owns volume, trade_count, updated_at and which rows exist.
 *
 * Runs only against the primary database (a standby instance reads a replica)
 * and never throws: a failed run is logged and tried again 10 minutes later; a
 * wallet whose chain reads fail keeps its previous snapshot and values.
 */
const pool = require('../db/pool');
const chain = require('./chain');
const account = require('./accountSummary');

const TABLE = 'account_result_snapshots';
const RUN_MS = 10 * 60_000;
// After the startup cache warmers, which hold the explorer connections for a while.
const FIRST_RUN_MS = 90_000;
// About 8 RPC reads per wallet (account, one position per market). Five wallets
// at a time, each worker starting at most one wallet per 800 ms: about 50 reads
// a second, half of the node's per-IP limit, and 180 wallets take ~30 s.
const CONCURRENCY = 5;
const WALLET_PACE_MS = 800;
const DAY_MS = 86_400_000;
/** Window per leaderboard period: the same windows the indexer uses for volume. */
const PERIOD_MS = { daily: DAY_MS, weekly: 7 * DAY_MS, monthly: 30 * DAY_MS, alltime: null };
// pnl_pct is NUMERIC(20, 4): a result on a dust deposit must not overflow the column.
const PCT_LIMIT = 1e12;
/** The history endpoint keeps hourly points this far back and one point a day before that. */
const HOURLY_HISTORY_MS = 31 * DAY_MS;

const round = (n, decimals) => Math.round(n * 10 ** decimals) / 10 ** decimals;
const ms = (t) => (t instanceof Date ? t.getTime() : typeof t === 'number' ? t : Date.parse(t));
const iso = (t) => new Date(t).toISOString();

// ---------------------------------------------------------------------------
// Pure calculation (tested in test/accountResults.test.js)
// ---------------------------------------------------------------------------

/** Result as a percentage of everything the wallet deposited; 0 when it deposited nothing. */
function returnOnDeposits(result, deposited) {
  const r = Number(result);
  const d = Number(deposited);
  if (!Number.isFinite(r) || !Number.isFinite(d) || d <= 0) return 0;
  return Math.max(-PCT_LIMIT, Math.min(PCT_LIMIT, round((r / d) * 100, 4)));
}

/**
 * PnL of a period from a wallet's snapshots.
 *   current      the wallet's latest result
 *   snapshots    [{ at, result }] in any order (at: Date, ms or ISO string)
 *   windowStart  start of the period (ms), or null for all time
 * Baseline = the latest snapshot taken at or before windowStart. When none is
 * that old, the oldest snapshot is the baseline and `short` is true: the figure
 * then covers only the time since `since`.
 * Returns { pnl, since (ms or null), short }.
 */
function periodPnl(current, snapshots, windowStart) {
  const now = Number(current);
  if (windowStart == null) return { pnl: now, since: null, short: false };
  let baseline = null;
  let oldest = null;
  for (const s of snapshots || []) {
    const at = ms(s.at);
    const result = Number(s.result);
    if (!Number.isFinite(at) || !Number.isFinite(result)) continue;
    if (!oldest || at < oldest.at) oldest = { at, result };
    if (at <= windowStart && (!baseline || at > baseline.at)) baseline = { at, result };
  }
  if (baseline) return { pnl: now - baseline.result, since: windowStart, short: false };
  if (oldest) return { pnl: now - oldest.result, since: oldest.at, short: true };
  return { pnl: 0, since: null, short: true };
}

/**
 * What the leaderboard response says about a period's PnL: the time it is
 * measured from (ISO, null for all time or while nothing is recorded) and
 * whether history is still shorter than the window.
 */
function pnlSince(period, oldestSnapshotAt, now = Date.now()) {
  const window = PERIOD_MS[period];
  if (window == null) return { since: null, short: false };
  const oldest = oldestSnapshotAt == null ? NaN : ms(oldestSnapshotAt);
  if (!Number.isFinite(oldest)) return { since: null, short: true };
  const start = now - window;
  return oldest <= start ? { since: iso(start), short: false } : { since: iso(oldest), short: true };
}

/**
 * Leaderboard values of one wallet for every period.
 *   latest    { result, deposited } the wallet's newest snapshot, or null
 *   baselines { daily, weekly, monthly }: for each, the snapshots that may serve
 *             as baseline ({ at, result }): the one at or before the window start
 *             and the wallet's oldest
 * A wallet never measured gets zeros (no figure from the old method survives).
 * Returns { daily: { pnl, pnlPct }, weekly, monthly, alltime }.
 */
function leaderboardValues(latest, baselines, now = Date.now()) {
  const out = {};
  for (const [period, window] of Object.entries(PERIOD_MS)) {
    if (!latest) { out[period] = { pnl: 0, pnlPct: 0 }; continue; }
    const start = window == null ? null : now - window;
    const { pnl } = periodPnl(latest.result, (baselines && baselines[period]) || [], start);
    out[period] = { pnl: round(pnl, 6), pnlPct: returnOnDeposits(pnl, latest.deposited) };
  }
  return out;
}

/**
 * Points for the result chart, oldest first: every hourly point of the last
 * 31 days, and the last point of each UTC day before that.
 */
function thinHistory(points, now = Date.now()) {
  const sorted = [...points].sort((a, b) => a.time - b.time);
  const cutoff = now - HOURLY_HISTORY_MS;
  const out = [];
  for (const p of sorted) {
    const prev = out[out.length - 1];
    const sameOldDay = prev && p.time < cutoff && Math.floor(prev.time / DAY_MS) === Math.floor(p.time / DAY_MS);
    if (sameOldDay) out[out.length - 1] = p; else out.push(p);
  }
  return out;
}

/** Ranges of the result charts (the buttons on the portfolio and trader pages). */
const RANGE_MS = { '24h': DAY_MS, '7d': 7 * DAY_MS, '30d': 30 * DAY_MS, all: null };

/**
 * The window a history request asks for, from its query string.
 *   range  24h, 7d, 30d or all
 *   since  a time: ISO, or Unix milliseconds or seconds
 * Neither: the whole history (the endpoint's behaviour before the ranges).
 * `since` wins over `range`. Returns { since: ms or null } or { error }.
 */
function historyWindow(query, now = Date.now()) {
  const { range, since } = query || {};
  if (since != null && since !== '') {
    const text = String(since);
    const unix = /^\d+(\.\d+)?$/.test(text);
    // Date.parse alone reads almost anything as a date ("1,2"): ISO only.
    let at = unix ? Number(text) : /^\d{4}-\d{2}-\d{2}([T ][\d:.]+(Z|[+-]\d{2}:?\d{2})?)?$/.test(text) ? Date.parse(text) : NaN;
    if (unix && at < 1e12) at *= 1000; // seconds
    if (!Number.isFinite(at) || at < 0) return { error: 'since must be a time: ISO 8601, or Unix milliseconds or seconds' };
    return { since: Math.min(at, now) };
  }
  if (range != null && range !== '') {
    const key = String(range).toLowerCase();
    if (!Object.prototype.hasOwnProperty.call(RANGE_MS, key)) return { error: `range must be one of ${Object.keys(RANGE_MS).join(', ')}` };
    return { since: RANGE_MS[key] == null ? null : now - RANGE_MS[key] };
  }
  return { since: null };
}

// ---------------------------------------------------------------------------
// Database and chain
// ---------------------------------------------------------------------------

const logged = new Set();
function logOnce(key, message) {
  if (logged.has(key)) return;
  logged.add(key);
  console.log(message);
}
const isMissingTable = (e) => !!e && e.code === '42P01'; // undefined_table
const sleep = (t) => new Promise((resolve) => setTimeout(resolve, t));

/** Run `fn` over `items`, `size` at a time; `fn` must not throw. */
async function inPool(items, size, fn) {
  let next = 0;
  const worker = async () => { while (next < items.length) await fn(items[next++]); };
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, worker));
}

/**
 * Measure every wallet: one explorer query for all deposits and withdrawals,
 * then the chain reads per wallet. Returns { rows, skipped }; a wallet whose
 * reads fail is left out (its previous snapshot stays the latest).
 */
async function measure(addresses, protocol) {
  const flows = await account.collateralFlows(addresses, account.settlementHeight(protocol));
  const rows = [];
  let skipped = 0;
  await inPool(addresses, CONCURRENCY, async (address) => {
    const started = Date.now();
    try {
      const { deposited, withdrawn: requested, error } = flows.get(address);
      if (error) throw error;
      const { equity, native, realized } = await account.exchangeEquity(address, { strict: true });
      const withdrawn = account.paidWithdrawals({ deposited, withdrawn: requested, realized, native });
      const result = account.exchangeResult({ equity, deposited, withdrawn });
      if (![result, equity, deposited, withdrawn].every(Number.isFinite)) throw new Error('not a number');
      rows.push({ address, result: round(result, 6), equity: round(equity, 6), deposited: round(deposited, 6), withdrawn: round(withdrawn, 6) });
    } catch (e) {
      skipped += 1;
      if (skipped <= 3) console.log(`[results] ${address} skipped (keeps its previous value): ${e.message}`);
    }
    await sleep(Math.max(0, WALLET_PACE_MS - (Date.now() - started)));
  });
  return { rows, skipped };
}

/** Upsert this run's values into the row of the current hour, one statement. */
async function store(rows, db = pool) {
  if (!rows.length) return;
  await db.query(
    // One input row per wallet, built from five parallel arrays.
    `INSERT INTO ${TABLE} (address, hour, result, equity, deposited, withdrawn, taken_at)
     SELECT v.address, date_trunc('hour', now()), v.result, v.equity, v.deposited, v.withdrawn, now()
       FROM unnest($1::text[], $2::numeric[], $3::numeric[], $4::numeric[], $5::numeric[])
            AS v(address, result, equity, deposited, withdrawn)
     ON CONFLICT (address, hour) DO UPDATE SET
       result = EXCLUDED.result, equity = EXCLUDED.equity,
       deposited = EXCLUDED.deposited, withdrawn = EXCLUDED.withdrawn, taken_at = EXCLUDED.taken_at`,
    [rows.map((r) => r.address), rows.map((r) => r.result), rows.map((r) => r.equity), rows.map((r) => r.deposited), rows.map((r) => r.withdrawn)],
  );
}

/**
 * One snapshot per wallet: the newest taken at or before `at` (`at` null: the
 * newest of all), or with `oldest` the wallet's first. Wallets without one are
 * absent from the Map. One primary-key probe per wallet, whatever the table's size.
 */
async function snapshotPerWallet(addresses, { at = null, oldest = false } = {}, db = pool) {
  // A row's taken_at lies inside its hour, so in the bounded form "hour <= at"
  // only narrows the index range and "taken_at <= at" decides.
  const bounded = !oldest && at != null;
  const { rows } = await db.query(
    `SELECT w.address, s.result::float8 AS result, s.deposited::float8 AS deposited, s.taken_at
       FROM unnest($1::text[]) AS w(address)
      CROSS JOIN LATERAL (
            SELECT result, deposited, taken_at
              FROM ${TABLE}
             WHERE address = w.address
               ${bounded ? 'AND hour <= $2 AND taken_at <= $2' : ''}
             ORDER BY hour ${oldest ? 'ASC' : 'DESC'}
             LIMIT 1) AS s`,
    bounded ? [addresses, iso(at)] : [addresses],
  );
  return new Map(rows.map((r) => [r.address, { at: r.taken_at, result: r.result, deposited: r.deposited }]));
}

/** Rewrite leaderboard.pnl and pnl_pct of every wallet and period from the snapshots. */
async function publish(addresses, now = Date.now(), db = pool) {
  const windows = Object.entries(PERIOD_MS).filter(([, w]) => w != null);
  // Five small lookups, one after the other (one connection at a time).
  const latest = await snapshotPerWallet(addresses, {}, db);
  const oldest = await snapshotPerWallet(addresses, { oldest: true }, db);
  const atStart = [];
  for (const [, w] of windows) atStart.push(await snapshotPerWallet(addresses, { at: now - w }, db));
  const values = new Map();
  for (const address of addresses) {
    const baselines = {};
    windows.forEach(([period], i) => { baselines[period] = [atStart[i].get(address), oldest.get(address)].filter(Boolean); });
    values.set(address, leaderboardValues(latest.get(address) || null, baselines, now));
  }
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    // The indexer rewrites the same rows every 5 minutes in one statement. Two
    // multi-row writers can deadlock on row order, so this one waits for the
    // table first (readers are not blocked) and holds it for a few milliseconds.
    // If the indexer's statement outlasts the timeout the run fails and the next
    // one publishes; the snapshots are already stored.
    await client.query("SET LOCAL lock_timeout = '120s'");
    await client.query('LOCK TABLE leaderboard IN SHARE ROW EXCLUSIVE MODE');
    for (const period of Object.keys(PERIOD_MS)) {
      await client.query(
        // updated_at is left alone on purpose: the indexer's leaderboard job removes
        // the rows it did not rewrite by that column, and only it may refresh it.
        // win/loss counts and best/worst trade came from the cash-flow method: zero.
        `UPDATE leaderboard AS l
            SET pnl = v.pnl, pnl_pct = v.pnl_pct,
                win_count = 0, loss_count = 0, best_trade = 0, worst_trade = 0
           FROM unnest($2::text[], $3::numeric[], $4::numeric[]) AS v(address, pnl, pnl_pct)
          WHERE l.period = $1 AND LOWER(l.address) = v.address`,
        [period, addresses, addresses.map((a) => values.get(a)[period].pnl), addresses.map((a) => values.get(a)[period].pnlPct)],
      );
    }
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

let running = false;
/** One pass. Never throws. */
async function run() {
  if (running) return;
  running = true;
  const started = Date.now();
  try {
    const { rows: [state] } = await pool.query(
      `SELECT pg_is_in_recovery() AS standby, to_regclass('${TABLE}') IS NOT NULL AS has_table`,
    );
    if (state.standby) { logOnce('standby', '[results] read-only replica: the results job runs on the primary only'); return; }
    if (!state.has_table) { logOnce('table', `[results] table ${TABLE} does not exist yet (indexer/migrations/003): job idle until it does`); return; }
    // Collateral units are converted with the live protocol parameters: without them no figure is recorded.
    const protocol = await chain.getProtocol();
    if (!protocol) { console.log('[results] protocol parameters unavailable, run skipped'); return; }
    // Every wallet on the board, any period (stored as the indexer wrote them; compared lower-case).
    const { rows: wallets } = await pool.query('SELECT DISTINCT LOWER(address) AS address FROM leaderboard');
    const addresses = wallets.map((r) => r.address).filter((a) => /^0x[0-9a-f]{40}$/.test(a));
    if (!addresses.length) return;
    const { rows, skipped } = await measure(addresses, protocol);
    await store(rows);
    await publish(addresses);
    console.log(`[results] ${rows.length} wallets measured, ${skipped} skipped, ${Math.round((Date.now() - started) / 1000)} s`);
  } catch (e) {
    console.log('[results] run failed (next try in 10 min):', e.message);
  } finally {
    running = false;
  }
}

let timer = null;
function start() {
  if (timer) return;
  setTimeout(run, FIRST_RUN_MS).unref();
  timer = setInterval(run, RUN_MS);
  timer.unref();
}

// ---------------------------------------------------------------------------
// Reads for the routes (work on the standby's replica too)
// ---------------------------------------------------------------------------

/**
 * Deposits and withdrawals as steps between hourly snapshots: [{ time, amount }], MRSN,
 * positive for money put in. Less than one MRSN is rounding. Pure.
 */
function flowsOf(rows) {
  const out = [];
  for (let i = 1; i < rows.length; i++) {
    const net = (rows[i].deposited - rows[i - 1].deposited) - (rows[i].withdrawn - rows[i - 1].withdrawn);
    if (Math.abs(net) >= 1) out.push({ time: iso(rows[i].taken_at), amount: round(net, 2) });
  }
  return out.slice(-50);
}

/**
 * Hourly result snapshots of one wallet for the charts: { address, points, latest }.
 * With `since` (ms): the points from the snapshot taken at or just before it
 * (the baseline the change over the range is measured from, the same rule as
 * periodPnl) to the newest; when no snapshot is that old, all of them.
 * `latest` is the newest snapshot either way.
 */
async function history(address, db = pool, { since = null } = {}) {
  const addr = String(address).toLowerCase();
  let rows = [];
  try {
    ({ rows } = await db.query(
      since == null
        ? `SELECT taken_at, result::float8 AS result, equity::float8 AS equity,
              deposited::float8 AS deposited, withdrawn::float8 AS withdrawn
         FROM ${TABLE} WHERE address = $1 ORDER BY hour`
        // A row's taken_at lies inside its hour: "hour <= $2" narrows the index range, "taken_at <= $2" decides.
        : `SELECT taken_at, result::float8 AS result, equity::float8 AS equity,
              deposited::float8 AS deposited, withdrawn::float8 AS withdrawn
         FROM ${TABLE}
        WHERE address = $1
          AND hour >= COALESCE((SELECT hour FROM ${TABLE}
                                 WHERE address = $1 AND hour <= $2 AND taken_at <= $2
                                 ORDER BY hour DESC LIMIT 1), '-infinity'::timestamptz)
        ORDER BY hour`,
      since == null ? [addr] : [addr, iso(since)],
    ));
  } catch (e) {
    if (!isMissingTable(e)) throw e;
    logOnce('table-read', `[results] table ${TABLE} does not exist yet: result history is empty`);
  }
  const last = rows[rows.length - 1];
  return {
    address: addr,
    points: thinHistory(rows.map((r) => ({ time: ms(r.taken_at), result: r.result })))
      .map((p) => ({ time: iso(p.time), result: p.result })),
    flows: flowsOf(rows),
    latest: last
      ? { time: iso(last.taken_at), result: last.result, equity: last.equity, deposited: last.deposited, withdrawn: last.withdrawn }
      : null,
    updateMinutes: RUN_MS / 60_000,
    ...(since == null ? {} : { since: iso(since) }),
  };
}

// The oldest snapshot never changes once there is one: read it once, and while
// there is none look again at most once a minute.
let oldestCache = { at: 0, value: null };
async function oldestSnapshotAt(db = pool) {
  if (oldestCache.value || Date.now() - oldestCache.at < 60_000) return oldestCache.value;
  let value = null;
  try {
    const { rows } = await db.query(`SELECT taken_at FROM ${TABLE} ORDER BY hour, taken_at LIMIT 1`);
    value = rows[0] ? rows[0].taken_at : null;
  } catch (e) {
    if (!isMissingTable(e)) throw e;
    logOnce('table-read', `[results] table ${TABLE} does not exist yet: result history is empty`);
  }
  oldestCache = { at: Date.now(), value };
  return value;
}

module.exports = {
  start, run, flowsOf, history, oldestSnapshotAt, historyWindow,
  periodPnl, pnlSince, returnOnDeposits, leaderboardValues, thinHistory,
  measure, store, publish, snapshotPerWallet,
  PERIOD_MS, RANGE_MS, RUN_MS,
};
