const { Router } = require('express');
const sprint = require('../services/sprint');
const { sendError } = require('../middleware/httpError');

const router = Router();
const ETH_ADDR_RE = /^0x[0-9a-fA-F]{40}$/;

// The competitions that exist: today the weekly sprint, and nothing else.
// (The `competitions` and `competition_entries` tables held three seeded
// examples with invented prize pools; they are no longer read, seeded or
// written, and joining needs no call: every wallet that trades is in.)
router.get('/', (_req, res) => {
  res.set('Cache-Control', 'public, max-age=60');
  res.json({ competitions: sprint.programs() });
});

// The weekly sprint in full (services/sprint.js): the running week's standings
// by volume (the prize board, first 100), the same week ranked by result (for
// display, no prize), every past week's winners, and with ?address= that
// wallet's own places on both boards.
router.get('/sprint', async (req, res) => {
  try {
    const address = req.query.address;
    if (address != null && address !== '' && !ETH_ADDR_RE.test(String(address))) return res.status(400).json({ error: 'Invalid address' });
    res.set('Cache-Control', 'public, max-age=15');
    const [overview, seasonEnded] = await Promise.all([sprint.overview(address ? String(address) : null), require('../services/points/season1Freeze').seasonEnded()]);
    // seasonEnded is set once the chain is past the Season 1 freeze block: the running week is not awarded.
    res.json({ ...overview, seasonEnded });
  } catch (e) {
    sendError(res, e, 'competitions');
  }
});

module.exports = router;
