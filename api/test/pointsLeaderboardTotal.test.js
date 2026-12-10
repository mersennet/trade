// GET /points/leaderboard/season/:season also says how many wallets have points
// (`total`), so a page that lists the first 100 can print "#7 of 110".
const test = require('node:test');
const assert = require('node:assert/strict');

process.env.RPC_URL = 'http://node.test.invalid';
global.fetch = async () => ({ json: async () => ({ jsonrpc: '2.0', id: 1, result: [] }) });

const pool = require('../src/db/pool');
const router = require('../src/routes/points');

const rows = Array.from({ length: 3 }, (_, i) => ({
  address: '0x' + String(i + 1).padStart(40, '0'), total_points: String(300 - i * 100 + 0.5), trading_points: '1',
  lp_points: '0', referral_points: '0', node_points: '0', bonus_points: '0', tier: 'Bronze',
}));
let countFails = false;
pool.query = async (sql, params) => {
  if (/COUNT\(\*\)::int AS n FROM points_balance/.test(sql)) {
    if (countFails) throw new Error('count failed');
    assert.deepEqual(params, [1]);
    return { rows: [{ n: 110 }] };
  }
  assert.match(sql, /ORDER BY total_points DESC LIMIT \$2/);
  return { rows: rows.slice(0, params[1]) };
};

const handler = router.stack.find((l) => l.route && l.route.path === '/leaderboard/season/:season').route.stack[0].handle;
const call = (query = {}) => new Promise((resolve) => {
  const res = { statusCode: 200, headersSent: false, set() { return res; }, status(c) { res.statusCode = c; return res; }, json(body) { resolve({ status: res.statusCode, body }); } };
  handler({ params: { season: '1' }, query }, res);
});

test('the board carries the number of wallets with points, whatever the limit', async () => {
  const { status, body } = await call({ limit: '2' });
  assert.equal(status, 200);
  assert.equal(body.total, 110);
  assert.equal(body.leaderboard.length, 2);
  assert.deepEqual(body.leaderboard.map((r) => r.rank), [1, 2]);
  assert.equal(body.leaderboard[0].totalPoints, 300.5);
});

test('if the count cannot be read the board still answers, with total null', async () => {
  countFails = true;
  const { status, body } = await call();
  countFails = false;
  assert.equal(status, 200);
  assert.equal(body.total, null);
  assert.equal(body.leaderboard.length, 3);
});
