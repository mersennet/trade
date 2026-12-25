import { clsx, type ClassValue } from 'clsx';

export function cn(...inputs: ClassValue[]) {
  return clsx(inputs);
}

export function formatNumber(n: number, decimals = 2): string {
  // A missing or broken value is shown as "-", never as a fake zero.
  if (n == null || !Number.isFinite(n)) return '-';
  if (n === 0) return '0';
  if (Math.abs(n) >= 1e9) return (n / 1e9).toFixed(decimals) + 'B';
  if (Math.abs(n) >= 1e6) return (n / 1e6).toFixed(decimals) + 'M';
  if (Math.abs(n) >= 1e3) return (n / 1e3).toFixed(decimals) + 'K';
  return n.toFixed(decimals);
}

/** An order size: whole units as they are (8, 4,000), a fraction with up to four decimals. */
export function formatSize(n: number): string {
  if (n == null || !Number.isFinite(n)) return '-';
  return n.toLocaleString('en-US', { maximumFractionDigits: 4 });
}

/**
 * Points are exact whole numbers with separators (5,500 · 182,523), never
 * compacted: tier thresholds are round numbers, and a rounded "6K" next to a
 * rounded "5K more" does not add up to 10,000. Floored, so a total never reads
 * as the next tier's threshold before the tier is actually reached.
 */
export function formatPoints(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return '-';
  return Math.floor(n).toLocaleString('en-US');
}

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * "Tue 29 Sep, 16:44" in UTC (no suffix; add " UTC" where it is shown).
 * Fixed English abbreviations on purpose: Intl's en-GB writes "Sept" while
 * every other date in the product says "Sep", and a hand-rolled string is
 * identical on server and client (no hydration drift between locales).
 */
export function formatUtcShort(input: string | number | Date, seconds = false): string {
  const d = new Date(input);
  if (Number.isNaN(d.getTime())) return '-';
  const p = (n: number) => String(n).padStart(2, '0');
  const t = `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}${seconds ? `:${p(d.getUTCSeconds())}` : ''}`;
  return `${DAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}, ${t}`;
}

export function formatUsd(n: number): string {
  if (n == null || !Number.isFinite(n)) return '-';
  return '$' + formatNumber(n);
}

/**
 * A price with the decimals its market trades in: 45,160 on a whole-dollar market,
 * 56.25, 0.1017. `scale` is the market's priceScale (the steps in one dollar); without
 * it the usual step for a price of that size is taken. A value between two steps (an
 * average entry) gets two more decimals.
 */
export function formatPrice(n: number, scale?: number): string {
  if (n == null || isNaN(n) || n === 0) return '-';
  const step = scale && scale > 0 ? Math.round(Math.log10(scale)) : n >= 1000 ? 0 : n >= 1 ? 2 : 4;
  const onStep = Math.abs(n * 10 ** step - Math.round(n * 10 ** step)) < 1e-6 * Math.max(1, n);
  const digits = onStep ? step : Math.min(step + 2, 8);
  return n.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

export function formatPct(n: number): string {
  if (isNaN(n)) return '-';
  const sign = n >= 0 ? '+' : '';
  return sign + n.toFixed(2) + '%';
}

export function shortenAddress(addr: string, chars = 4): string {
  if (!addr) return '';
  return addr.slice(0, chars + 2) + '...' + addr.slice(-chars);
}

export function formatTimeAgo(date: string | Date): string {
  const diff = Date.now() - new Date(date).getTime();
  if (diff < 60000) return 'just now';
  if (diff < 3600000) return Math.floor(diff / 60000) + 'm ago';
  if (diff < 86400000) return Math.floor(diff / 3600000) + 'h ago';
  return Math.floor(diff / 86400000) + 'd ago';
}

export const MARKETS = [
  { id: 1, symbol: 'MRSN/USD', base: 'MRSN', quote: 'USD' },
  { id: 2, symbol: 'BTC/USD', base: 'BTC', quote: 'USD' },
  { id: 3, symbol: 'ETH/USD', base: 'ETH', quote: 'USD' },
  { id: 4, symbol: 'SOL/USD', base: 'SOL', quote: 'USD' },
  { id: 5, symbol: 'ARB/USD', base: 'ARB', quote: 'USD' },
];
