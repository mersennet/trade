const { Router } = require('express');
const { summary } = require('../services/accountSummary');
const results = require('../services/accountResults');
const { sendError } = require('../middleware/httpError');

const router = Router();
const ETH_ADDR_RE = /^0x[0-9a-fA-F]{40}$/;

router.get('/:address/summary', async (req, res) => {
  try {
    if (!ETH_ADDR_RE.test(req.params.address)) return res.status(400).json({ error: 'Invalid address' });
    res.set('Cache-Control', 'public, max-age=30');
    res.json(await summary(req.params.address));
  } catch (e) { sendError(res, e, 'account/summary'); }
});

// Hourly snapshots of the wallet's exchange result (the "Exchange" figure of the
// summary), oldest first, for the portfolio and trader charts. Written by the
// results job for wallets on the leaderboard; empty for any other wallet.
// Optional ?range=24h|7d|30d|all or ?since=<time>: the points from the snapshot
// the change over that range is measured from; without either, the whole history.
router.get('/:address/history', async (req, res) => {
  try {
    if (!ETH_ADDR_RE.test(req.params.address)) return res.status(400).json({ error: 'Invalid address' });
    const window = results.historyWindow(req.query);
    if (window.error) return res.status(400).json({ error: 'Invalid parameter', detail: window.error });
    res.set('Cache-Control', 'public, max-age=60');
    res.json(await results.history(req.params.address, undefined, { since: window.since }));
  } catch (e) { sendError(res, e, 'account/history'); }
});

module.exports = router;
