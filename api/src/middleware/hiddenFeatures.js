/**
 * Features that are hidden until the chain supports them (founder's decision,
 * 11 Dec 2026). Their pages answer "not found" in the terminal
 * (web/src/config/hiddenRoutes.ts) and their API answers 410 here, for every
 * method: these routes served simulated data (database rows that nothing on
 * chain backs), so a read is as misleading as a write.
 *
 * HIDDEN is the one list. To bring a feature back, remove its line (and its
 * path in the web list): at the next start server.js mounts its router and
 * creates its tables again.
 *
 * Copy trading and sub-accounts are hidden pages without API routes (they kept
 * their data in the browser), so they have no line here.
 */
const HIDDEN = [
  'spot',
  'options',
  'otc',
  'agents',
  'paper',
  'funding-arb',
  'governance',
];

/** Every feature that can be hidden: its mount under /api/v1, its name in the 410 message, its router file. */
const FEATURES = {
  spot: { name: 'Spot trading', router: './src/routes/spot' },
  options: { name: 'Options', router: './src/routes/options' },
  otc: { name: 'OTC trading', router: './src/routes/otc' },
  agents: { name: 'Trading agents', router: './src/routes/agents' },
  paper: { name: 'Paper trading', router: './src/routes/paper' },
  'funding-arb': { name: 'The funding comparison', router: './src/routes/fundingArb' },
  governance: { name: 'Governance', router: './src/routes/governance' },
};

const CODE = 'FEATURE_NOT_AVAILABLE';

function isHidden(prefix, hidden = HIDDEN) {
  return hidden.includes(prefix);
}

/** The 410 answer of one hidden feature: any method, any path under its prefix. */
function hiddenGate(prefix) {
  const name = (FEATURES[prefix] && FEATURES[prefix].name) || 'This feature';
  const error = `${name} is not available on this network. Perpetuals, staking, the Maker Vault and points are live.`;
  return (_req, res) => res.status(410).json({ error, code: CODE });
}

/**
 * Register the 410 answers. Call before any router is mounted so they win;
 * `base` is the API prefix. Returns the prefixes that were gated.
 */
function mountHiddenGates(app, base = '/api/v1', hidden = HIDDEN) {
  for (const prefix of hidden) app.use(`${base}/${prefix}`, hiddenGate(prefix));
  return [...hidden];
}

module.exports = { HIDDEN, FEATURES, CODE, isHidden, hiddenGate, mountHiddenGates };
