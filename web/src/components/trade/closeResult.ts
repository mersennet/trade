// What a closing order made, for the share offer after a close. No React and
// no project imports: the unit tests read this file directly
// (test/closeResult.test.mjs).

export interface WatchedClose {
  isLong: boolean;
  /** Entry price of the position, USD. */
  entry: number;
  /** Position size before the close, base units (positive). */
  sizeBefore: number;
  /** The position's PnL as last shown before the close (at the mark price), whole position. */
  pnl: number;
  /** Mark price as last shown. */
  mark: number;
  /** What the closing order filled at, read from its block: average price (USD) and size. Null when it could not be read. */
  fill: { price: number; size: number } | null;
}

export interface CloseResult {
  /** Result of the part that closed, in MRSN (collateral units), before fees. */
  pnl: number;
  /** The price the card shows as the exit: the fill price when known, else the last mark. */
  exit: number;
  /** True when the figure comes from the fill itself, false when it is the last shown PnL scaled to the part closed. */
  exact: boolean;
}

/**
 * The result of a close once the position is seen smaller (`sizeNow` < sizeBefore) or gone.
 * With the fill known it is the chain's own arithmetic: (fill price - entry) x size closed,
 * signed by the side. Without it, the last PnL shown (at the mark, which can differ from the
 * fill by the spread) scaled to the part closed. Null while nothing has closed.
 */
export function closeResult(w: WatchedClose, sizeNow: number): CloseResult | null {
  const closed = w.sizeBefore - Math.max(0, sizeNow);
  if (!(w.sizeBefore > 0) || !(closed > 0)) return null;
  if (w.fill && w.fill.price > 0 && w.fill.size > 0) {
    // The order closed what it filled; the position can also have shrunk for another reason
    // (a second order), so never count more than the fill.
    const size = Math.min(closed, w.fill.size);
    const perUnit = w.isLong ? w.fill.price - w.entry : w.entry - w.fill.price;
    return { pnl: perUnit * size, exit: w.fill.price, exact: true };
  }
  return { pnl: w.pnl * (closed / w.sizeBefore), exit: w.mark, exact: false };
}

/** The smallest result that is offered for sharing (half a cent of collateral). */
export const SHARE_MIN_PNL = 0.005;
