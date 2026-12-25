// Exchange result per wallet (services/accountSummary.js shared method, services/accountResults.js
// job): result = equity + withdrawals - deposits, deposits summed from CLOB transactions (wei before
// the settlement switch, MRSN from it), period PnL from hourly snapshots, return on deposits.
// No database here: the calculation is pure, the SQL wiring is checked against a recording fake.
const test = require('node:test');
const assert = require('node:assert/strict');
const chain = require('../src/services/chain');
const account = require('../src/services/accountSummary');
const results = require('../src/services/accountResults');

const DEPOSIT = '0xbad4a01f'; // depositCollateral(uint256)
const WITHDRAW = '0x6112fe2e'; // withdrawCollateral(uint256)
const SETTLEMENT = 1_605_600;
const word = (n) => BigInt(n).toString(16).padStart(64, '0');
const tx = (from, method, amount, block) => ({ from_addr: from, method_id: method, input: method + word(amount), block_number: String(block) });
const A = '0x' + 'a'.repeat(40);
const B = '0x' + 'b'.repeat(40);
const C = '0x' + 'c'.repeat(40);
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW = Date.parse('2026-12-20T12:30:00Z');

test('the selectors in this file are the ones the service filters on', () => {
  const { ethers } = require('ethers');
  assert.equal(ethers.id('depositCollateral(uint256)').slice(0, 10), DEPOSIT);
  assert.equal(ethers.id('withdrawCollateral(uint256)').slice(0, 10), WITHDRAW);
});

test('deposits and withdrawals: wei before the settlement switch, MRSN from it', () => {
  const rows = [
    tx(A, DEPOSIT, 1500n * 10n ** 18n, SETTLEMENT - 1), // 1,500 MRSN in wei
    tx(A, DEPOSIT, 5n * 10n ** 17n, 10),                // 0.5 MRSN in wei
    tx(A, DEPOSIT, 24769, SETTLEMENT),                  // the switch block itself counts MRSN
    tx(A, WITHDRAW, 2n * 10n ** 18n, SETTLEMENT - 100), // 2 MRSN in wei
    tx(A, WITHDRAW, 69985, SETTLEMENT + 500_000),
  ];
  assert.deepEqual(account.sumCollateralFlows(rows, SETTLEMENT), { deposited: 1500 + 0.5 + 24769, withdrawn: 2 + 69985 });
  assert.deepEqual(account.sumCollateralFlows([], SETTLEMENT), { deposited: 0, withdrawn: 0 });
});

test('result = equity - (deposited - withdrawn): the live figures of the top wallet on 10 Dec', () => {
  // GET /api/v1/account/0xed3e...e2d1/summary, exchange product: equity 116392.0212, deposited 24769, withdrawn 69985.
  const r = account.exchangeResult({ equity: 116392.0212, deposited: 24769, withdrawn: 69985 });
  assert.ok(Math.abs(r - 161608.0212) < 1e-6, String(r));
  assert.equal(account.exchangeResult({ equity: 0, deposited: 1000, withdrawn: 0 }), -1000, 'everything lost');
  assert.equal(account.exchangeResult({ equity: 250, deposited: 0, withdrawn: 0 }), 250);
});

test('one explorer statement for every wallet; a wallet without rows gets zeros, a broken row an error', async () => {
  const calls = [];
  const db = { query: async (sql, params) => {
    calls.push({ sql, params });
    return { rows: [
      tx(A, DEPOSIT, 100, SETTLEMENT + 1), tx(A, WITHDRAW, 30, SETTLEMENT + 2),
      tx(B, DEPOSIT, 7n * 10n ** 18n, 5),
      { from_addr: C, method_id: DEPOSIT, input: DEPOSIT + 'zz', block_number: '9' },
    ] };
  } };
  const D = '0x' + 'D'.repeat(40);
  const flows = await account.collateralFlows([A, B.toUpperCase().replace('0X', '0x'), C, D, A], SETTLEMENT, db);
  assert.equal(calls.length, 1, 'one statement, not one per wallet');
  assert.deepEqual(calls[0].params[0], [A, B, C, D.toLowerCase()], 'lower-case, no duplicates');
  assert.equal(calls[0].params[1], '0x0000000000000000000000000000000000000100');
  assert.deepEqual(calls[0].params[2], [DEPOSIT, WITHDRAW]);
  assert.match(calls[0].sql, /from_addr = ANY\(\$1\)/);
  assert.match(calls[0].sql, /status = 1/);
  assert.deepEqual(flows.get(A), { deposited: 100, withdrawn: 30 });
  assert.deepEqual(flows.get(B), { deposited: 7, withdrawn: 0 });
  assert.deepEqual(flows.get(D.toLowerCase()), { deposited: 0, withdrawn: 0 });
  assert.ok(flows.get(C).error instanceof Error, 'never a partial sum');
  assert.equal((await account.collateralFlows([], SETTLEMENT, db)).size, 0);
  assert.equal(calls.length, 1, 'no query for no wallets');
});

test('equity = native collateral + open PnL at the mark; strict refuses a position without a mark', async (t) => {
  const saved = { getMarginCollateral: chain.getMarginCollateral, getPosition: chain.getPosition, chainMarkOf: chain.chainMarkOf, rpcCall: chain.rpcCall, markets: [...chain.ALL_MARKETS] };
  t.after(() => { Object.assign(chain, { getMarginCollateral: saved.getMarginCollateral, getPosition: saved.getPosition, chainMarkOf: saved.chainMarkOf, rpcCall: saved.rpcCall }); chain.ALL_MARKETS.splice(0, chain.ALL_MARKETS.length, ...saved.markets); });
  chain.ALL_MARKETS.splice(0, chain.ALL_MARKETS.length, { id: 1 }, { id: 2 }, { id: 3 });
  chain.getMarginCollateral = async () => ({ collateral: 1100, native: 1000, tokenMarginValue: 100, tokens: [] });
  const positions = { 1: { size: 10, entryPrice: 100 }, 2: { size: -2, entryPrice: 50 }, 3: { size: 0, entryPrice: 0 } };
  chain.getPosition = async (id) => positions[id];
  let marks = { 1: { usd: 112 }, 2: { usd: 55 }, 3: null };
  chain.chainMarkOf = async (id) => marks[id];
  chain.rpcCall = async (m) => { assert.equal(m, 'mersennet_orders_getAccount'); return { positions: [{ marketId: 1, realizedPnl: '-70' }, { marketId: 8, realizedPnl: '50' }] }; };
  const kept = { native: 1000, realized: -20 };
  // 10 x (112 - 100) + (-2) x (55 - 50) = 110; token collateral is not part of the result.
  assert.deepEqual(await account.exchangeEquity(A), { equity: 1110, unrealized: 110, ...kept });
  assert.deepEqual(await account.exchangeEquity(A, { strict: true }), { equity: 1110, unrealized: 110, ...kept }, 'a flat market needs no mark');
  marks = { 1: { usd: 112 }, 2: null, 3: null };
  assert.deepEqual(await account.exchangeEquity(A), { equity: 1120, unrealized: 120, ...kept }, 'account page: no mark counts at entry');
  await assert.rejects(account.exchangeEquity(A, { strict: true }), /no mark price for market 2/);
  chain.getPosition = async () => { throw new Error('rpc down'); };
  await assert.rejects(account.exchangeEquity(A, { strict: true }), /rpc down/, 'a failed read is never a flat position');
});

test('withdrawn is at most what the chain\'s books leave open: refused withdrawals do not count', () => {
  const paid = account.paidWithdrawals;
  // Live, 17 Dec: 7,001 deposited, -1,246 realized, 5,755 left, one refused request for 2^64-1.
  assert.equal(paid({ deposited: 7001, withdrawn: 18446744073709551615, realized: -1246, native: 5755 }), 0);
  assert.equal(paid({ deposited: 24769, withdrawn: 69985, realized: 161608, native: 116392 }), 69985, 'all paid: unchanged');
  assert.equal(paid({ deposited: 1312, withdrawn: 312, realized: -610, native: 312 }), 312, 'a liquidation fee of 78 leaves the paid one alone');
  assert.equal(paid({ deposited: 152, withdrawn: 152, realized: -1, native: 150 }), 1, 'one of two requests was refused');
  assert.equal(paid({ deposited: 1000, withdrawn: 0, realized: -16386, native: 0 }), 0, 'a loss beyond the deposit');
});

test('return on deposits: percent of everything deposited, 0 when nothing was', () => {
  assert.equal(results.returnOnDeposits(161608.0212, 24769), 652.4608);
  assert.equal(results.returnOnDeposits(-500, 1000), -50);
  assert.equal(results.returnOnDeposits(250, 0), 0);
  assert.equal(results.returnOnDeposits(250, -5), 0);
  assert.equal(results.returnOnDeposits(NaN, 100), 0);
  assert.equal(results.returnOnDeposits(1e9, 1e-6), 1e12, 'bounded: fits NUMERIC(20, 4)');
});

test('period PnL: result now minus the snapshot at or just before the start of the window', () => {
  const start = NOW - DAY;
  const snaps = [
    { at: new Date(NOW - 10 * HOUR), result: 900 },
    { at: new Date(start - 2 * HOUR), result: 400 },
    { at: new Date(start - 5 * 60_000).toISOString(), result: 500 }, // five minutes before the window: the baseline
    { at: start + 60_000, result: 650 },                             // one minute inside it: not the baseline
    { at: new Date(start - 40 * DAY), result: -100 },
  ];
  assert.deepEqual(results.periodPnl(1000, snaps, start), { pnl: 500, since: start, short: false });
  assert.deepEqual(results.periodPnl(1000, [{ at: start, result: 990 }], start), { pnl: 10, since: start, short: false }, 'exactly at the start counts');
  assert.deepEqual(results.periodPnl(300, [{ at: start - HOUR, result: 800 }], start), { pnl: -500, since: start, short: false }, 'a loss is negative');
});

test('period PnL while history is shorter than the window: from the oldest snapshot, flagged short', () => {
  const start = NOW - 7 * DAY;
  const first = NOW - 2 * DAY;
  const snaps = [{ at: NOW - HOUR, result: 950 }, { at: first, result: 700 }, { at: NOW - DAY, result: 800 }];
  assert.deepEqual(results.periodPnl(1000, snaps, start), { pnl: 300, since: first, short: true });
  assert.deepEqual(results.periodPnl(1000, [], start), { pnl: 0, since: null, short: true }, 'nothing recorded: no figure');
  assert.deepEqual(results.periodPnl(1000, [{ at: 'not a date', result: 5 }, { at: first, result: 'x' }], start), { pnl: 0, since: null, short: true });
  assert.deepEqual(results.periodPnl(1000, snaps, null), { pnl: 1000, since: null, short: false }, 'all time is the result itself');
});

test('pnlSince for the leaderboard response', () => {
  const tenDec = '2026-12-10T18:00:00.000Z';
  assert.deepEqual(results.pnlSince('alltime', tenDec, NOW), { since: null, short: false });
  assert.deepEqual(results.pnlSince('daily', tenDec, NOW), { since: new Date(NOW - DAY).toISOString(), short: false });
  assert.deepEqual(results.pnlSince('weekly', tenDec, NOW), { since: new Date(NOW - 7 * DAY).toISOString(), short: false });
  assert.deepEqual(results.pnlSince('monthly', tenDec, NOW), { since: tenDec, short: true }, '30 days reach back before the first snapshot');
  assert.deepEqual(results.pnlSince('daily', new Date(NOW - HOUR), NOW), { since: new Date(NOW - HOUR).toISOString(), short: true });
  assert.deepEqual(results.pnlSince('weekly', null, NOW), { since: null, short: true }, 'no snapshot yet');
});

test('leaderboard values per period for one wallet', () => {
  const latest = { result: 1000, deposited: 2000 };
  const oldest = { at: NOW - 10 * DAY, result: 100 };
  const v = results.leaderboardValues(latest, {
    daily: [{ at: NOW - DAY - HOUR, result: 940 }, oldest],
    weekly: [{ at: NOW - 7 * DAY - HOUR, result: 400 }, oldest],
    monthly: [oldest], // no snapshot 30 days old: the oldest is the baseline
  }, NOW);
  assert.deepEqual(v, {
    daily: { pnl: 60, pnlPct: 3 },
    weekly: { pnl: 600, pnlPct: 30 },
    monthly: { pnl: 900, pnlPct: 45 },
    alltime: { pnl: 1000, pnlPct: 50 },
  });
  const zero = { pnl: 0, pnlPct: 0 };
  assert.deepEqual(results.leaderboardValues(null, {}, NOW), { daily: zero, weekly: zero, monthly: zero, alltime: zero }, 'never measured: zeros');
  assert.deepEqual(results.leaderboardValues({ result: -40, deposited: 0 }, { daily: [] }, NOW).alltime, { pnl: -40, pnlPct: 0 });
});

test('history for the chart: hourly for 31 days, the last point of each day before that', () => {
  const at = (iso) => Date.parse(iso);
  const points = [
    { time: at('2026-11-01T03:55:00Z'), result: 1 },
    { time: at('2026-11-01T23:55:00Z'), result: 2 },
    { time: at('2026-11-02T00:55:00Z'), result: 3 },
    { time: at('2026-12-19T10:55:00Z'), result: 4 },
    { time: at('2026-12-19T11:55:00Z'), result: 5 },
    { time: at('2026-12-20T12:20:00Z'), result: 6 },
  ];
  assert.deepEqual(results.thinHistory([...points].reverse(), NOW).map((p) => p.result), [2, 3, 4, 5, 6]);
  assert.deepEqual(results.thinHistory([], NOW), []);
});

// A recording stand-in for pg: answers the snapshot lookups, keeps every statement.
function fakeDb(snapshots) {
  const log = [];
  const answer = (sql, params) => {
    log.push({ sql: sql.replace(/\s+/g, ' ').trim(), params });
    if (!/CROSS JOIN LATERAL/.test(sql)) return { rows: [] };
    const [addresses, at] = params;
    const oldest = /ORDER BY hour ASC/.test(sql);
    const rows = [];
    for (const address of addresses) {
      let mine = (snapshots[address] || []).slice().sort((a, b) => a.at - b.at);
      if (at) mine = mine.filter((s) => s.at <= Date.parse(at));
      const s = oldest ? mine[0] : mine[mine.length - 1];
      if (s) rows.push({ address, result: s.result, deposited: s.deposited, taken_at: new Date(s.at) });
    }
    return { rows };
  };
  let released = 0;
  return { log, query: async (sql, params) => answer(sql, params), connect: async () => ({ query: async (sql, params) => answer(sql, params), release: () => { released += 1; } }), released: () => released };
}

test('publish: one locked transaction, values from the snapshots, updated_at untouched', async () => {
  const db = fakeDb({
    [A]: [
      { at: NOW - 40 * DAY, result: 100, deposited: 2000 },
      { at: NOW - 7 * DAY - HOUR, result: 400, deposited: 2000 },
      { at: NOW - DAY - HOUR, result: 940, deposited: 2000 },
      { at: NOW - 60_000, result: 1000, deposited: 2000 },
    ],
    [B]: [{ at: NOW - 60_000, result: -25, deposited: 100 }], // first snapshot: periods start at 0
  });
  await results.publish([A, B, C], NOW, db);
  const lookups = db.log.filter((q) => /CROSS JOIN LATERAL/.test(q.sql));
  assert.equal(lookups.length, 5, 'latest, oldest and one per window');
  assert.deepEqual(lookups.map((q) => q.params[1]).filter(Boolean).sort(), [NOW - 30 * DAY, NOW - 7 * DAY, NOW - DAY].map((t) => new Date(t).toISOString()).sort());
  const writes = db.log.filter((q) => !/CROSS JOIN LATERAL/.test(q.sql));
  assert.deepEqual(writes.map((q) => q.sql.split(' ').slice(0, 2).join(' ')), ['BEGIN', 'SET LOCAL', 'LOCK TABLE', 'UPDATE leaderboard', 'UPDATE leaderboard', 'UPDATE leaderboard', 'UPDATE leaderboard', 'COMMIT']);
  const updates = Object.fromEntries(writes.filter((q) => /^UPDATE/.test(q.sql)).map((q) => [q.params[0], q]));
  for (const u of Object.values(updates)) {
    assert.deepEqual(u.params[1], [A, B, C]);
    assert.doesNotMatch(u.sql, /updated_at/, "the indexer's stale-row removal depends on updated_at");
    assert.match(u.sql, /win_count = 0, loss_count = 0, best_trade = 0, worst_trade = 0/);
    assert.match(u.sql, /WHERE l\.period = \$1 AND LOWER\(l\.address\) = v\.address/);
  }
  //                                   A (pnl, % of 2,000)   B (first snapshot)  C (never measured)
  assert.deepEqual([updates.daily.params[2], updates.daily.params[3]], [[60, 0, 0], [3, 0, 0]]);
  assert.deepEqual([updates.weekly.params[2], updates.weekly.params[3]], [[600, 0, 0], [30, 0, 0]]);
  assert.deepEqual([updates.monthly.params[2], updates.monthly.params[3]], [[900, 0, 0], [45, 0, 0]]);
  assert.deepEqual([updates.alltime.params[2], updates.alltime.params[3]], [[1000, -25, 0], [50, -25, 0]]);
  assert.equal(db.released(), 1);
});

test('publish rolls back and releases the connection when a statement fails', async () => {
  const log = [];
  let released = 0;
  const db = {
    query: async () => ({ rows: [] }),
    connect: async () => ({
      query: async (sql) => { log.push(sql.trim().split(/\s+/)[0]); if (/^\s*UPDATE/.test(sql)) throw new Error('lock timeout'); return { rows: [] }; },
      release: () => { released += 1; },
    }),
  };
  await assert.rejects(results.publish([A], NOW, db), /lock timeout/);
  assert.deepEqual(log, ['BEGIN', 'SET', 'LOCK', 'UPDATE', 'ROLLBACK']);
  assert.equal(released, 1);
});

test('store: one upsert on the current hour for all wallets', async () => {
  const db = fakeDb({});
  await results.store([], db);
  assert.equal(db.log.length, 0, 'nothing to write, no statement');
  await results.store([
    { address: A, result: 10.5, equity: 110.5, deposited: 100, withdrawn: 0 },
    { address: B, result: -3, equity: 0, deposited: 5, withdrawn: 2 },
  ], db);
  assert.equal(db.log.length, 1);
  const { sql, params } = db.log[0];
  assert.match(sql, /INSERT INTO account_result_snapshots/);
  assert.match(sql, /date_trunc\('hour', now\(\)\)/);
  assert.match(sql, /ON CONFLICT \(address, hour\) DO UPDATE/);
  assert.deepEqual(params, [[A, B], [10.5, -3], [110.5, 0], [100, 5], [0, 2]]);
});

test('history: points oldest first, the latest snapshot in full; an absent table reads as empty', async () => {
  const rows = [
    { taken_at: new Date('2026-12-10T18:55:00Z'), result: 100, equity: 600, deposited: 500, withdrawn: 0 },
    { taken_at: new Date('2026-12-10T19:50:00Z'), result: 130.5, equity: 630.5, deposited: 500, withdrawn: 0 },
  ];
  let seen;
  const h = await results.history(A.toUpperCase().replace('0X', '0x'), { query: async (sql, params) => { seen = params; return { rows }; } });
  assert.deepEqual(seen, [A], 'looked up lower-case');
  assert.deepEqual(h, {
    address: A,
    points: [{ time: '2026-12-10T18:55:00.000Z', result: 100 }, { time: '2026-12-10T19:50:00.000Z', result: 130.5 }],
    flows: [],
    latest: { time: '2026-12-10T19:50:00.000Z', result: 130.5, equity: 630.5, deposited: 500, withdrawn: 0 },
    updateMinutes: 10,
  });
  const missing = { query: async () => { throw Object.assign(new Error('relation "account_result_snapshots" does not exist'), { code: '42P01' }); } };
  assert.deepEqual(await results.history(A, missing), { address: A, points: [], flows: [], latest: null, updateMinutes: 10 });
  await assert.rejects(results.history(A, { query: async () => { throw new Error('connection refused'); } }), /connection refused/);
});

test('history window: range or since from the query string; neither is the whole history', () => {
  const w = (q) => results.historyWindow(q, NOW);
  assert.deepEqual(w({}), { since: null });
  assert.deepEqual(w(undefined), { since: null });
  assert.deepEqual(w({ range: 'all' }), { since: null });
  assert.deepEqual(w({ range: '24h' }), { since: NOW - DAY });
  assert.deepEqual(w({ range: '7D' }), { since: NOW - 7 * DAY });
  assert.deepEqual(w({ range: '30d' }), { since: NOW - 30 * DAY });
  assert.match(w({ range: '1y' }).error, /24h, 7d, 30d, all/);
  assert.match(w({ range: 'constructor' }).error, /range must be/);
  // since: ISO, Unix milliseconds or seconds; it wins over range; never in the future.
  assert.deepEqual(w({ since: '2026-12-19T00:00:00Z' }), { since: Date.parse('2026-12-19T00:00:00Z') });
  assert.deepEqual(w({ since: String(NOW - HOUR), range: '30d' }), { since: NOW - HOUR });
  assert.deepEqual(w({ since: String((NOW - HOUR) / 1000) }), { since: NOW - HOUR });
  assert.deepEqual(w({ since: '2027-06-01' }), { since: NOW });
  assert.match(w({ since: 'yesterday' }).error, /since must be a time/);
  assert.match(w({ since: ['1', '2'] }).error, /since must be a time/);
});

test('history with since: asks for the points from the baseline snapshot on and says since when', async () => {
  const rows = [
    { taken_at: new Date('2026-12-19T11:55:00Z'), result: 90, equity: 590, deposited: 500, withdrawn: 0 },
    { taken_at: new Date('2026-12-20T11:50:00Z'), result: 130.5, equity: 630.5, deposited: 500, withdrawn: 0 },
  ];
  let seen;
  const db = { query: async (sql, params) => { seen = { sql, params }; return { rows }; } };
  const since = NOW - DAY;
  const h = await results.history(A, db, { since });
  assert.deepEqual(seen.params, [A, new Date(since).toISOString()]);
  // The baseline: the newest snapshot taken at or before the start of the range; all of them when none is that old.
  assert.match(seen.sql, /hour >= COALESCE\(\(SELECT hour FROM account_result_snapshots\s+WHERE address = \$1 AND hour <= \$2 AND taken_at <= \$2\s+ORDER BY hour DESC LIMIT 1\), '-infinity'::timestamptz\)/);
  assert.equal(h.since, new Date(since).toISOString());
  assert.deepEqual(h.points.map((p) => p.result), [90, 130.5]);
  assert.equal(h.latest.result, 130.5);
  // Without since: the statement and the response of before.
  const all = await results.history(A, db);
  assert.deepEqual(seen.params, [A]);
  assert.ok(!('since' in all));
  assert.doesNotMatch(seen.sql, /COALESCE/);
});
