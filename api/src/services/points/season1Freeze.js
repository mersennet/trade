/**
 * The Season 1 freeze, api side (the indexer's side and the rule are in
 * indexer/season1Freeze.js): from the block the reset notice names
 * (SEASON1_FREEZE_HEIGHT), nothing earns Season 1 points. Here that stops the
 * daily node points. Unset or 0: no freeze is planned, nothing changes.
 */

/** The freeze block from the environment: 0 when none. A value that is not a whole number stops the start. */
function freezeHeight(env = process.env) {
  const raw = env.SEASON1_FREEZE_HEIGHT;
  if (raw == null || String(raw).trim() === '' || String(raw).trim() === '0') return 0;
  const n = /^\d+$/.test(String(raw).trim()) ? Number(String(raw).trim()) : NaN;
  if (!Number.isSafeInteger(n) || n < 0) throw new Error(`SEASON1_FREEZE_HEIGHT must be a block number, got "${raw}"`);
  return n;
}

/**
 * `frozen()` answers whether the chain is past the freeze block. Once true it
 * stays true (the chain does not go back past a final block). While the head
 * cannot be read it answers the last known state, and before any reading
 * "not frozen" only when no freeze is set: with a freeze set and an unknown
 * head it answers true, so an outage never hands out points after the freeze.
 */
function createSeason1Freeze({ height, getHead }) {
  let past = false;
  let known = false;
  return {
    height,
    async frozen() {
      if (!height) return false;
      if (past) return true;
      try {
        const head = Number(await getHead());
        if (Number.isFinite(head) && head > 0) {
          known = true;
          if (head > height) past = true;
          return past;
        }
      } catch { /* the node did not answer */ }
      return !known;
    },
  };
}

/** The running api's own reading (the chain head through services/chain). */
let shared = null;
function season1() {
  if (!shared) shared = createSeason1Freeze({ height: freezeHeight(), getHead: () => require('../chain').getBlockNumber() });
  return shared;
}
/** `{ height }` once Season 1 has ended (the chain is past the freeze block), else null: what pages show instead of a running sprint. */
async function seasonEnded() {
  const s = season1();
  return s.height && (await s.frozen()) ? { height: s.height } : null;
}

module.exports = { freezeHeight, createSeason1Freeze, season1, seasonEnded };
