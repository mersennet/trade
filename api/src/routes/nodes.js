/**
 * Verified node runners.
 *
 * An operator proves they run a reachable Mersennet node:
 *   1. their node's config has p2p.operator_address = their wallet;
 *   2. they sign a short message with that wallet in the terminal;
 *   3. we ask the node (host:30303, `whoami`) for its signed attestation and
 *      check that the node names that same wallet as operator.
 * Node identity, operator and host are stored; every 30 minutes each node is
 * probed again (active = answered within the last 24 h), and once a day each
 * operator with an active node earns NODE_POINTS_PER_DAY (one node counts).
 */
const express = require('express');
const rateLimit = require('express-rate-limit');
const { createHash } = require('node:crypto');
const { ethers } = require('ethers');
const pool = require('../db/pool');
const { whoami } = require('../services/nodeProbe');
const { freezeHeight, createSeason1Freeze } = require('../services/points/season1Freeze');
// Season 1 freeze: past the block the reset notice names, node days earn nothing.
const season1 = createSeason1Freeze({ height: freezeHeight(), getHead: () => require('../services/chain').getBlockNumber() });
const { sendError } = require('../middleware/httpError');
const { keyGenerator } = require('../middleware/rateLimit');

const router = express.Router();
const SEASON = 1;
const NODE_POINTS_PER_DAY = Number(process.env.NODE_POINTS_PER_DAY || 500);
// Re-probe every verified node: keeps last_seen_at/height fresh for the
// staking panel's "node at X" line and for the active window. whoami is one
// TCP round trip, so this is cheap even for hundreds of nodes.
const RECHECK_MS = 30 * 60 * 1000;
const ACTIVE_WINDOW = "interval '24 hours'";

async function ensureTables() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS verified_nodes (
      identity            TEXT PRIMARY KEY,
      operator            TEXT NOT NULL,
      host                TEXT NOT NULL,
      version             TEXT,
      height              BIGINT,
      first_verified_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      last_verified_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      last_seen_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      consecutive_failures INT NOT NULL DEFAULT 0,
      points_awarded_on   DATE
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_verified_nodes_operator ON verified_nodes (operator)`);
  await pool.query(`ALTER TABLE verified_nodes ADD COLUMN IF NOT EXISTS registration_proof TEXT`).catch(() => {});
  await pool.query(`ALTER TABLE points_balance ADD COLUMN IF NOT EXISTS node_points NUMERIC(20, 4) NOT NULL DEFAULT 0`).catch(() => {});
}
const ready = ensureTables().catch((e) => console.error('[nodes] table setup failed:', e.message));

const verifyLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 12,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  keyGenerator,
  validate: false,
  message: { error: 'Too many verification attempts; try again in 15 minutes' },
});

function verificationMessage(host, wallet) {
  return `Mersennet node runner verification\nnode: ${host}\nwallet: ${wallet.toLowerCase()}`;
}

/** Same anonymous id the explorer shows next to community nodes (sha256(ip)[:3]). */
function nodeIdFor(host) {
  return createHash('sha256').update(host).digest('hex').slice(0, 6);
}

function maskHost(host) {
  const m = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(host);
  return m ? `${m[1]}.${m[2]}.x.x` : host.replace(/^([^.]+)\..*$/, '$1.…');
}

function validHost(h) {
  return typeof h === 'string' && h.length <= 253 && /^[a-zA-Z0-9.-]+$/.test(h) && !/^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|0\.|localhost$)/.test(h);
}

/** POST /api/v1/nodes/verify  { host, wallet, signature } */
router.post('/verify', verifyLimiter, async (req, res) => {
  await ready;
  const { host, wallet, signature } = req.body || {};
  if (!validHost(host)) return res.status(400).json({ error: 'host must be a public IP or hostname' });
  if (!ethers.isAddress(wallet || '')) return res.status(400).json({ error: 'wallet must be a 0x address' });
  const walletLc = wallet.toLowerCase();
  try {
    if (ethers.verifyMessage(verificationMessage(host, walletLc), signature).toLowerCase() !== walletLc) {
      return res.status(400).json({ error: 'wallet signature does not match' });
    }
  } catch {
    return res.status(400).json({ error: 'invalid wallet signature' });
  }

  let att;
  try {
    att = await whoami(host);
  } catch (e) {
    return res.status(400).json({ error: e.message, hint: 'Your node must be on a build that answers whoami (install.sh upgrades it) and 30303/tcp must be open.' });
  }
  if (!att.operator) {
    return res.status(400).json({ error: 'node has no operator configured', hint: `Add "operator_address": "${walletLc}" to the p2p section of /etc/mersennet/config.json and restart the node (sudo systemctl restart mersennet).` });
  }
  if (att.operator !== walletLc) {
    return res.status(400).json({ error: 'node names a different operator', hint: `The node's p2p.operator_address is ${att.operator}; connect with that wallet or update the config and restart.` });
  }
  try {
    await pool.query(
      `INSERT INTO verified_nodes (identity, operator, host, version, height, last_verified_at, last_seen_at, consecutive_failures, registration_proof)
       VALUES ($1, $2, $3, $4, $5, NOW(), NOW(), 0, $6)
       ON CONFLICT (identity) DO UPDATE SET operator = EXCLUDED.operator, host = EXCLUDED.host, version = EXCLUDED.version,
         height = EXCLUDED.height, last_verified_at = NOW(), last_seen_at = NOW(), consecutive_failures = 0,
         registration_proof = COALESCE(EXCLUDED.registration_proof, verified_nodes.registration_proof)`,
      [att.identity, walletLc, host, att.version, att.height, att.registrationProof]
    );
  } catch (e) {
    console.error('[nodes] store failed:', e.message);
    return res.status(500).json({ error: 'could not store verification' });
  }
  res.json({ ok: true, identity: att.identity, height: att.height, version: att.version, pointsPerDay: NODE_POINTS_PER_DAY });
});

/** GET /api/v1/nodes/verified — public list (hosts masked) */
// On-demand reachability probe, used by `mersennet-check` on the operator's
// own server: is this host's TCP 30303 open from the internet and answering
// `whoami`? A provider firewall that blocks it leaves a node visible (UDP out
// works) yet never verifiable — this makes that visible in one line.
const probeLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  keyGenerator,
  validate: false,
  message: { error: 'Too many probes; try again in a minute' },
});
router.get('/probe', probeLimiter, async (req, res) => {
  const host = String(req.query.host || '').trim();
  if (!validHost(host)) return res.status(400).json({ error: 'host must be a public IP or hostname' });
  try {
    const att = await whoami(host);
    res.json({
      reachable: true,
      identity: att.identity || null,
      operator: att.operator || null,
      version: att.version || null,
      height: att.height ?? null,
    });
  } catch (e) {
    res.json({ reachable: false, error: e.message });
  }
});

/**
 * Current release, read from the signed checksum list the installer uses
 * (the bundle is named by the git sha it was built from). Cached 10 minutes;
 * a fetch failure keeps the last known value.
 */
const DOWNLOADS_URL = process.env.DOWNLOADS_URL || 'https://mersennet.com/downloads';
let releaseCache = { sha: null, checkedAt: 0 };
async function latestReleaseSha() {
  if (Date.now() - releaseCache.checkedAt < 10 * 60 * 1000) return releaseCache.sha;
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 6000);
    const r = await fetch(`${DOWNLOADS_URL}/latest.json`, { signal: ctrl.signal, headers: { 'user-agent': 'mersennet-api' } });
    clearTimeout(t);
    if (r.ok) {
      const j = await r.json();
      // build_sha = what the binary reports; release = the bundle's commit
      // (differs when a bundle is republished with the same binary).
      const pick = String(j.build_sha || j.release || '');
      const sha = /^[0-9a-f]{7,40}$/.test(pick) ? pick : null;
      if (sha) releaseCache = { sha, checkedAt: Date.now() };
    }
  } catch (e) {
    console.warn('[nodes] release check failed:', e.message);
    releaseCache.checkedAt = Date.now();
  }
  return releaseCache.sha;
}
/** "Mersennet/0.7.0-2c2974a" → "2c2974a"; null when the build has no sha (pre-15 Sep builds). */
function buildShaOf(version) {
  const m = String(version || '').match(/-([0-9a-f]{7,40})$/);
  return m ? m[1] : null;
}
function withBuild(n, latest) {
  const build = buildShaOf(n.version);
  return { ...n, build_sha: build, outdated: !!latest && build !== latest };
}

/** GET /api/v1/nodes/release — the current node release (bundle sha) */
router.get('/release', async (_req, res) => {
  const sha = await latestReleaseSha();
  res.json({ latest_sha: sha, version: sha ? `Mersennet/0.7.0-${sha}` : null, downloads: DOWNLOADS_URL, checked_at: releaseCache.checkedAt || null });
});

router.get('/verified', async (_req, res) => {
  await ready;
  try {
    const [r, latest] = await Promise.all([
      pool.query(
        `SELECT identity, operator, host, version, height, first_verified_at, last_seen_at,
                (last_seen_at > NOW() - ${ACTIVE_WINDOW}) AS active
         FROM verified_nodes ORDER BY first_verified_at ASC LIMIT 500`
      ),
      latestReleaseSha(),
    ]);
    res.json({
      nodes: r.rows.map((n) => withBuild({ ...n, id: nodeIdFor(n.host), host: maskHost(n.host), height: Number(n.height) }, latest)),
      total: r.rowCount,
      active: r.rows.filter((n) => n.active).length,
      pointsPerDay: NODE_POINTS_PER_DAY,
      latest_sha: latest,
    });
  } catch (e) {
    sendError(res, e, 'nodes');
  }
});

/** GET /api/v1/nodes/mine/:wallet — the caller's nodes (hosts unmasked; they configured them) */
router.get('/mine/:wallet', async (req, res) => {
  await ready;
  if (!ethers.isAddress(req.params.wallet)) return res.status(400).json({ error: 'invalid address' });
  try {
    const [r, latest] = await Promise.all([
      pool.query(
        `SELECT identity, host, version, height, first_verified_at, last_seen_at, points_awarded_on, registration_proof,
                (last_seen_at > NOW() - ${ACTIVE_WINDOW}) AS active
         FROM verified_nodes WHERE operator = $1 ORDER BY first_verified_at ASC`,
        [req.params.wallet.toLowerCase()]
      ),
      latestReleaseSha(),
    ]);
    res.json({
      nodes: r.rows.map((n) => withBuild({ ...n, height: Number(n.height) }, latest)),
      pointsPerDay: NODE_POINTS_PER_DAY,
      latest_sha: latest,
      message: verificationMessage('<host>', req.params.wallet),
    });
  } catch (e) {
    sendError(res, e, 'nodes');
  }
});

/**
 * Auto-discovery: any node the public RPC node currently hears from is
 * probed; if it names an operator, it is verified without anyone clicking
 * anything. Safe because the node itself signs the operator address (the
 * worst an attacker can do is gift points to a wallet), and one operator
 * earns for one node regardless of how many they run.
 */
const RPC_URL = process.env.RPC_URL || 'https://rpc.mersennet.com';
// Hosts run by the team (public node, validators): excluded from community
// discovery, always included in the build-parity poll. Deployment config, not
// code: comma-separated in FLEET_IPS (see docker-compose.yml / .env.example).
const FLEET_IPS = new Set((process.env.FLEET_IPS || '').split(',').map((s) => s.trim()).filter(Boolean));

async function discoverFromPeers() {
  await ready;
  let peers;
  try {
    const res = await fetch(RPC_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'mersennet_peers', params: [] }), signal: AbortSignal.timeout(8000) });
    peers = (await res.json()).result || [];
  } catch (e) {
    console.warn('[nodes] discovery: peers unavailable:', e.message);
    return;
  }
  const hosts = [...new Set(peers.filter((p) => p.heard).map((p) => String(p.addr).replace(/:\d+$/, '')).filter((h) => !FLEET_IPS.has(h) && validHost(h)))];
  let known = new Set();
  try { known = new Set((await pool.query(`SELECT host FROM verified_nodes WHERE last_seen_at > NOW() - interval '6 hours'`)).rows.map((r) => r.host)); } catch { /* fall through: probe all */ }
  let added = 0;
  for (const host of hosts) {
    if (known.has(host)) continue;
    try {
      const att = await whoami(host);
      if (!att.operator) continue;   // node runs, but nobody claimed it
      await pool.query(
        `INSERT INTO verified_nodes (identity, operator, host, version, height, last_verified_at, last_seen_at, consecutive_failures, registration_proof)
         VALUES ($1, $2, $3, $4, $5, NOW(), NOW(), 0, $6)
         ON CONFLICT (identity) DO UPDATE SET operator = EXCLUDED.operator, host = EXCLUDED.host, version = EXCLUDED.version,
           height = EXCLUDED.height, last_seen_at = NOW(), consecutive_failures = 0,
           registration_proof = COALESCE(EXCLUDED.registration_proof, verified_nodes.registration_proof)`,
        [att.identity, att.operator, host, att.version, att.height, att.registrationProof]
      );
      added++;
      console.log(`[nodes] auto-verified ${host} (${att.identity.slice(0, 10)}…) for operator ${att.operator}`);
    } catch { /* unreachable or old build: skip quietly */ }
  }
  if (added) console.log(`[nodes] discovery: ${added} node(s) auto-verified from ${hosts.length} community peer(s)`);
}

/** Re-probe every verified node; award daily points to operators with an active node. */
async function recheckAll() {
  await ready;
  let rows;
  try { rows = (await pool.query(`SELECT identity, operator, host FROM verified_nodes`)).rows; } catch (e) { console.error('[nodes] recheck: query failed:', e.message); return; }
  let seen = 0, failed = 0;
  for (const n of rows) {
    try {
      const att = await whoami(n.host);
      const ok = (att.identity || '').toLowerCase() === n.identity.toLowerCase()
        && (att.operator || '').toLowerCase() === (n.operator || '').toLowerCase();
      if (ok) {
        await pool.query(
          `UPDATE verified_nodes SET last_seen_at = NOW(), height = $2, version = $3, consecutive_failures = 0,
                  registration_proof = COALESCE($4, registration_proof) WHERE identity = $1`,
          [n.identity, Number(att.height) || 0, att.version || null, att.registrationProof || null]
        );
        seen++;
      } else {
        failed++;
        await pool.query(`UPDATE verified_nodes SET consecutive_failures = consecutive_failures + 1 WHERE identity = $1`, [n.identity]);
      }
    } catch (e) {
      failed++;
      console.error(`[nodes] recheck ${n.host}: ${e.message}`);
      await pool.query(`UPDATE verified_nodes SET consecutive_failures = consecutive_failures + 1 WHERE identity = $1`, [n.identity]).catch(() => {});
    }
  }
  console.log(`[nodes] recheck: ${seen} seen, ${failed} unreachable/mismatched of ${rows.length}`);
  await awardDailyPoints();
}

async function awardDailyPoints() {
  try {
    // After the Season 1 freeze block no node day earns points.
    if (await season1.frozen()) return;
    // One award per operator per UTC day, only if at least one node is active.
    const ops = await pool.query(
      `SELECT operator, MIN(identity) AS identity FROM verified_nodes
       WHERE last_seen_at > NOW() - ${ACTIVE_WINDOW}
         AND (points_awarded_on IS NULL OR points_awarded_on < (NOW() AT TIME ZONE 'utc')::date)
         AND LOWER(operator) NOT IN (SELECT address FROM excluded_addresses)
       GROUP BY operator`
    );
    for (const row of ops.rows) {
      const address = row.operator;
      await pool.query(
        `INSERT INTO points_balance (address, season, total_points, trading_points, lp_points, referral_points, node_points, tier, updated_at)
         VALUES ($1, $2, $3, 0, 0, 0, $3, 'Bronze', NOW())
         ON CONFLICT (address, season) DO UPDATE SET
           node_points = points_balance.node_points + $3,
           total_points = points_balance.total_points + $3,
           tier = CASE
             WHEN points_balance.total_points + $3 >= 1000000 THEN 'Diamond'
             WHEN points_balance.total_points + $3 >= 100000 THEN 'Platinum'
             WHEN points_balance.total_points + $3 >= 10000 THEN 'Gold'
             WHEN points_balance.total_points + $3 >= 1000 THEN 'Silver'
             ELSE 'Bronze' END,
           updated_at = NOW()`,
        [address, SEASON, NODE_POINTS_PER_DAY]
      );
      await pool.query(
        `INSERT INTO points (address, season, point_type, amount, reason) VALUES ($1, $2, 'node', $3, 'Verified node online')`,
        [address, SEASON, NODE_POINTS_PER_DAY]
      ).catch(() => {});
      await pool.query(`UPDATE verified_nodes SET points_awarded_on = (NOW() AT TIME ZONE 'utc')::date WHERE operator = $1`, [address]);
    }
    if (ops.rowCount > 0) console.log(`[nodes] awarded node points to ${ops.rowCount} operator(s)`);
  } catch (e) {
    console.error('[nodes] award failed:', e.message);
  }
}

// ---------------------------------------------------------------------------
// Node build registry. Every peer the public node hears (fleet validators
// included — they have no operator, so they never enter verified_nodes) is
// asked `whoami` over TCP 30303; the answer gives identity + build. This is
// what lets the explorer and the staking page show a build for EVERY
// validator, not only the verified community ones. In memory, refreshed with
// discovery; unreachable nodes keep their last answer for up to 6 h.
// ---------------------------------------------------------------------------
const knownBuilds = new Map(); // identity(lower) -> { host, version, height, operator, seenAt }
async function refreshKnownBuilds() {
  let peers = [];
  try {
    const res = await fetch(RPC_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'mersennet_peers', params: [] }), signal: AbortSignal.timeout(8000) });
    peers = (await res.json()).result || [];
  } catch { /* keep what we have */ }
  const hosts = new Set(peers.filter((p) => p.heard).map((p) => String(p.addr).replace(/:\d+$/, '')).filter(validHost));
  // The public RPC node itself is not in its own peer list.
  for (const h of FLEET_IPS) hosts.add(h);
  try { for (const r of (await pool.query('SELECT host FROM verified_nodes')).rows) hosts.add(r.host); } catch { /* ignore */ }
  for (const host of hosts) {
    try {
      const att = await whoami(host);
      if (!att.identity) continue;
      knownBuilds.set(String(att.identity).toLowerCase(), { host, version: att.version || null, height: att.height ?? null, operator: att.operator || null, seenAt: Date.now() });
    } catch { /* unreachable now: keep the previous answer */ }
  }
  for (const [id, b] of knownBuilds) if (Date.now() - b.seenAt > 6 * 3600_000) knownBuilds.delete(id);
}
/** identity -> { version, build, host, seenAt } for every node that answered whoami recently. */
function knownBuildOf(identity) {
  const b = knownBuilds.get(String(identity || '').toLowerCase());
  return b ? { ...b, build: buildShaOf(b.version) } : null;
}

/** GET /api/v1/nodes/builds — build of every node that answers whoami (fleet + community), by identity. */
router.get('/builds', async (_req, res) => {
  const latest = await latestReleaseSha();
  const out = [...knownBuilds.entries()].map(([identity, b]) => {
    const build = buildShaOf(b.version);
    return { identity, host: maskHost(b.host), version: b.version, build, outdated: !!latest && !!build && build !== latest, height: b.height, seen_at: new Date(b.seenAt).toISOString() };
  });
  res.json({ latest, nodes: out, checked_at: new Date().toISOString() });
});

// Background probes write verified_nodes and the build registry. A standby
// API (API_ROLE=standby, read-only Postgres replica) serves the routes from
// replicated data and must not probe: it cannot write, and two probers would
// double the load on every operator's node.
if (process.env.API_ROLE !== 'standby') {
  setTimeout(() => refreshKnownBuilds().catch(() => {}), 20 * 1000);
  setInterval(() => refreshKnownBuilds().catch(() => {}), 5 * 60 * 1000);

  setTimeout(() => recheckAll().catch(() => {}), 60 * 1000);
  setInterval(() => recheckAll().catch(() => {}), RECHECK_MS);
  const DISCOVER_MS = Number(process.env.NODE_DISCOVERY_MS || 10 * 60 * 1000);
  setTimeout(() => discoverFromPeers().catch(() => {}), 90 * 1000);
  setInterval(() => discoverFromPeers().catch(() => {}), DISCOVER_MS);
}

module.exports = router;
// Shared with the health endpoints in server.js.
module.exports.latestReleaseSha = latestReleaseSha;
module.exports.buildShaOf = buildShaOf;
module.exports.knownBuildOf = knownBuildOf;
