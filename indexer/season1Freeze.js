/**
 * The Season 1 freeze. The reset notice names a block of chain 131071:
 * Season 1 counts up to that block, nothing after it earns Season 1 points.
 * SEASON1_FREEZE_HEIGHT (indexer and api env) is that block; unset or 0 means
 * no freeze is planned and nothing here changes anything.
 *
 * What it does once set:
 *   - trades in later blocks earn no trading points, no referral share and
 *     count in no weekly sprint (tradeFilterSql, used by every such query);
 *   - a sprint week that ends after the freeze block's time is not awarded;
 *   - Maker Vault LP points stop accruing at the freeze block's time;
 *   - the api stops the daily node points (api/src/services/points/season1Freeze.js);
 *   - the points history is no longer pruned (it is the record).
 * Trading and referral points are worked out again from the trades on every
 * run, so with the filter they come out the same on every run after the
 * freeze: the export can be taken at any time after the block is final.
 *
 * No project imports: the unit tests read this file directly.
 */

/** The freeze block from the environment: 0 when none. A value that is not a whole number stops the start. */
function freezeHeight(env = process.env) {
  const raw = env.SEASON1_FREEZE_HEIGHT;
  if (raw == null || String(raw).trim() === '' || String(raw).trim() === '0') return 0;
  const n = /^\d+$/.test(String(raw).trim()) ? Number(String(raw).trim()) : NaN;
  if (!Number.isSafeInteger(n) || n < 0) throw new Error(`SEASON1_FREEZE_HEIGHT must be a block number, got "${raw}"`);
  return n;
}

/** SQL that keeps only trades up to the freeze block ('' when there is no freeze). `column` is the trade's block number. */
function tradeFilterSql(height, column = 'trades.block_number') {
  if (!height) return '';
  if (!Number.isSafeInteger(height) || height < 0) throw new Error('freeze height must be a whole number');
  if (!/^[a-z_][a-z0-9_.]*$/i.test(column)) throw new Error('bad column name');
  return ` AND ${column} <= ${height}`;
}

/**
 * The freeze as the running indexer sees it. `blockTimeMs(height)` answers the
 * block's time in ms, or null while the chain has not reached it (or the node
 * cannot say). Once known the time is kept: a block's time does not change
 * (the freeze block is an epoch boundary, final within seconds).
 */
function createFreeze({ height, blockTimeMs }) {
  let at = null;
  return {
    height,
    /** The freeze block's time in ms; null when there is no freeze or the chain is not there yet. */
    async at() {
      if (!height) return null;
      if (at != null) return at;
      const t = await blockTimeMs(height).catch(() => null);
      if (Number.isFinite(t) && t > 0) at = t;
      return at;
    },
    /** True once the chain has the freeze block. */
    async reached() { return (await this.at()) != null; },
  };
}

/** Until when time-based points accrue: now, or the freeze time if that is earlier. */
function accrualEndMs(nowMs, freezeAtMs) {
  return freezeAtMs == null ? nowMs : Math.min(nowMs, freezeAtMs);
}

/** A sprint week (ending at weekEndMs) is awarded unless it ends after the freeze. */
function sprintWeekCounts(weekEndMs, freezeAtMs) {
  return freezeAtMs == null || weekEndMs <= freezeAtMs;
}

module.exports = { freezeHeight, tradeFilterSql, createFreeze, accrualEndMs, sprintWeekCounts };
