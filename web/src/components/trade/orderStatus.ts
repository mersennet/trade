/**
 * An order's life in blocks: the state behind the status line of the order
 * form (OrderStatusLine.tsx).
 *
 * After a submit the line shows three steps that fill in as they happen:
 *   1. Sent       the chain accepted the transaction (its hash is known)
 *   2. In block   the receipt arrived: the block and how long that took
 *   3. Outcome    what the block says the order did: filled, resting on the
 *                 book, partly filled, not filled, or refused (reverted)
 *
 * This file is the state machine and its wording, nothing else: no React, no
 * network, no imports. The line's hook feeds it events (submit, sent, receipt,
 * outcome, timeout, failed, clear); test/orderStatus.test.mjs feeds it the
 * same events by hand. Run: node --test test/orderStatus.test.mjs (in web/).
 */

/** How the order was signed. */
export type SigningPath = 'wallet' | 'oneClick';

/** What the block says happened to the order. */
export type Outcome =
  /** Filled in full. `avgPrice` in USD, null when the block's fills could not be priced. */
  | { kind: 'filled'; filled: number; avgPrice: number | null }
  /** Nothing filled; the whole order rests on the book. */
  | { kind: 'resting' }
  /** Part filled. `resting`: the remainder is on the book (false: it was cancelled, IOC). */
  | { kind: 'partial'; filled: number; size: number; avgPrice: number | null; resting: boolean }
  /** An order that never rests (market, IOC, FOK) and matched nothing. */
  | { kind: 'unfilled' }
  /** In a block, but the block's order events could not be read. */
  | { kind: 'confirmed' }
  /** The transaction is in a block and reverted. `reason`: the node's own words, or null. */
  | { kind: 'reverted'; reason: string | null };

export type Step = 'sending' | 'sent' | 'inBlock' | 'done' | 'timeout' | 'notSent';

export interface OrderStatus {
  /** One number per submit: events that carry another id belong to an older order and are ignored. */
  id: number;
  path: SigningPath;
  /** The base asset's symbol for the wording ("BTC"). */
  base: string;
  /** Time of the click, ms, on the line's clock (every `at` of an event is read from the same clock). */
  startedAt: number;
  step: Step;
  hash: string | null;
  sentAt: number | null;
  block: number | null;
  /**
   * From the click to the block, ms. With a one-click key that is the chain's
   * own time. With a wallet signature it includes the time spent in the
   * wallet's window (the row's tooltip says so): the form cannot see when the
   * wallet handed the transaction over, and with some nodes it learns the
   * hash only once the block is there, so any later starting point would
   * show less time than really passed.
   */
  confirmMs: number | null;
  outcome: Outcome | null;
  /** Why nothing was sent (step notSent). */
  message: string | null;
}

export type OrderEvent =
  | { type: 'submit'; id: number; path: SigningPath; base: string; at: number }
  | { type: 'sent'; id: number; hash: string; at: number }
  /** `block` null: the receipt is known to exist but its block is not (never the case for the line's own poll). */
  | { type: 'receipt'; id: number; status: 'success' | 'reverted'; block: number | null; at: number; hash?: string }
  | { type: 'outcome'; id: number; outcome: Outcome }
  /** No receipt within the wait (20 s). */
  | { type: 'timeout'; id: number }
  /** The submit threw. Before `sent`: nothing went out. After it, the chain decides (the receipt), not the error. */
  | { type: 'failed'; id: number; message: string }
  | { type: 'clear' };

/** How long the line waits for a receipt before it says so. */
export const RECEIPT_WAIT_MS = 20_000;
/** How long a finished line stays. */
export const CLEAR_AFTER_MS = 30_000;

/** True once nothing more will happen to the line. */
export function isSettled(s: OrderStatus | null): boolean {
  return !!s && (s.step === 'done' || s.step === 'timeout' || s.step === 'notSent');
}

export function reduceOrderStatus(state: OrderStatus | null, ev: OrderEvent): OrderStatus | null {
  if (ev.type === 'clear') return null;
  if (ev.type === 'submit') {
    return {
      id: ev.id, path: ev.path, base: ev.base, startedAt: ev.at, step: 'sending',
      hash: null, sentAt: null, block: null, confirmMs: null, outcome: null, message: null,
    };
  }
  // Everything else belongs to the order on the line; an older order's late events are dropped.
  if (!state || ev.id !== state.id) return state;
  switch (ev.type) {
    case 'sent':
      if (state.step !== 'sending') return state;
      return { ...state, step: 'sent', hash: ev.hash, sentAt: ev.at };
    case 'receipt': {
      // From "sent", from a wait that had given up (the block came late), or straight
      // from "sending" when the hash was never announced.
      if (state.step !== 'sent' && state.step !== 'timeout' && state.step !== 'sending') return state;
      const next: OrderStatus = {
        ...state,
        hash: state.hash ?? ev.hash ?? null,
        sentAt: state.sentAt ?? ev.at,
        block: ev.block,
        confirmMs: Math.max(0, ev.at - state.startedAt),
        step: 'inBlock',
      };
      // A reverted transaction has its outcome at once; the reason may follow.
      return ev.status === 'reverted' ? { ...next, step: 'done', outcome: { kind: 'reverted', reason: null } } : next;
    }
    case 'outcome':
      if (state.step === 'inBlock') return { ...state, step: 'done', outcome: ev.outcome };
      // The reason of a revert arrives after the receipt.
      if (state.step === 'done' && state.outcome?.kind === 'reverted' && ev.outcome.kind === 'reverted') {
        return { ...state, outcome: ev.outcome };
      }
      return state;
    case 'timeout':
      return state.step === 'sent' ? { ...state, step: 'timeout' } : state;
    case 'failed':
      return state.step === 'sending' ? { ...state, step: 'notSent', message: ev.message } : state;
    default:
      return state;
  }
}

// ---------------------------------------------------------------------------
// The outcome, from the block
// ---------------------------------------------------------------------------

/** One entry of a block's `domainEvents` (eth_getBlockByNumber on a Mersennet node). */
export interface DomainEvent { domain?: string; kind?: string; data?: Record<string, unknown> | null }

/** The order as it was sent: chain units, as placeOrderOnChain encodes them. */
export interface SentOrder {
  /** The account the order belongs to (the connected wallet, also when a one-click key signed). */
  owner: string;
  marketId: number;
  isBuy: boolean;
  /** Chain price: USD price times the market's price scale. */
  price: string;
  /** Size in units of the base asset (whole lots). */
  size: string;
  /** The market's price scale, to turn fill prices back into USD. */
  priceScale: number;
}

function big(v: unknown): bigint | null {
  try {
    if (typeof v === 'bigint') return v;
    if (typeof v === 'number' && Number.isSafeInteger(v)) return BigInt(v);
    if (typeof v === 'string' && /^(0x[0-9a-fA-F]+|[0-9]+)$/.test(v)) return BigInt(v);
  } catch { /* not a number */ }
  return null;
}

const isOrders = (ev: DomainEvent) => String(ev.domain || '').toLowerCase() === 'mersennet_orders';
const kindOf = (ev: DomainEvent) => String(ev.kind || '').toLowerCase();

/**
 * What the block's events say the order did, or null when the block has no
 * order event for it. The node writes one `order_submitted` event per order
 * (owner, market, side, price, size, filled, remaining, tif), followed by one
 * `trade` event per fill of that order.
 */
export function outcomeFromEvents(events: DomainEvent[] | null | undefined, order: SentOrder): Outcome | null {
  const list = Array.isArray(events) ? events : [];
  const owner = order.owner.toLowerCase();
  const size = big(order.size);
  const price = big(order.price);
  const side = order.isBuy ? 'buy' : 'sell';
  const isMine = (ev: DomainEvent, withPrice: boolean) => {
    if (!isOrders(ev) || kindOf(ev) !== 'order_submitted') return false;
    const d = ev.data || {};
    return String(d.owner || '').toLowerCase() === owner
      && big(d.market_id ?? d.marketId) === BigInt(order.marketId)
      && String(d.side || '').toLowerCase() === side
      && big(d.size) === size
      && (!withPrice || big(d.price) === price);
  };
  let at = list.findIndex((ev) => isMine(ev, true));
  if (at < 0) at = list.findIndex((ev) => isMine(ev, false));
  if (at < 0) return null;
  const d = list[at].data || {};
  const filled = big(d.filled) ?? 0n;
  const remaining = big(d.remaining) ?? 0n;
  const rests = String(d.tif || 'gtc').toLowerCase() === 'gtc';

  // The fills of this order: the trade events right after it, taken by this account.
  let fillSize = 0n;
  let fillNotional = 0n;
  for (let i = at + 1; i < list.length; i++) {
    const ev = list[i];
    if (!isOrders(ev) || kindOf(ev) !== 'trade') break;
    const t = ev.data || {};
    if (String(t.taker || '').toLowerCase() !== owner || big(t.market_id ?? t.marketId) !== BigInt(order.marketId)) break;
    const s = big(t.size);
    const p = big(t.price);
    if (s === null || p === null) break;
    fillSize += s;
    fillNotional += s * p;
  }
  const scale = order.priceScale > 0 ? order.priceScale : 1;
  const avgPrice = fillSize > 0n && fillSize === filled ? Number(fillNotional) / Number(fillSize) / scale : null;

  if (filled > 0n && remaining === 0n) return { kind: 'filled', filled: Number(filled), avgPrice };
  if (filled > 0n) return { kind: 'partial', filled: Number(filled), size: Number(filled + remaining), avgPrice, resting: rests };
  return rests ? { kind: 'resting' } : { kind: 'unfilled' };
}

// ---------------------------------------------------------------------------
// Wording
// ---------------------------------------------------------------------------

/** "0x3af0...4f5c" */
export function shortHash(hash: string): string {
  return hash.length > 12 ? `${hash.slice(0, 6)}...${hash.slice(-4)}` : hash;
}

/** "1.8 s" */
export function formatSeconds(ms: number): string {
  return `${(Math.max(0, ms) / 1000).toFixed(1)} s`;
}

/** "4,962,201" */
export function formatBlock(n: number): string {
  return n.toLocaleString('en-US');
}

/** A USD price without padding zeros: 47,410 / 1,465.5 / 59.06 / 0.1002 */
export function formatFillPrice(n: number): string {
  const digits = n >= 1000 ? 2 : n >= 1 ? 4 : 6;
  return n.toLocaleString('en-US', { maximumFractionDigits: digits });
}

const formatSize = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: 4 });

/**
 * A revert reason in plain words. The node gives short lower-case phrases
 * ("insufficient collateral for initial margin"); the ones seen on the
 * testnet get a sentence of their own, any other is shown as the node said it.
 */
export function plainRevertReason(reason: string | null | undefined): string {
  const r = String(reason || '').trim().replace(/[\u2013\u2014]/g, '-');
  if (!r) return 'The order book refused this order. Nothing was placed.';
  if (/insufficient collateral|insufficient margin/i.test(r)) return 'Not enough collateral for this order. Nothing was placed.';
  if (/post-only/i.test(r)) return 'Post only: this price would cross the book. Nothing was placed.';
  if (/away from the market's last trade/i.test(r)) return 'The price is too far from the last trade. Nothing was placed.';
  if (/unknown market/i.test(r)) return 'This market is not listed on the chain. Nothing was placed.';
  if (/halt|paused/i.test(r)) return 'The market is halted. Nothing was placed.';
  const sentence = r.charAt(0).toUpperCase() + r.slice(1).replace(/[.\s]+$/, '');
  return `Refused: ${sentence}. Nothing was placed.`;
}

/** Why nothing was sent, in plain words. */
export function plainNotSentReason(message: string | null | undefined): string {
  const m = String(message || '').trim().replace(/[\u2013\u2014]/g, '-');
  if (!m) return 'The order was not sent.';
  if (/user (rejected|denied)|rejected the request|ACTION_REJECTED/i.test(m)) return 'You declined the signature in your wallet.';
  if (/insufficient funds|insufficient balance for gas/i.test(m)) return 'Not enough MRSN for the network fee.';
  return m;
}

export type Tone = 'pending' | 'ok' | 'warn' | 'bad' | 'idle';

export interface StepView {
  key: 'sent' | 'block' | 'outcome';
  tone: Tone;
  /** Words. */
  text: string;
  /** A number shown beside the words in the mono face (hash, seconds). */
  detail?: string;
  /** What `detail` is, for a tooltip. */
  detailTitle?: string;
}

export function outcomeText(o: Outcome, base: string): { tone: Tone; text: string } {
  switch (o.kind) {
    case 'filled':
      return { tone: 'ok', text: `Filled ${formatSize(o.filled)} ${base}${o.avgPrice ? ` at ${formatFillPrice(o.avgPrice)}` : ''}` };
    case 'resting':
      return { tone: 'ok', text: 'Resting on the book' };
    case 'partial':
      return {
        tone: 'ok',
        text: `Partly filled: ${formatSize(o.filled)} of ${formatSize(o.size)} ${base}${o.avgPrice ? ` at ${formatFillPrice(o.avgPrice)}` : ''}. ${o.resting ? 'The rest is on the book.' : 'The rest was cancelled.'}`,
      };
    case 'unfilled':
      return { tone: 'warn', text: 'Not filled. Nothing on the book at this price.' };
    case 'confirmed':
      return { tone: 'ok', text: 'Confirmed. See Orders and Positions for the result.' };
    case 'reverted':
      return { tone: 'bad', text: plainRevertReason(o.reason) };
  }
}

/** The three rows of the line for a state. Rows that have nothing to say yet are `idle`. */
export function describeOrderStatus(s: OrderStatus): StepView[] {
  if (s.step === 'notSent') {
    return [{ key: 'sent', tone: 'bad', text: `Not sent. ${plainNotSentReason(s.message)}` }];
  }
  const sent: StepView = s.step === 'sending'
    ? { key: 'sent', tone: 'pending', text: s.path === 'wallet' ? 'Waiting for your wallet' : 'Sending' }
    : { key: 'sent', tone: 'ok', text: 'Sent', detail: s.hash ? shortHash(s.hash) : undefined, detailTitle: 'Transaction hash' };

  let block: StepView;
  if (s.step === 'sending') block = { key: 'block', tone: 'idle', text: 'In a block' };
  else if (s.step === 'sent') block = { key: 'block', tone: 'pending', text: 'Waiting for a block' };
  else if (s.step === 'timeout') block = { key: 'block', tone: 'warn', text: `No block after ${Math.round(RECEIPT_WAIT_MS / 1000)} s. Check the transaction.` };
  else {
    block = {
      key: 'block', tone: 'ok',
      text: s.block != null ? `In block ${formatBlock(s.block)}` : 'In a block',
      detail: s.confirmMs != null ? formatSeconds(s.confirmMs) : undefined,
      detailTitle: s.path === 'oneClick' ? 'From your click to the block' : 'From your click to the block, with the time in your wallet',
    };
  }

  let outcome: StepView;
  if (s.step === 'done' && s.outcome) outcome = { key: 'outcome', ...outcomeText(s.outcome, s.base) };
  else if (s.step === 'inBlock') outcome = { key: 'outcome', tone: 'pending', text: 'Reading the result' };
  else outcome = { key: 'outcome', tone: 'idle', text: 'Result' };

  return [sent, block, outcome];
}
