const { Router } = require('express');
const largeTrades = require('../services/largeTrades');
const chain = require('../services/chain');
const { sendError } = require('../middleware/httpError');

const router = Router();

// Large fills by people, newest first (services/largeTrades.js): the network's
// bots and the Maker Vault are left out, the minimum size is per market.
//   ?market=<id>   one market (default: all listed)
//   ?min=<usd>     one minimum for every market (default: the per-market minimums in `thresholds`)
//   ?hours=<1-168> how far back (default 24)
//   ?limit=<1-200> rows (default 100)
router.get('/activity', async (req, res) => {
  try {
    const filter = largeTrades.feedQuery(req.query, chain.MARKETS);
    if (filter.error) return res.status(400).json({ error: 'Invalid parameter', detail: filter.error });
    res.set('Cache-Control', 'public, max-age=10');
    res.json(await largeTrades.feed(filter));
  } catch (e) {
    sendError(res, e, 'whales');
  }
});

// The last 24 hours: the ten largest fills by people and the twenty people who
// traded the most (a fill counts for its taker and for its maker).
router.get('/today', async (_req, res) => {
  try {
    res.set('Cache-Control', 'public, max-age=30');
    res.json(await largeTrades.today());
  } catch (e) {
    sendError(res, e, 'whales');
  }
});

module.exports = router;
