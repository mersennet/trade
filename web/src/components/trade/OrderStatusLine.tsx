'use client';
import { useCallback, useEffect, useReducer, useRef } from 'react';
import { cn } from '@/lib/utils';
import { explorerTx, getDefaultChain, MERSENNET_ORDERS_PRECOMPILE } from '@/lib/chain';
import { getPriceScale } from '@/lib/priceScale';
import { decodeRevertString, revertReasonOf, type SentOrderTx } from '@/lib/orderSigning';
import {
  CLEAR_AFTER_MS, RECEIPT_WAIT_MS, describeOrderStatus, isSettled, outcomeFromEvents, reduceOrderStatus,
  type DomainEvent, type OrderEvent, type OrderStatus, type Outcome, type SigningPath, type Tone,
} from './orderStatus';

/**
 * An order's life in blocks, in the order form. After a submit three rows
 * fill in as they happen: Sent (the hash, linked to the explorer), In block
 * (the block and how long it took), and what the order did (filled, resting,
 * partly filled, not filled, or why it was refused).
 *
 * The rows and their wording come from orderStatus.ts (a state machine with no
 * React in it). `useOrderStatus` feeds it: the form tells it when an order is
 * submitted, sent and mined or failed; the hook itself asks the public RPC for
 * the receipt (so the time shown is the chain's, not a 4 s polling interval)
 * and reads the block's order events for the outcome. It only watches: the
 * submit never waits for it.
 */

/** How often the receipt is asked for. A block every 2 s: at most ~7 calls per order. */
const RECEIPT_POLL_MS = 300;
const RPC_TIMEOUT_MS = 5000;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * The clock of the line, ms: every `at` (the click, sent, the receipt) is read
 * from it. Monotonic, so the seconds shown cannot be bent by a wall-clock
 * correction between the click and the block.
 */
export const orderClock = (): number => performance.now();

/** Raw JSON-RPC against the public node. Throws with the node's message on an RPC error. */
async function rpc<T>(method: string, params: unknown[]): Promise<T> {
  const res = await fetch(getDefaultChain().rpcUrls[0], {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    signal: AbortSignal.timeout(RPC_TIMEOUT_MS),
  });
  const json = await res.json();
  if (json.error) throw new Error(json.error.message || 'rpc error');
  return json.result as T;
}

interface RpcReceipt { status?: string; blockNumber?: string | null }
interface RpcBlock { domainEvents?: DomainEvent[] }
interface RpcTx { from?: string; to?: string; input?: string }

/** The node's reason for a reverted transaction: the same call replayed against the block before it. */
async function revertReason(hash: string, block: number): Promise<string | null> {
  try {
    const tx = await rpc<RpcTx | null>('eth_getTransactionByHash', [hash]);
    if (!tx?.from || !tx.input) return null;
    const call = { from: tx.from, to: tx.to || MERSENNET_ORDERS_PRECOMPILE, data: tx.input, gas: '0x493e0' };
    try {
      const out = await rpc<string>('eth_call', [call, '0x' + Math.max(0, block - 1).toString(16)]);
      return typeof out === 'string' ? decodeRevertString(out) : null;
    } catch (e) {
      return revertReasonOf((e as Error).message || '');
    }
  } catch {
    return null;
  }
}

/**
 * What an order did, read from the order events of its block. Null when the
 * block or the order's event cannot be read (three tries, 400 ms apart: the
 * block is served as soon as its receipt is). Also used after a position close,
 * to name the price it filled at.
 */
export async function readOrderOutcome(
  block: number,
  order: { owner: string; marketId: number; isBuy: boolean; price: string; size: string },
  stopped: () => boolean = () => false,
): Promise<Outcome | null> {
  const priceScale = await getPriceScale(order.marketId).catch(() => 1);
  for (let i = 0; i < 3 && !stopped(); i++) {
    if (i > 0) await sleep(400);
    try {
      const b = await rpc<RpcBlock | null>('eth_getBlockByNumber', ['0x' + block.toString(16), false]);
      const outcome = outcomeFromEvents(b?.domainEvents, { ...order, priceScale });
      if (outcome) return outcome;
    } catch { /* try again */ }
  }
  return null;
}

/** What the form tells the line about one order. */
export interface OrderTracker {
  /** The chain accepted the transaction (placeOrderOnChain's `onSent`). */
  sent: (tx: SentOrderTx) => void;
  /** The submit came back with its own receipt. */
  mined: (result: { txHash: string; price: string; size: string; blockNumber?: number | null }) => void;
  /** The submit threw. */
  failed: (message: string) => void;
}

export interface OrderIntent {
  path: SigningPath;
  /** The account the order is for: the connected wallet, also when a one-click key signs. */
  owner: string;
  marketId: number;
  /** "BTC" */
  base: string;
  isBuy: boolean;
  /** Time of the click, from `orderClock()`. */
  at: number;
}

export function useOrderStatus(): { status: OrderStatus | null; begin: (o: OrderIntent) => OrderTracker; clear: () => void } {
  const [status, dispatch] = useReducer(reduceOrderStatus, null);
  const seq = useRef(0);
  /** Stops the watch of the order on the line (a new order, a clear, or the form going away). */
  const stopWatch = useRef<(() => void) | null>(null);
  useEffect(() => () => { stopWatch.current?.(); }, []);

  const begin = useCallback((o: OrderIntent): OrderTracker => {
    stopWatch.current?.();
    const id = ++seq.current;
    let stopped = false;
    let receiptSeen = false;
    stopWatch.current = () => { stopped = true; };
    const emit = (ev: OrderEvent) => { if (!stopped) dispatch(ev); };
    emit({ type: 'submit', id, path: o.path, base: o.base, at: o.at });

    /** The receipt is known (from the poll below or from the submit itself): show it, then read what the order did. */
    const onReceipt = async (hash: string, ok: boolean, block: number | null, order: { price: string; size: string }) => {
      if (receiptSeen || stopped) return;
      receiptSeen = true;
      emit({ type: 'receipt', id, status: ok ? 'success' : 'reverted', block, at: orderClock(), hash });
      if (!ok) {
        const reason = block != null ? await revertReason(hash, block) : null;
        if (reason) emit({ type: 'outcome', id, outcome: { kind: 'reverted', reason } });
        return;
      }
      const outcome = block != null
        ? await readOrderOutcome(block, { owner: o.owner, marketId: o.marketId, isBuy: o.isBuy, price: order.price, size: order.size }, () => stopped)
        : null;
      emit({ type: 'outcome', id, outcome: outcome || { kind: 'confirmed' } });
    };

    const pollReceipt = async (tx: SentOrderTx) => {
      const deadline = orderClock() + RECEIPT_WAIT_MS;
      while (!stopped && !receiptSeen && orderClock() < deadline) {
        await sleep(RECEIPT_POLL_MS);
        if (stopped || receiptSeen) return;
        try {
          const r = await rpc<RpcReceipt | null>('eth_getTransactionReceipt', [tx.txHash]);
          if (r && r.blockNumber) {
            void onReceipt(tx.txHash, r.status !== '0x0', parseInt(r.blockNumber, 16), tx);
            return;
          }
        } catch { /* the next poll asks again */ }
      }
      if (!stopped && !receiptSeen) emit({ type: 'timeout', id });
    };

    return {
      sent: (tx) => {
        emit({ type: 'sent', id, hash: tx.txHash, at: orderClock() });
        void pollReceipt(tx);
      },
      // The submit's own receipt: normally the poll above saw it first and this does nothing.
      mined: (result) => { void onReceipt(result.txHash, true, result.blockNumber ?? null, result); },
      failed: (message) => emit({ type: 'failed', id, message }),
    };
  }, []);

  const clear = useCallback(() => {
    stopWatch.current?.();
    stopWatch.current = null;
    dispatch({ type: 'clear' });
  }, []);

  // A finished line goes away by itself.
  useEffect(() => {
    if (!isSettled(status)) return;
    const t = setTimeout(clear, CLEAR_AFTER_MS);
    return () => clearTimeout(t);
  }, [status, clear]);

  return { status, begin, clear };
}

const DOT: Record<Tone, string> = {
  ok: 'bg-green',
  pending: 'bg-dim animate-pulse',
  idle: 'border border-dim/60',
  warn: 'bg-yellow',
  bad: 'bg-red',
};
const TEXT: Record<Tone, string> = {
  ok: 'text-foreground',
  pending: 'text-muted',
  idle: 'text-dim',
  warn: 'text-yellow',
  bad: 'text-red',
};

/** Words in the text face, numbers in the mono face. */
function Words({ text }: { text: string }) {
  const parts = text.split(/(\d[\d,.]*\d|\d)/);
  return <>{parts.map((p, i) => (i % 2 ? <span key={i} className="font-mono">{p}</span> : p))}</>;
}

export default function OrderStatusLine({ status, className }: { status: OrderStatus | null; className?: string }) {
  if (!status) return null;
  const rows = describeOrderStatus(status);
  const txUrl = status.hash ? explorerTx(status.hash) : null;
  return (
    <div
      data-order-status
      data-step={status.step}
      role="status"
      aria-live="polite"
      className={cn('space-y-1 text-xs', className)}
    >
      {rows.map((r) => (
        <div key={r.key} data-status-row={r.key} data-tone={r.tone} className="flex items-start gap-2">
          <span aria-hidden className={cn('mt-[0.45em] h-1.5 w-1.5 shrink-0 rounded-full', DOT[r.tone])} />
          <span className={cn('min-w-0 flex-1 break-words', TEXT[r.tone])}><Words text={r.text} /></span>
          {r.detail && (r.key === 'sent' && txUrl ? (
            <a
              href={txUrl} target="_blank" rel="noopener" data-status-tx
              title="Open the transaction in the explorer"
              className="shrink-0 font-mono text-primary hover:underline"
            >{r.detail}</a>
          ) : (
            <span className="shrink-0 font-mono text-muted" title={r.detailTitle}>{r.detail}</span>
          ))}
        </div>
      ))}
    </div>
  );
}
