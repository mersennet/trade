/**
 * Exchange result: equity on the order book plus withdrawals minus deposits,
 * in MRSN. The API measures it for every wallet on the leaderboard every
 * 10 minutes and keeps hourly snapshots (GET /account/:address/history); the
 * leaderboard, the portfolio card and the trader page all read that figure.
 * It replaces the signed cash flow of taker fills that used to be shown as
 * "PnL" (a wallet that sold more than it bought read as millions in profit).
 */
import type { ResultPoint, ResultRange } from '@/lib/api';

export const RESULT_TOOLTIP = 'Equity on the order book plus withdrawals minus deposits. Includes open positions at the mark price.';

export const DAY_MS = 86_400_000;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** The range buttons of the result charts (portfolio and trader pages), shortest first. */
export const RESULT_RANGES: { key: ResultRange; label: string; ms: number | null; words: string }[] = [
  { key: '24h', label: '24h', ms: DAY_MS, words: 'last 24 hours' },
  { key: '7d', label: '7d', ms: 7 * DAY_MS, words: 'last 7 days' },
  { key: '30d', label: '30d', ms: 30 * DAY_MS, words: 'last 30 days' },
  { key: 'all', label: 'All', ms: null, words: 'all time' },
];
export const rangeMs = (range: ResultRange): number | null => RESULT_RANGES.find((r) => r.key === range)?.ms ?? null;

/** "10 Dec 2026" (UTC, fixed English month names: the same on server and client). */
export function formatDay(input: string | number | Date): string {
  const d = new Date(input);
  if (Number.isNaN(d.getTime())) return '-';
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

/** "+1.25K", "-12.50", "0": a signed MRSN amount. A missing value is "-". */
export function formatSigned(n: number | null | undefined, decimals = 2): string {
  if (n == null || !Number.isFinite(n)) return '-';
  const abs = Math.abs(n);
  const body = abs >= 1e9 ? (abs / 1e9).toFixed(decimals) + 'B'
    : abs >= 1e6 ? (abs / 1e6).toFixed(decimals) + 'M'
    : abs >= 1e3 ? (abs / 1e3).toFixed(decimals) + 'K'
    : abs.toFixed(decimals);
  if (Number(abs.toFixed(decimals)) === 0) return '0';
  return (n > 0 ? '+' : '-') + body;
}

/** "+12.3%": a signed percentage, whole numbers once it is large. A missing value is "-". */
export function formatReturn(pct: number | null | undefined): string {
  if (pct == null || !Number.isFinite(pct)) return '-';
  const abs = Math.abs(pct);
  const body = abs >= 1e6 ? (abs / 1e6).toFixed(1) + 'M' : abs >= 1e4 ? (abs / 1e3).toFixed(1) + 'K' : abs >= 100 ? abs.toFixed(0) : abs.toFixed(1);
  if (Number(abs.toFixed(1)) === 0) return '0%';
  return (pct > 0 ? '+' : '-') + body + '%';
}

/** Result as a percentage of everything deposited; null when nothing was deposited. */
export function returnOnDeposits(result: number | null | undefined, deposited: number | null | undefined): number | null {
  if (result == null || deposited == null || !Number.isFinite(result) || !Number.isFinite(deposited) || deposited <= 0) return null;
  return (result / deposited) * 100;
}

export interface PeriodResult {
  /** Result over the period in MRSN; null when nothing is recorded for the wallet. */
  value: number | null;
  /** Time (ms) the value is measured from; null for all time or without history. */
  since: number | null;
  /** History is shorter than the period: the value covers only the time since `since`. */
  short: boolean;
  /** Points for the chart (time in seconds): the result itself for all time, the change since the baseline for a period. */
  curve: { time: number; value: number }[];
}

/**
 * Result over a period from the hourly snapshots, the same rule as the API's
 * leaderboard job: latest result minus the snapshot taken at or just before
 * the start of the window, or minus the oldest snapshot while history is
 * shorter than the window. `windowMs` null means all time.
 */
export function periodResult(points: ResultPoint[], windowMs: number | null, now: number = Date.now()): PeriodResult {
  const sorted = points
    .map((p) => ({ t: new Date(p.time).getTime(), result: Number(p.result) }))
    .filter((p) => Number.isFinite(p.t) && Number.isFinite(p.result))
    .sort((a, b) => a.t - b.t);
  if (sorted.length === 0) return { value: null, since: null, short: false, curve: [] };
  const last = sorted[sorted.length - 1];
  const toCurve = (ps: typeof sorted, base: number) => ps.map((p) => ({ time: Math.floor(p.t / 1000), value: p.result - base }));
  if (windowMs == null) return { value: last.result, since: null, short: false, curve: toCurve(sorted, 0) };
  const start = now - windowMs;
  let baseline = sorted[0];
  let short = true;
  for (const p of sorted) {
    if (p.t > start) break;
    baseline = p;
    short = false;
  }
  return {
    value: last.result - baseline.result,
    since: short ? baseline.t : start,
    short,
    curve: toCurve(sorted.filter((p) => p.t >= baseline.t), baseline.result),
  };
}

/**
 * What the signed figure beside the range buttons measures: "Change, last 7 days",
 * "Result, all time", or "Change since 9 Dec 2026" while the history is shorter
 * than the range.
 */
export function rangeCaption(range: ResultRange, r: PeriodResult): string {
  if (range === 'all') return 'Result, all time';
  if (r.short && r.since != null) return `Change since ${formatDay(r.since)}`;
  return `Change, ${RESULT_RANGES.find((x) => x.key === range)?.words ?? range}`;
}

/** One line of text for a chart that has fewer than two points. */
export function historyStartText(points: ResultPoint[], now: number = Date.now()): string {
  const first = points.length > 0 ? Math.min(...points.map((p) => new Date(p.time).getTime()).filter(Number.isFinite)) : now;
  return `Result history starts on ${formatDay(Number.isFinite(first) ? first : now)}; the line fills in from here.`;
}
