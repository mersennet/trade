// Where a wallet stands on the points board, worked out from what the page
// already loads: the wallet's own total and rank, and the listed board (the
// first 100 wallets). No points logic lives here; it only reads the numbers.

export interface BoardRow { rank: number; address: string; totalPoints: number; tier: string }

/** Rows shown before "Show all". */
export const TOP_N = 20;
/** Rows the board request asks for; a shorter list is the whole board. */
export const BOARD_LIMIT = 100;

export interface Standing {
  /** null when the wallet has no points yet. */
  rank: number | null;
  /** Wallets with points this season, when known. */
  of: number | null;
  /** The wallet one place above and the points between them (0 = level). */
  ahead: { rank: number; gap: number } | null;
  /** The wallet one place below; shown to the leader. */
  behind: { rank: number; gap: number } | null;
  /** Off the listed board: points to its last place. */
  toBoard: { rank: number; gap: number } | null;
  /** Outside the top rows: two wallets above, the wallet, two below. */
  around: BoardRow[];
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
// The page prints whole points (rounded down), so gaps are counted the same way.
const whole = (n: number) => Math.floor(Number(n) || 0);

export function standing(
  address: string,
  me: { totalPoints: number; rank: number; tier: string },
  board: BoardRow[],
  rankedTotal?: number | null,
): Standing {
  const of = rankedTotal && rankedTotal > 0 ? rankedTotal : board.length > 0 && board.length < BOARD_LIMIT ? board.length : null;
  const none: Standing = { rank: null, of, ahead: null, behind: null, toBoard: null, around: [] };
  if (!(me.totalPoints > 0)) return none;

  const i = board.findIndex((r) => same(r.address, address));
  if (i >= 0) {
    const row = board[i];
    const up = board[i - 1];
    const down = board[i + 1];
    return {
      rank: row.rank,
      of: of != null ? Math.max(of, row.rank) : null,
      ahead: up ? { rank: up.rank, gap: Math.max(0, whole(up.totalPoints) - whole(me.totalPoints)) } : null,
      behind: down ? { rank: down.rank, gap: Math.max(0, whole(me.totalPoints) - whole(down.totalPoints)) } : null,
      toBoard: null,
      around: row.rank > TOP_N ? board.slice(Math.max(0, i - 2), i + 3) : [],
    };
  }

  // Not listed: the rank comes from the wallet's own reading.
  const rank = me.rank > 0 ? me.rank : null;
  const last = board[board.length - 1];
  const offBoard = !!last && rank != null && rank > last.rank;
  const self: BoardRow | null = rank != null ? { rank, address, totalPoints: me.totalPoints, tier: me.tier } : null;
  return {
    rank,
    of: of != null && rank != null ? Math.max(of, rank) : of,
    ahead: null,
    behind: null,
    toBoard: offBoard ? { rank: last.rank, gap: Math.max(0, whole(last.totalPoints) - whole(me.totalPoints)) } : null,
    around: offBoard && self ? [...board.slice(-2), self] : [],
  };
}
