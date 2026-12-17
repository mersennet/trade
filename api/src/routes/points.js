const { Router } = require('express');
const pool = require('../db/pool');
const sprint = require('../services/sprint');
const { sendError } = require('../middleware/httpError');

const router = Router();

/**
 * GET /api/v1/points/sprint: the weekly sprint in short (the leaderboard's
 * block and the terminal's standing line): the top ten of the running week
 * (this week's traded volume on both sides of each fill, Monday 00:00 UTC to
 * now, real traders only), prizes, time to the next award, and the last
 * week's winners. Full standings, the viewer's place and every past week:
 * GET /api/v1/competitions/sprint (services/sprint.js).
 */
router.get('/sprint', async (req, res) => {
  try {
    const { start, end } = sprint.weekBounds();
    const [standings, last, seasonEnded] = await Promise.all([sprint.weekStandings(), sprint.lastWinners(), require('../services/points/season1Freeze').seasonEnded()]);
    res.json({
      // Set once the chain is past the Season 1 freeze block: the week shown is not awarded.
      seasonEnded,
      weekStart: start.toISOString(),
      awardAt: end.toISOString(),
      prizes: sprint.PRIZES,
      standings: standings.slice(0, 10),
      lastWinners: last,
    });
  } catch (e) {
    sendError(res, e, 'points');
  }
});

router.get('/:address', async (req, res) => {
  try {
    const addr = req.params.address.toLowerCase();
    // Reject non-address params so sibling paths (e.g. /points/leaderboard) can't
    // be swallowed by this catch-all and return a bogus pseudo-account.
    if (!/^0x[0-9a-f]{40}$/.test(addr)) {
      return res.status(400).json({ error: 'Invalid address' });
    }
    const season = Number(req.query.season) || 1;

    const balance = await pool.query(
      'SELECT * FROM points_balance WHERE address = $1 AND season = $2',
      [addr, season]
    );

    const history = await pool.query(
      `SELECT point_type, amount, reason, created_at FROM points
       WHERE address = $1 AND season = $2
       ORDER BY created_at DESC LIMIT 50`,
      [addr, season]
    );

    const ranking = await pool.query(
      `SELECT COUNT(*) + 1 as rank FROM points_balance
       WHERE season = $1 AND address NOT IN (SELECT address FROM excluded_addresses)
         AND total_points > COALESCE((
           SELECT total_points FROM points_balance WHERE address = $2 AND season = $1
         ), 0)`,
      [season, addr]
    );

    const bal = balance.rows[0] || { total_points: 0, trading_points: 0, lp_points: 0, referral_points: 0, tier: 'Bronze' };
    res.json({
      address: addr,
      season,
      totalPoints: Number(bal.total_points),
      tradingPoints: Number(bal.trading_points),
      lpPoints: Number(bal.lp_points),
      referralPoints: Number(bal.referral_points),
      nodePoints: Number(bal.node_points || 0),
      bonusPoints: Number(bal.bonus_points || 0),
      tier: bal.tier,
      rank: Number(ranking.rows[0]?.rank || 0),
      history: history.rows,
    });
  } catch (e) {
    sendError(res, e, 'points');
  }
});

router.get('/leaderboard/season/:season', async (req, res) => {
  try {
    const season = Number(req.params.season) || 1;
    const limit = Math.min(Number(req.query.limit) || 50, 200);

    const result = await pool.query(
      `SELECT address, total_points, trading_points, lp_points, referral_points, tier,
              COALESCE(node_points, 0) AS node_points, COALESCE(bonus_points, 0) AS bonus_points
       FROM points_balance
       WHERE season = $1 AND total_points > 0 AND address NOT IN (SELECT address FROM excluded_addresses)
       ORDER BY total_points DESC LIMIT $2`,
      [season, limit]
    );
    // Every wallet with points this season, so a page can say "#7 of 110"
    // while it lists only the first `limit`.
    const ranked = await pool.query(
      `SELECT COUNT(*)::int AS n FROM points_balance
       WHERE season = $1 AND total_points > 0 AND address NOT IN (SELECT address FROM excluded_addresses)`,
      [season]
    ).catch(() => null);

    res.json({
      season,
      total: ranked ? ranked.rows[0].n : null,
      leaderboard: result.rows.map((r, i) => ({
        rank: i + 1,
        address: r.address,
        totalPoints: Number(r.total_points),
        tradingPoints: Number(r.trading_points),
        nodePoints: Number(r.node_points),
        lpPoints: Number(r.lp_points),
        referralPoints: Number(r.referral_points),
        bonusPoints: Number(r.bonus_points),
        tier: r.tier,
      })),
    });
  } catch (e) {
    sendError(res, e, 'points');
  }
});

module.exports = router;
