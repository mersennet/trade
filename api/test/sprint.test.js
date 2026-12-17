// The weekly sprint (services/sprint.js; GET /api/v1/competitions/sprint and
// /points/sprint): the week, the standings, a wallet's own place, the past
// winners, and the display-only board by result.
const test = require('node:test');
const assert = require('node:assert/strict');
global.fetch = async () => { throw new Error('offline (test)'); };
const sprint = require('../src/services/sprint');

const A = '0xed3ea595a645e53a21a27e1a6c0a0a269f28e2d1';
const B = '0x3679b15d2fa6e3223b63c4054ff9b014a4a22c00';
const C = '0x059cade115ccf2453021129b8fb92bc6dbe604e9';
const D = '0x57f0ff2a000ddd884e04d0bf0e8bcbcd4dd46225';
const E = '0xef5fe52706be9d6edb039c03eff90de3b0d98efc';
const NOBODY = '0x00000000000000000000000000000000000000aa';
const WEEK = Date.parse('2026-12-07T00:00:00Z');
const NOW = Date.parse('2026-12-11T04:00:00Z');
const STANDINGS = sprint.rankStandings([
  { address: A.toUpperCase().replace('0X', '0x'), volume: 34_317_975.045, trades: 24117 },
  { address: B, volume: '4132415', trades: '34' },
  { address: C, volume: 1_454_821.4741, trades: 101 },
  { address: D, volume: 1_319_967.4784, trades: 106 },
  { address: E, volume: 9_999.99, trades: 2 },
]);
const snap = (at, result) => ({ at: new Date(at), result, deposited: 1000 });

test('the week runs from Monday 00:00 UTC to the next Monday 00:00 UTC', () => {
  const b = (t) => { const w = sprint.weekBounds(Date.parse(t)); return [w.start.toISOString(), w.end.toISOString()]; };
  assert.deepEqual(b('2026-12-11T04:00:00Z'), ['2026-12-07T00:00:00.000Z', '2026-12-14T00:00:00.000Z']);
  assert.deepEqual(b('2026-12-07T00:00:00Z'), ['2026-12-07T00:00:00.000Z', '2026-12-14T00:00:00.000Z'], 'Monday midnight opens the new week');
  assert.deepEqual(b('2026-12-13T23:59:59.999Z'), ['2026-12-07T00:00:00.000Z', '2026-12-14T00:00:00.000Z'], 'Sunday is the last day');
  assert.deepEqual(b('2026-12-14T00:00:00Z'), ['2026-12-14T00:00:00.000Z', '2026-12-21T00:00:00.000Z']);
  assert.deepEqual(b('2027-01-01T12:00:00Z'), ['2026-12-28T00:00:00.000Z', '2027-01-04T00:00:00.000Z'], 'across the year end');
});

test('the prizes are 3,000, 2,000 and 1,000 points; the result board needs 10,000 USD of volume', () => {
  assert.deepEqual(sprint.PRIZES, [3000, 2000, 1000]);
  assert.equal(sprint.RESULT_MIN_VOLUME_USD, 10_000);
});

test('standings: ranked in the order of the query, addresses in lower case, numbers as numbers', () => {
  assert.deepEqual(STANDINGS[0], { rank: 1, address: A, volume: 34_317_975.045, trades: 24117 });
  assert.deepEqual(STANDINGS[1], { rank: 2, address: B, volume: 4_132_415, trades: 34 });
  assert.deepEqual(STANDINGS.map((s) => s.rank), [1, 2, 3, 4, 5]);
  assert.deepEqual(sprint.rankStandings(null), []);
});

test('a wallet in the prizes: its prize, and its lead over the first place without one', () => {
  assert.deepEqual(sprint.volumeStanding(STANDINGS, B), { address: B, rank: 2, volume: 4_132_415, trades: 34, prize: 2000, behindPrize: null, aheadOfNext: 2_812_447.5216 });
  assert.equal(sprint.volumeStanding(STANDINGS, C).prize, 1000);
  assert.equal(sprint.volumeStanding(STANDINGS, C).aheadOfNext, 134_853.9957);
  // Three traders only: nobody to be ahead of.
  assert.equal(sprint.volumeStanding(STANDINGS.slice(0, 3), A).aheadOfNext, null);
});

test('a wallet outside the prizes: no prize, and the volume between it and third place', () => {
  assert.deepEqual(sprint.volumeStanding(STANDINGS, D.toUpperCase().replace('0X', '0x')), { address: D, rank: 4, volume: 1_319_967.4784, trades: 106, prize: null, behindPrize: 134_853.9957, aheadOfNext: null });
});

test('a wallet without volume this week: no rank, third place\'s volume to reach; not an address: nothing', () => {
  assert.deepEqual(sprint.volumeStanding(STANDINGS, NOBODY), { address: NOBODY, rank: null, volume: 0, trades: 0, prize: null, behindPrize: 1_454_821.4741, aheadOfNext: null });
  assert.equal(sprint.volumeStanding([], NOBODY).behindPrize, null);
  assert.equal(sprint.volumeStanding(STANDINGS, 'none'), null);
  assert.equal(sprint.volumeStanding(STANDINGS, null), null);
});

test('past winners: one entry per week, newest first, ranks in order', () => {
  const weeks = sprint.groupWinners([
    { week: '2026-11-30', address: B, rank: 1, volume: 18295118, points: 3000 },
    { week: '2026-11-30', address: C, rank: 2, volume: '2230468.47', points: '2000' },
    { week: '2026-11-30', address: D, rank: 3, volume: 1831059.8856, points: 1000 },
    { week: '2026-11-23', address: A, rank: 1, volume: 5, points: 3000 },
  ]);
  assert.deepEqual(weeks.map((w) => [w.weekStart, w.winners.length]), [['2026-11-30', 3], ['2026-11-23', 1]]);
  assert.deepEqual(weeks[0].winners[1], { rank: 2, address: C, volume: 2230468.47, points: 2000 });
  assert.deepEqual(sprint.groupWinners([]), []);
});

test('the board by result: latest result minus the result at the week\'s start, largest first', () => {
  const board = sprint.resultStandings({
    standings: STANDINGS,
    latest: new Map([[A, snap('2026-12-11T03:56:00Z', 163_049.05)], [B, snap('2026-12-11T03:56:00Z', -3_720)], [C, snap('2026-12-11T03:56:00Z', 500)], [D, snap('2026-12-11T03:56:00Z', 40.6104)]]),
    atStart: new Map([[A, snap('2026-12-06T23:56:00Z', 160_000)], [B, snap('2026-12-06T23:56:00Z', 0)], [C, snap('2026-12-06T23:56:00Z', 2_428)], [D, snap('2026-12-06T23:56:00Z', 0)]]),
    oldest: new Map([[A, snap('2026-11-01T00:00:00Z', 1)], [B, snap('2026-11-01T00:00:00Z', 1)], [C, snap('2026-11-01T00:00:00Z', 1)], [D, snap('2026-11-01T00:00:00Z', 1)]]),
    weekStart: WEEK,
  });
  assert.deepEqual(board.rows.map((r) => [r.rank, r.address, r.result, r.partial]), [[1, A, 3_049.05, false], [2, D, 40.6104, false], [3, C, -1_928, false], [4, B, -3_720, false]]);
  assert.equal(board.rows[0].since, '2026-12-07T00:00:00.000Z');
  assert.equal(board.rows[0].volume, 34_317_975.045);
  assert.equal(board.eligible, 4);
  assert.equal(board.unmeasured, 0);
});

test('the board by result leaves out a wallet under 10,000 USD of volume, whatever its result', () => {
  const latest = new Map([[E, snap('2026-12-11T03:56:00Z', 1e9)]]);
  const board = sprint.resultStandings({ standings: STANDINGS, latest, atStart: new Map(), oldest: latest, weekStart: WEEK });
  assert.ok(!board.rows.some((r) => r.address === E));
  assert.equal(board.eligible, 4);
  // Exactly 10,000 is enough.
  const edge = sprint.resultStandings({ standings: [{ rank: 1, address: E, volume: 10_000, trades: 1 }], latest, atStart: latest, oldest: latest, weekStart: WEEK });
  assert.equal(edge.rows.length, 1);
});

test('a wallet whose history starts after the week did is measured from its first snapshot and marked; one without a snapshot is counted, not listed', () => {
  const board = sprint.resultStandings({
    standings: STANDINGS,
    latest: new Map([[A, snap('2026-12-11T03:56:00Z', 163_049)], [B, snap('2026-12-11T03:56:00Z', -3_720)]]),
    atStart: new Map(),
    oldest: new Map([[A, snap('2026-12-10T17:57:54Z', 161_774)], [B, snap('2026-12-11T03:56:00Z', -3_720)]]),
    weekStart: WEEK,
  });
  assert.deepEqual(board.rows.map((r) => [r.address, r.result, r.partial, r.since]), [[A, 1_275, true, '2026-12-10T17:57:54.000Z'], [B, 0, true, '2026-12-11T03:56:00.000Z']]);
  assert.equal(board.eligible, 4);
  assert.equal(board.unmeasured, 2);
});

test('a wallet\'s place on the result board: listed, short of volume, or not measured yet', () => {
  const board = { rows: [{ rank: 1, address: A, result: 3_049.05, partial: false }, { rank: 2, address: D, result: 40.6, partial: true }] };
  assert.deepEqual(sprint.resultStanding(board, STANDINGS, D), { address: D, rank: 2, result: 40.6, partial: true, volume: 1_319_967.4784, volumeNeeded: 0, measured: true });
  assert.deepEqual(sprint.resultStanding(board, STANDINGS, E), { address: E, rank: null, result: null, partial: false, volume: 9_999.99, volumeNeeded: 0.01, measured: null });
  assert.deepEqual(sprint.resultStanding(board, STANDINGS, NOBODY), { address: NOBODY, rank: null, result: null, partial: false, volume: 0, volumeNeeded: 10_000, measured: null });
  assert.equal(sprint.resultStanding(board, STANDINGS, C).measured, false, 'enough volume, no snapshot');
  assert.equal(sprint.resultStanding(board, STANDINGS, ''), null);
});

test('the page\'s response: 100 rows a board, the viewer\'s place whatever it is, no prize on the result board', () => {
  const many = sprint.rankStandings(Array.from({ length: 130 }, (_, i) => ({ address: `0x${String(i + 1).padStart(40, '0')}`, volume: 1_000_000 - i * 1000, trades: 5 })));
  const viewer = many[119].address;
  const byResult = { rows: many.map((s, i) => ({ rank: i + 1, address: s.address, result: 130 - i, volume: s.volume, since: null, partial: false })), eligible: 130, unmeasured: 0, minVolume: 10_000, historyShort: false, historySince: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-11T03:56:00.000Z' };
  const o = sprint.shapeOverview({ standings: many, byResult, past: [], address: viewer, now: NOW });
  assert.equal(o.id, 'weekly-sprint');
  assert.equal(o.weekStart, '2026-12-07T00:00:00.000Z');
  assert.equal(o.awardAt, '2026-12-14T00:00:00.000Z');
  assert.deepEqual(o.prizes, [3000, 2000, 1000]);
  assert.equal(o.prizeUnit, 'points');
  assert.equal(o.participants, 130);
  assert.equal(o.standings.length, 100);
  assert.equal(o.resultBoard.standings.length, 100);
  assert.equal(o.resultBoard.prize, null);
  assert.equal(o.resultBoard.minVolume, 10_000);
  assert.equal(o.viewer.volume.rank, 120);
  assert.equal(o.viewer.volume.behindPrize, 117_000);
  assert.equal(o.viewer.result.rank, 120);
  assert.equal(sprint.shapeOverview({ standings: many, byResult, past: [], now: NOW }).viewer, null, 'no address, no viewer');
});

test('the list of competitions is the weekly sprint and nothing else', () => {
  const list = sprint.programs(NOW);
  assert.equal(list.length, 1);
  assert.deepEqual({ ...list[0], description: undefined }, {
    id: 'weekly-sprint', name: 'Weekly sprint', description: undefined, metric: 'volume', status: 'active',
    startAt: '2026-12-07T00:00:00.000Z', endAt: '2026-12-14T00:00:00.000Z', repeats: 'weekly', prizes: [3000, 2000, 1000], prizeUnit: 'points',
  });
});

test('the standings query is the one /points/sprint has always run: both sides of a fill since Monday, bots and excluded wallets out', () => {
  const sql = sprint.standingsSql();
  assert.match(sql, /SELECT LOWER\(taker\) AS address, price \* size \/ .* AS volume\s+FROM trades WHERE taker IS NOT NULL AND block_timestamp >= \$1/);
  assert.match(sql, /SELECT LOWER\(maker\) AS address, price \* size \/ .* AS volume\s+FROM trades WHERE maker IS NOT NULL AND block_timestamp >= \$1/);
  assert.match(sql, /address NOT LIKE '0x00000000000000000000000000000000000000%'/);
  assert.match(sql, /address NOT IN \(SELECT address FROM excluded_addresses\)/);
  assert.match(sql, /GROUP BY address ORDER BY volume DESC LIMIT \$2/);
});
