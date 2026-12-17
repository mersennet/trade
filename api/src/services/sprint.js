/**
 * The weekly sprint, the one live competition: every week (Monday 00:00 UTC
 * to the next Monday 00:00 UTC) the three wallets with the most traded volume
 * receive 3,000, 2,000 and 1,000 bonus points. The indexer makes the award
 * (indexer/index.js awardWeeklySprint, table weekly_sprint_awards); this
 * module only reads: the standings of the running week, the past winners, and
 * a second board for the same week ranked by exchange result.
 *
 * Standings: a fill counts for its taker and for its maker; bots, the Maker
 * Vault and excluded wallets (excluded_addresses) are left out. This is the
 * query GET /api/v1/points/sprint has always run, moved here unchanged and
 * without its top-ten limit. (The award itself counts only trades that earn
 * points, the indexer's rule for markets listed without a real price; the
 * standings shown during the week do not apply that filter.)
 *
 * Result board: for display only. No prize for it exists anywhere in the
 * code. For each wallet with at least RESULT_MIN_VOLUME_USD of volume this
 * week: its latest exchange result minus its result at the start of the week,
 * from the hourly snapshots (services/accountResults.js, the leaderboard's
 * figure and the leaderboard's baseline rule).
 */
const pool = require('../db/pool');
const chain = require('./chain');
const results = require('./accountResults');
const { createTtlCache } = require('./ttlCache');

const PRIZES = [3000, 2000, 1000];
const WEEK_MS = 7 * 86_400_000;
const RESULT_MIN_VOLUME_USD = 10_000;
/** Rows of each board in a response; the viewer's own place is reported whatever it is. */
const BOARD_ROWS = 100;
const WINNER_WEEKS = 26;

const round = (n, d = 4) => Math.round((Number(n) || 0) * 10 ** d) / 10 ** d;
const iso = (t) => new Date(t).toISOString();
const lower = (a) => String(a || '').toLowerCase();

// ---------------------------------------------------------------------------
// Pure parts (tested in test/sprint.test.js)
// ---------------------------------------------------------------------------

/** The running week: { start, end } as Dates, Monday 00:00 UTC to the next Monday 00:00 UTC. */
function weekBounds(now = Date.now()) {
  const d = new Date(now);
  const start = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  start.setUTCDate(start.getUTCDate() - ((start.getUTCDay() + 6) % 7));
  return { start, end: new Date(start.getTime() + WEEK_MS) };
}

/** Query rows (already ordered by volume, largest first) as ranked standings. */
function rankStandings(rows) {
  return (rows || []).map((r, i) => ({ rank: i + 1, address: lower(r.address), volume: Number(r.volume) || 0, trades: Number(r.trades) || 0 }));
}

/**
 * Where a wallet stands on the volume board.
 *   rank          its place, or null when it has no volume this week
 *   prize         the points its place wins if the week ended now, or null
 *   behindPrize   USD of volume between it and the last prize place (null inside the prizes)
 *   aheadOfNext   for a prize place: USD of volume over the first place without a prize (null when there is none)
 */
function volumeStanding(standings, address, prizes = PRIZES) {
  const me = lower(address);
  if (!/^0x[0-9a-f]{40}$/.test(me)) return null;
  const mine = standings.find((s) => s.address === me);
  const lastPrize = standings[prizes.length - 1] || null;
  const firstWithout = standings[prizes.length] || null;
  if (!mine) {
    return { address: me, rank: null, volume: 0, trades: 0, prize: null, behindPrize: lastPrize ? round(lastPrize.volume) : null, aheadOfNext: null };
  }
  const inPrizes = mine.rank <= prizes.length;
  return {
    address: me,
    rank: mine.rank,
    volume: mine.volume,
    trades: mine.trades,
    prize: inPrizes ? prizes[mine.rank - 1] : null,
    behindPrize: !inPrizes && lastPrize ? round(lastPrize.volume - mine.volume) : null,
    aheadOfNext: inPrizes && firstWithout ? round(mine.volume - firstWithout.volume) : null,
  };
}

/**
 * Award rows (newest week first, then by rank) grouped per week:
 * [{ weekStart: 'YYYY-MM-DD', winners: [{ rank, address, volume, points }] }].
 */
function groupWinners(rows) {
  const weeks = [];
  for (const r of rows || []) {
    const weekStart = String(r.week);
    let week = weeks[weeks.length - 1];
    if (!week || week.weekStart !== weekStart) { week = { weekStart, winners: [] }; weeks.push(week); }
    week.winners.push({ rank: Number(r.rank), address: lower(r.address), volume: Number(r.volume) || 0, points: Number(r.points) || 0 });
  }
  return weeks;
}

/**
 * The board by result.
 *   standings  the volume standings of the week
 *   latest, atStart, oldest  Maps address -> { at, result }: each wallet's newest
 *              snapshot, its newest at or before the week's start, and its first
 *   weekStart  ms
 * A wallet below `minVolume` is not listed; one without any snapshot cannot be
 * measured and is counted in `unmeasured`. A wallet whose history starts after
 * the week did is measured from its first snapshot (`partial`, `since`).
 * Returns { rows: [{ rank, address, result, volume, since, partial }], eligible, unmeasured }.
 */
function resultStandings({ standings, latest, atStart, oldest, weekStart, minVolume = RESULT_MIN_VOLUME_USD }) {
  const eligible = (standings || []).filter((s) => s.volume >= minVolume);
  const rows = [];
  let unmeasured = 0;
  for (const s of eligible) {
    const now = latest.get(s.address);
    if (!now) { unmeasured += 1; continue; }
    const baselines = [atStart.get(s.address), oldest.get(s.address)].filter(Boolean);
    const { pnl, since, short } = results.periodPnl(now.result, baselines, weekStart);
    rows.push({ address: s.address, result: round(pnl, 6), volume: s.volume, since: since == null ? null : iso(since), partial: short });
  }
  rows.sort((a, b) => b.result - a.result || b.volume - a.volume);
  return { rows: rows.map((r, i) => ({ rank: i + 1, ...r })), eligible: eligible.length, unmeasured };
}

/** Where a wallet stands on the result board: listed, or how much volume it still needs to be. */
function resultStanding(board, standings, address, minVolume = RESULT_MIN_VOLUME_USD) {
  const me = lower(address);
  if (!/^0x[0-9a-f]{40}$/.test(me)) return null;
  const volume = (standings.find((s) => s.address === me) || { volume: 0 }).volume;
  const row = board.rows.find((r) => r.address === me) || null;
  return {
    address: me,
    rank: row ? row.rank : null,
    result: row ? row.result : null,
    partial: row ? row.partial : false,
    volume,
    volumeNeeded: volume >= minVolume ? 0 : round(minVolume - volume),
    // Enough volume but no figure: the wallet has no result snapshot yet.
    measured: volume >= minVolume ? !!row : null,
  };
}

// ---------------------------------------------------------------------------
// Database
// ---------------------------------------------------------------------------

/** This week's volume per wallet, largest first. $1 = start of the week, $2 = rows. */
function standingsSql() {
  const scale = chain.priceScaleSql('market_id');
  const listed = chain.listedTradeSql();
  return `
    SELECT address, SUM(volume)::float8 AS volume, COUNT(*)::int AS trades
      FROM (
        SELECT LOWER(taker) AS address, price * size / ${scale} AS volume
          FROM trades WHERE taker IS NOT NULL AND block_timestamp >= $1 AND ${listed}
        UNION ALL
        SELECT LOWER(maker) AS address, price * size / ${scale} AS volume
          FROM trades WHERE maker IS NOT NULL AND block_timestamp >= $1 AND ${listed}
      ) sides
     WHERE address NOT LIKE '0x00000000000000000000000000000000000000%'
       AND address NOT IN (SELECT address FROM excluded_addresses)
     GROUP BY address ORDER BY volume DESC LIMIT $2`;
}

/** The latest awarded week (the shape /points/sprint has always returned); a winner whose points were forfeited is left out. */
const LAST_WINNERS_SQL = `
  SELECT week_start, address, rank, volume::float8 AS volume, points::float8 AS points FROM weekly_sprint_awards
   WHERE week_start = (SELECT MAX(week_start) FROM weekly_sprint_awards WHERE address <> 'none')
     AND address <> 'none' AND address NOT IN (SELECT address FROM excluded_addresses)
   ORDER BY rank ASC`;

/** Every awarded week, newest first. $1 = rows. 'none' marks a week nobody traded in. */
const WINNERS_SQL = `
  SELECT to_char(week_start, 'YYYY-MM-DD') AS week, address, rank, volume::float8 AS volume, points::float8 AS points
    FROM weekly_sprint_awards
   WHERE address <> 'none' AND address NOT IN (SELECT address FROM excluded_addresses)
   ORDER BY week_start DESC, rank ASC
   LIMIT $1`;

/** Every wallet's standing this week (up to 1,000). */
async function computeStandings(now = Date.now(), db = pool) {
  const { start } = weekBounds(now);
  const { rows } = await db.query(standingsSql(), [start.toISOString(), 1000]);
  return rankStandings(rows);
}

async function computeWinners(db = pool) {
  const { rows } = await db.query(WINNERS_SQL, [WINNER_WEEKS * PRIZES.length]);
  return groupWinners(rows);
}

/** The result board of the running week from its volume standings (see resultStandings). */
async function computeResults(standings, now = Date.now(), db = pool) {
  const { start } = weekBounds(now);
  const addresses = standings.filter((s) => s.volume >= RESULT_MIN_VOLUME_USD).map((s) => s.address);
  let board = { rows: [], eligible: addresses.length, unmeasured: addresses.length };
  let updatedAt = null;
  if (addresses.length) {
    try {
      // Three small lookups through the snapshots' primary key, one after the other.
      const latest = await results.snapshotPerWallet(addresses, {}, db);
      const atStart = await results.snapshotPerWallet(addresses, { at: start.getTime() }, db);
      const oldest = await results.snapshotPerWallet(addresses, { oldest: true }, db);
      board = resultStandings({ standings, latest, atStart, oldest, weekStart: start.getTime() });
      for (const s of latest.values()) {
        const at = new Date(s.at).getTime();
        if (Number.isFinite(at) && (updatedAt == null || at > updatedAt)) updatedAt = at;
      }
    } catch (e) {
      // No snapshots table yet (a new chain before migration 003): nothing is measured.
      if (!e || e.code !== '42P01') throw e;
    }
  }
  // While the whole history is younger than the week, every figure starts where the history does.
  const oldestAt = await results.oldestSnapshotAt(db).catch(() => null);
  const historyStart = oldestAt == null ? null : new Date(oldestAt).getTime();
  return {
    ...board,
    minVolume: RESULT_MIN_VOLUME_USD,
    historyShort: historyStart == null || historyStart > start.getTime(),
    historySince: historyStart == null ? null : iso(historyStart),
    updatedAt: updatedAt == null ? null : iso(updatedAt),
  };
}

// Thirty seconds for everyone: the standings are two passes over a week of fills.
// A failed read answers empty, as /points/sprint always has, and is tried again
// by the next request.
const cache = createTtlCache({ ttlMs: 30_000, max: 8 });
const logged = new Set();
const empty = (what, value) => (e) => {
  if (!logged.has(what)) { logged.add(what); console.log(`[sprint] ${what} unavailable: ${e.message}`); }
  return value;
};
const weekKey = (now) => weekBounds(now).start.getTime();

/** Shared by /points/sprint and /competitions/sprint. */
function weekStandings(now = Date.now()) {
  return cache.get(`standings:${weekKey(now)}`, () => computeStandings(now)).catch(empty('standings', []));
}
function lastWinners() {
  return cache.get('last-winners', async () => (await pool.query(LAST_WINNERS_SQL)).rows).catch(empty('last winners', []));
}
function winners() {
  return cache.get('winners', () => computeWinners()).catch(empty('winners', []));
}
function weekResults(now = Date.now()) {
  return cache.get(`results:${weekKey(now)}`, async () => computeResults(await weekStandings(now), now));
}

/** The response of GET /competitions/sprint from its parts; `address` adds the viewer's own places. */
function shapeOverview({ standings, byResult, past, address = null, now = Date.now() }) {
  const { start, end } = weekBounds(now);
  return {
    id: 'weekly-sprint',
    name: 'Weekly sprint',
    weekStart: start.toISOString(),
    awardAt: end.toISOString(),
    prizes: PRIZES,
    prizeUnit: 'points',
    participants: standings.length,
    standings: standings.slice(0, BOARD_ROWS),
    resultBoard: {
      // For display: no prize for this board exists.
      prize: null,
      minVolume: byResult.minVolume,
      eligible: byResult.eligible,
      unmeasured: byResult.unmeasured,
      historyShort: byResult.historyShort,
      historySince: byResult.historySince,
      updatedAt: byResult.updatedAt,
      standings: byResult.rows.slice(0, BOARD_ROWS),
    },
    viewer: address ? { volume: volumeStanding(standings, address), result: resultStanding(byResult, standings, address) } : null,
    winners: past,
    generatedAt: iso(now),
  };
}

/** Everything the competitions page shows about the sprint. */
async function overview(address, now = Date.now()) {
  const standings = await weekStandings(now);
  const past = await winners();
  const byResult = await weekResults(now);
  return shapeOverview({ standings, byResult, past, address, now });
}

/** The live programs, for GET /competitions: today the weekly sprint only. */
function programs(now = Date.now()) {
  const { start, end } = weekBounds(now);
  return [{
    id: 'weekly-sprint',
    name: 'Weekly sprint',
    description: 'The three wallets with the most traded volume each week win bonus points.',
    metric: 'volume',
    status: 'active',
    startAt: start.toISOString(),
    endAt: end.toISOString(),
    repeats: 'weekly',
    prizes: PRIZES,
    prizeUnit: 'points',
  }];
}

module.exports = {
  weekStandings, lastWinners, winners, weekResults, overview, programs,
  computeStandings, computeWinners, computeResults, shapeOverview,
  weekBounds, rankStandings, volumeStanding, groupWinners, resultStandings, resultStanding,
  standingsSql, PRIZES, RESULT_MIN_VOLUME_USD, BOARD_ROWS,
};
