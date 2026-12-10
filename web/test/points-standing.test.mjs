// Where a wallet stands on the points board (src/components/points/standing.ts).
// Run in web/: node --test test/points-standing.test.mjs   (Node 22.18 or later reads the .ts file directly)
import test from 'node:test';
import assert from 'node:assert/strict';
import { standing, TOP_N } from '../src/components/points/standing.ts';

const addr = (n) => '0x' + String(n).padStart(40, '0');
// 100 wallets: rank 1 has 100,000 points, each next one 1,000 fewer.
const board = Array.from({ length: 100 }, (_, i) => ({ rank: i + 1, address: addr(i + 1), totalPoints: 100_000 - i * 1000 + 0.75, tier: 'Gold' }));
const me = (rank, extra = {}) => ({ totalPoints: board[rank - 1].totalPoints, rank, tier: 'Gold', ...extra });

test('a wallet in the top rows: rank, total count, gap to the wallet above, no "around you"', () => {
  const s = standing(addr(7).toUpperCase().replace('0X', '0x'), me(7), board, 110);
  assert.equal(s.rank, 7);
  assert.equal(s.of, 110);
  assert.deepEqual(s.ahead, { rank: 6, gap: 1000 });
  assert.deepEqual(s.behind, { rank: 8, gap: 1000 });
  assert.equal(s.toBoard, null);
  assert.deepEqual(s.around, []);
});

test('the leader has nobody ahead and sees the lead over #2', () => {
  const s = standing(addr(1), me(1), board, 110);
  assert.equal(s.rank, 1);
  assert.equal(s.ahead, null);
  assert.deepEqual(s.behind, { rank: 2, gap: 1000 });
});

test('outside the top rows: two wallets above and two below', () => {
  const s = standing(addr(42), me(42), board, 110);
  assert.equal(s.rank, 42);
  assert.deepEqual(s.around.map((r) => r.rank), [40, 41, 42, 43, 44]);
  assert.deepEqual(s.ahead, { rank: 41, gap: 1000 });
  const edge = standing(addr(TOP_N + 1), me(TOP_N + 1), board, 110);
  assert.deepEqual(edge.around.map((r) => r.rank), [TOP_N - 1, TOP_N, TOP_N + 1, TOP_N + 2, TOP_N + 3]);
  assert.deepEqual(standing(addr(TOP_N), me(TOP_N), board, 110).around, []);
  assert.deepEqual(standing(addr(100), me(100), board, 110).around.map((r) => r.rank), [98, 99, 100]);
});

test('gaps are counted in the whole points the page prints; equal totals read as level', () => {
  const b = [
    { rank: 1, address: addr(1), totalPoints: 500.9, tier: 'Bronze' },
    { rank: 2, address: addr(2), totalPoints: 500.1, tier: 'Bronze' },
    { rank: 3, address: addr(3), totalPoints: 88.6, tier: 'Bronze' },
  ];
  assert.deepEqual(standing(addr(2), { totalPoints: 500.1, rank: 2, tier: 'Bronze' }, b).ahead, { rank: 1, gap: 0 });
  assert.deepEqual(standing(addr(3), { totalPoints: 88.6, rank: 3, tier: 'Bronze' }, b).ahead, { rank: 2, gap: 412 });
});

test('the total count: from the API when it sends one, else only when the list is the whole board', () => {
  assert.equal(standing(addr(7), me(7), board).of, null, '100 listed and no count: unknown');
  assert.equal(standing(addr(7), me(7), board, null).of, null);
  assert.equal(standing(addr(3), me(3), board.slice(0, 40)).of, 40, 'a short list is everyone');
  assert.equal(standing(addr(7), me(7), board, 110).of, 110);
});

test('a wallet below the listed board: its own rank, the gap to the last place, its row after the last two', () => {
  const s = standing(addr(555), { totalPoints: 250.5, rank: 105, tier: 'Bronze' }, board, 110);
  assert.equal(s.rank, 105);
  assert.equal(s.of, 110);
  assert.equal(s.ahead, null);
  assert.deepEqual(s.toBoard, { rank: 100, gap: 1000 - 250 });
  assert.deepEqual(s.around.map((r) => r.rank), [99, 100, 105]);
  assert.equal(s.around[2].address, addr(555));
});

test('a wallet with no points is not ranked', () => {
  const s = standing(addr(999), { totalPoints: 0, rank: 111, tier: 'Bronze' }, board, 110);
  assert.equal(s.rank, null);
  assert.equal(s.of, 110);
  assert.deepEqual(s.around, []);
  assert.equal(s.ahead, null);
  assert.equal(s.toBoard, null);
});

test('a ranked wallet the list has not caught up with yet: rank only, no invented neighbours', () => {
  const s = standing(addr(777), { totalPoints: 95_500, rank: 6, tier: 'Gold' }, board, 110);
  assert.equal(s.rank, 6);
  assert.equal(s.ahead, null);
  assert.equal(s.toBoard, null);
  assert.deepEqual(s.around, []);
});
