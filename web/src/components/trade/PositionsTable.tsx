'use client';
import { walletErrorText } from '@/lib/walletErrorText';
import { knownScale } from '@/lib/priceScale';
import { Fragment, useEffect, useRef, useState } from 'react';
import { useStore } from '@/stores/useStore';
import { useWallet } from '@/hooks/useWallet';
import { api, type Trade, type Order } from '@/lib/api';
import { formatPrice, formatNumber, cn, formatSize } from '@/lib/utils';
import { useToast } from '@/components/shared/Toast';
import EmptyState, { SkeletonRows } from '@/components/shared/EmptyState';
import { closeResult, SHARE_MIN_PNL } from './closeResult';
import { playSound } from '@/lib/sounds';
import { startPoll } from '@/lib/poll';
import { useStore as useAppStore } from '@/stores/useStore';
import { pruneClosedBrackets } from '@/hooks/useBrackets';
import { AGENT_GAS_TOPUP_MRSN } from '@/lib/agent';

type Tab = 'positions' | 'orders' | 'trades' | 'history';

/**
 * `folded` / `onFoldChange` (the desktop trade screen passes them): the tab bar
 * gets a control that folds the panel down to that bar, and in a panel wide
 * enough each position takes one line instead of two.
 */
export default function PositionsTable({ folded = false, onFoldChange }: { folded?: boolean; onFoldChange?: (folded: boolean) => void } = {}) {
  const { market, positions, orders, setPositions, setOrders, tickers, pendingOrders, removePendingOrder } = useStore();
  const { address, isConnected, provider } = useWallet();
  const { toast } = useToast();
  const [tab, setTab] = useState<Tab>('positions');
  const [trades, setTrades] = useState<Trade[]>([]);
  const [orderHistory, setOrderHistory] = useState<Order[]>([]);
  const [hideOtherSymbols, setHideOtherSymbols] = useState(false);
  const [cancellingId, setCancellingId] = useState<number | null>(null);
  // Skeleton only while a connected wallet's first fetch is in flight; a
  // visitor without a wallet used to see placeholder bars forever.
  const [loading, setLoading] = useState(isConnected);
  // Inline TP/SL editor state. Brackets are CLIENT-SIDE (local store) and
  // executed by the useBrackets watcher while the session is open — the chain
  // has no server-side auto-execution since the auth hardening.
  const [tpslEditFor, setTpslEditFor] = useState<number | null>(null);
  const [tpInput, setTpInput] = useState('');
  const [slInput, setSlInput] = useState('');
  const [tpslSaving, setTpslSaving] = useState(false);
  const brackets = useStore((s) => s.brackets);
  const conditionals = useStore((s) => s.conditionals);
  const removeConditional = useStore((s) => s.removeConditional);
  const setBracket = useStore((s) => s.setBracket);
  const removeBracket = useStore((s) => s.removeBracket);
  const oneClickOn = useStore((s) => s.oneClickEnabled && !!s.sessionKey);
  const closeSigner = oneClickOn ? 'signed by your one-click key, no wallet popup' : 'confirm in your wallet; turn on one-click trading in Settings to skip the popup';

  // Share after a good close. A closing order that was signed and mined is
  // watched until the position is seen smaller or gone; if the part that
  // closed was in profit, one line offers the share card. The figure is what
  // the closing order made: its fill price (read from its block) against the
  // entry, for the size closed (closeResult.ts). Only when the fill cannot be
  // read is it the PnL last shown, scaled to the part closed.
  // A loss, a refusal in the wallet or an order that did not fill: no line.
  type CardFacts = { symbol: string; isLong: boolean; leverage?: number; entry: number; mark: number; pnl: number };
  const [watchedCloses, setWatchedCloses] = useState<(CardFacts & { marketId: number; sizeBefore: number; id: number; fill: { price: number; size: number } | null })[]>([]);
  const [closedWin, setClosedWin] = useState<CardFacts | null>(null);
  const [seenPositions, setSeenPositions] = useState(positions);
  if (seenPositions !== positions) {
    setSeenPositions(positions);
    if (watchedCloses.length > 0) {
      const still: typeof watchedCloses = [];
      let win: CardFacts | null = null;
      for (const w of watchedCloses) {
        const now = positions.find((p) => p.marketId === w.marketId);
        const sizeNow = now ? Math.abs(Number(now.size)) : 0;
        if (now && sizeNow >= w.sizeBefore) {
          // Not filled yet: keep the freshest figures.
          still.push({ ...w, pnl: now.unrealizedPnl ?? w.pnl, mark: now.markPrice || w.mark });
          continue;
        }
        const made = closeResult(w, sizeNow);
        if (made && made.pnl >= SHARE_MIN_PNL) win = { symbol: w.symbol, isLong: w.isLong, leverage: w.leverage, entry: w.entry, mark: made.exit, pnl: made.pnl };
      }
      setWatchedCloses(still);
      if (win) setClosedWin(win);
    }
  }
  // The offer does not outstay its moment.
  useEffect(() => {
    if (!closedWin) return;
    const t = setTimeout(() => setClosedWin(null), 120_000);
    return () => clearTimeout(t);
  }, [closedWin]);

  // The wallet's referral link, if it has one: any of its builder codes as
  // ?ref= (the referrals page reads it the same way). Asked for once per
  // wallet, when a card is first made.
  const referral = useRef<{ address: string; url: string | null } | null>(null);
  const myReferralUrl = async (): Promise<string | null> => {
    if (!address) return null;
    if (referral.current?.address === address) return referral.current.url;
    try {
      const code = (await api.getBuilderCodesByOwner(address)).codes?.[0]?.code;
      const url = code ? `https://trade.mersennet.com/?ref=${encodeURIComponent(code)}` : null;
      referral.current = { address, url };
      return url;
    } catch {
      return null; // not remembered: the next card asks again
    }
  };
  // Branded PnL card (PNG download): every shared screenshot carries Mersennet
  // branding, and the sharer's referral link when they have one.
  const shareCard = async (c: CardFacts) => {
    const referralUrl = await myReferralUrl();
    try {
      const { downloadShareCard } = await import('@/lib/shareCard');
      const pnlPct = c.entry > 0 ? ((c.mark - c.entry) / c.entry) * 100 * (c.isLong ? 1 : -1) * (c.leverage || 1) : 0;
      await downloadShareCard({
        symbol: c.symbol,
        isLong: c.isLong,
        leverage: c.leverage,
        entryPrice: c.entry,
        markPrice: c.mark,
        pnl: c.pnl,
        pnlPct,
        referralUrl: referralUrl ?? undefined,
      });
      toast('Share card downloaded', 'success');
    } catch {
      // Fallback: plain text to clipboard.
      const pnlText = Math.abs(c.pnl) < 0.005 ? '0.00' : `${c.pnl > 0 ? '+' : ''}${formatNumber(c.pnl, 2)}`;
      const text = `${c.isLong ? 'Long' : 'Short'} ${c.symbol} | Entry: $${formatPrice(c.entry)} | PnL: ${pnlText} | Mersennet Trade${referralUrl ? ` | ${referralUrl}` : ''}`;
      navigator.clipboard.writeText(text);
      toast('Trade copied to clipboard', 'info');
    }
  };

  // Reset the loading skeleton when the wallet disconnects (render-time
  // adjust, not an effect setState).
  const [prevConnected, setPrevConnected] = useState(isConnected);
  if (prevConnected !== isConnected) {
    setPrevConnected(isConnected);
    if (!isConnected) setLoading(false);
  }

  useEffect(() => {
    if (!isConnected || !address) return;
    // Answers for a previous account that land after a wallet switch are dropped.
    let alive = true;
    const fetchData = async () => {
      try {
        const [posRes, ordRes] = await Promise.all([
          api.getPositions(address),
          api.getOrders(address),
        ]);
        if (!alive) return;
        setPositions(posRes.positions || [], address);
        setOrders(ordRes.orders || []);
      } catch (e) {
        console.error('[positions] fetch error:', e);
      } finally {
        if (alive) setLoading(false);
      }
    };
    fetchData();
    const stopPoll = startPoll(fetchData, 5000);
    return () => { alive = false; stopPoll(); };
  }, [address, isConnected, setPositions, setOrders]);

  useEffect(() => {
    api.getTrades(market.id, 30).then((r) => setTrades(r.trades || [])).catch((e) => console.error('[trades] fetch error:', e));
  }, [market.id]);

  const [prevAddress, setPrevAddress] = useState(address);
  if (prevAddress !== address) {
    setPrevAddress(address);
    setOrderHistory([]);
    // Another wallet's positions list says nothing about this wallet's closes.
    setWatchedCloses([]);
    setClosedWin(null);
  }
  useEffect(() => {
    if (!address) return;
    let alive = true;
    api.getOrderHistory(address, 50).then((r) => { if (alive) setOrderHistory(r.orders || []); }).catch(() => {});
    return () => { alive = false; };
  }, [address]);

  const handleCancel = async (orderId: number) => {
    setCancellingId(orderId);
    try {
      // Cancels are wallet-signed txs to the CLOB precompile; the chain
      // enforces that the signer owns the order (no server-side owner trust).
      const { cancelOrderOnChain } = await import('@/lib/orderSigning');
      await cancelOrderOnChain(provider, orderId);
      toast('Order cancelled', 'success');
      if (useAppStore.getState().soundEnabled) playSound('cancel');
      if (address) {
        const res = await api.getOrders(address);
        setOrders(res.orders);
      }
    } catch (e) {
      toast(`Cancel failed: ${(e as Error).message}`, 'error');
    } finally {
      setCancellingId(null);
    }
  };

  // The position's bracket = the local store entry for this wallet+market.
  const bracketFor = (marketId: number) =>
    address ? brackets.find((b) => b.owner.toLowerCase() === address.toLowerCase() && b.marketId === marketId) : undefined;

  const handleSetTpsl = async (pos: { marketId: number; symbol: string; size: number | string }) => {
    if (!address) return;
    const size = Math.abs(Number(pos.size));
    const isLong = Number(pos.size) > 0;
    const tp = parseFloat(tpInput);
    const sl = parseFloat(slInput);
    if (!tp && !sl) { toast('Enter a TP or SL price', 'error'); return; }
    setTpslSaving(true);
    try {
      const mark = tickers[pos.marketId]?.markPrice || 0;
      if (mark > 0) {
        // Sanity-check trigger sides so a typo doesn't arm an instant-firing
        // bracket. Long TP is above mark, SL below; short is the mirror.
        if (tp && (isLong ? tp < mark : tp > mark)) {
          toast(`TP ${tp} is on the wrong side of mark (${formatPrice(mark)}) for a ${isLong ? 'long' : 'short'}`, 'error');
          return;
        }
        if (sl && (isLong ? sl > mark : sl < mark)) {
          toast(`SL ${sl} is on the wrong side of mark (${formatPrice(mark)}) for a ${isLong ? 'long' : 'short'}`, 'error');
          return;
        }
      }
      setBracket({
        id: `${address.toLowerCase()}-${pos.marketId}`,
        owner: address,
        marketId: pos.marketId,
        isLong,
        size: String(size),
        tp: tp ? String(tp) : null,
        sl: sl ? String(sl) : null,
        ts: Date.now(),
      });
      toast(`Bracket set on ${pos.symbol} (executes while this session is open)`, 'success');
      setTpslEditFor(null);
      setTpInput('');
      setSlInput('');
    } finally {
      setTpslSaving(false);
    }
  };

  const handleCancelAll = async () => {
    if (!address) return;
    try {
      // Each cancel is a wallet-signed tx (the chain checks ownership), so
      // cancel-all signs every open order in turn rather than asking the API
      // to cancel on the user's behalf.
      const { cancelOrderOnChain } = await import('@/lib/orderSigning');
      const open = (await api.getOrders(address)).orders || [];
      if (open.length === 0) { toast('No open orders', 'info'); return; }
      let ok = 0;
      for (const o of open) {
        const oid = (o as { order_id?: number; id?: number }).order_id ?? (o as { id?: number }).id;
        if (oid == null) continue;
        try { await cancelOrderOnChain(provider, oid); ok++; } catch { /* skip failures */ }
      }
      toast(`Cancelled ${ok} of ${open.length} orders`, ok > 0 ? 'success' : 'error');
      if (ok > 0 && useAppStore.getState().soundEnabled) playSound('cancel');
      const res = await api.getOrders(address);
      setOrders(res.orders);
    } catch (e) {
      toast(`Cancel all failed: ${(e as Error).message}`, 'error');
    }
  };

  // Resolves to what happened, so "Close all" can stop asking once the wallet
  // owner says no: 'sent' (order signed and sent), 'rejected' (refused in the
  // wallet), 'failed' (anything else) or 'skipped' (nothing to send).
  const handleClosePosition = async (pos: typeof positions[0], fraction = 1, quietRefusal = false): Promise<'sent' | 'rejected' | 'failed' | 'skipped'> => {
    if (!address) return 'skipped';
    const fullSize = Math.abs(Number(pos.size));
    // Integer chain units: a fractional close rounds down and must leave at
    // least 1 unit behind (or close fully instead).
    const size = fraction >= 1 ? fullSize : Math.max(0, Math.floor(fullSize * fraction));
    if (size <= 0) { toast('Position too small to partially close', 'info'); return 'skipped'; }
    const side = Number(pos.size) > 0 ? 'Sell' : 'Buy';
    const mark = tickers[pos.marketId]?.markPrice || 0;
    const { oneClickEnabled, sessionKey } = useAppStore.getState();
    const useOneClick = oneClickEnabled && !!sessionKey;
    try {
      // Signed IOC order to the precompile closes the position (reduce-only is
      // implicit: an opposing IOC order nets the existing position down). Price
      // it *through* the live book by ≥1 tick, bounded by slippage — pricing off
      // mark ± slippage and rounding to an integer tick silently no-fills on
      // integer-tick markets, leaving the position open despite a success toast.
      const { placeOrderOnChain, marketableLimitPrice } = await import('@/lib/orderSigning');
      const priceForClose = await marketableLimitPrice(
        pos.marketId,
        side === 'Buy',
        useAppStore.getState().slippage || 1,
        mark,
      );
      const sent = await placeOrderOnChain(provider, {
        marketId: pos.marketId,
        isBuy: side === 'Buy',
        priceUsd: priceForClose,
        sizeBase: size.toString(),
        tif: 'Ioc',
        sessionKey: useOneClick ? sessionKey || undefined : undefined,
      });
      toast(fraction >= 1 ? `Closing ${pos.symbol} position` : `Closing ${Math.round(fraction * 100)}% of ${pos.symbol}`, 'success');
      if (useAppStore.getState().soundEnabled) playSound('fill');
      if (fraction >= 1) {
        for (const ms of [5_000, 14_000]) setTimeout(() => { void pruneClosedBrackets(address, pos.marketId); }, ms);
      }
      // Watch for the fill: a profit gets the share offer (see watchedCloses above).
      if (fullSize > 0) {
        const id = Date.now();
        const entry = Number(pos.entryPrice);
        // What the order filled at, from its block (the order is mined by now): the
        // offer then names the real result, not the figure at the mark price.
        let fill: { price: number; size: number } | null = null;
        if (sent.blockNumber != null) {
          const { readOrderOutcome } = await import('./OrderStatusLine');
          const o = await readOrderOutcome(sent.blockNumber, { owner: address, marketId: pos.marketId, isBuy: side === 'Buy', price: sent.price, size: sent.size }).catch(() => null);
          if (o && (o.kind === 'filled' || o.kind === 'partial') && o.avgPrice) fill = { price: o.avgPrice, size: o.filled };
        }
        setWatchedCloses((list) => [
          ...list.filter((w) => w.marketId !== pos.marketId),
          { id, marketId: pos.marketId, sizeBefore: fullSize, symbol: pos.symbol, isLong: Number(pos.size) > 0, leverage: pos.leverage, entry, mark: pos.markPrice || mark || entry, pnl: pos.unrealizedPnl || 0, fill },
        ]);
        // An order that never fills (the book moved away) is forgotten.
        setTimeout(() => setWatchedCloses((list) => list.filter((w) => w.id !== id)), 90_000);
      }
      return 'sent';
    } catch (e) {
      const raw = (e as Error).message || '';
      const msg = useOneClick && /insufficient funds|insufficient balance for gas/i.test(raw)
        ? `Your one-click agent key is out of gas. Top it up in Settings (${AGENT_GAS_TOPUP_MRSN} MRSN lasts thousands of orders).`
        : walletErrorText(e, { oneClick: useOneClick });
      // Declined in the wallet: one plain line, not the wallet library's dump
      // of the whole transaction.
      const code = (e as { code?: unknown }).code;
      if (code === 4001 || code === 'ACTION_REJECTED' || /user (rejected|denied)|rejected the request/i.test(raw)) {
        if (!quietRefusal) toast(`${pos.symbol} was not closed. You declined the request in your wallet.`, 'info');
        return 'rejected';
      }
      toast(`Close failed: ${msg}`, 'error');
      return 'failed';
    }
  };

  // Close all: one confirmation that lists the positions, then the same close
  // as the per-row button for each of them in turn (one signed order each).
  const [closeAllOpen, setCloseAllOpen] = useState(false);
  const [closingAll, setClosingAll] = useState(false);
  const closeAllCancelRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!closeAllOpen) return;
    closeAllCancelRef.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setCloseAllOpen(false); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [closeAllOpen]);

  const handleCloseAll = async (list: typeof positions) => {
    if (closingAll || list.length === 0) return;
    setClosingAll(true);
    let sent = 0;
    let refused = false;
    try {
      for (const p of list) {
        const r = await handleClosePosition(p, 1, true);
        if (r === 'sent') sent++;
        // Refused in the wallet: do not ask again for the rest.
        if (r === 'rejected') { refused = true; break; }
      }
    } finally {
      setClosingAll(false);
      setCloseAllOpen(false);
    }
    if (refused) toast(`Close all stopped: you declined a request in your wallet. ${sent} of ${list.length} closing orders sent.`, 'info');
    else if (sent < list.length) toast(`${sent} of ${list.length} closing orders sent.`, sent > 0 ? 'info' : 'error');
  };

  const filteredPositions = hideOtherSymbols
    ? positions.filter((p) => p.marketId === market.id)
    : positions;

  const filteredOrders = hideOtherSymbols
    ? orders.filter((o) => o.market_id === market.id)
    : orders;

  // Optimistic pending orders: show this wallet's just-submitted orders
  // instantly; drop each once the API's real order list catches up (matched by
  // market+side+price+size) or once it is stale beyond a block or two (filled,
  // failed, or replaced — the truthful-outcome toast covers those cases).
  useEffect(() => {
    if (!address || pendingOrders.length === 0) return;
    const realKeys = new Set(
      orders.map((o) => `${o.market_id}|${(o.side || '').toLowerCase()}|${Number(o.price)}|${Number(o.size)}`)
    );
    for (const p of pendingOrders) {
      const key = `${p.market_id}|${p.side}|${Number(p.price)}|${Number(p.size)}`;
      if (realKeys.has(key) || Date.now() - p.ts > 45_000) removePendingOrder(p.tempId);
    }
  }, [orders, pendingOrders, address, removePendingOrder]);

  const myConditionals = address
    ? conditionals.filter((c) => c.owner.toLowerCase() === address.toLowerCase())
    : [];
  const visiblePending = pendingOrders.filter(
    (p) => address && p.owner.toLowerCase() === address.toLowerCase() && (!hideOtherSymbols || p.market_id === market.id)
  );

  // ---- One position, as the table row and the phone card both show it ----
  const ROE_HINT = 'Unrealised PnL, and under it the PnL as a percentage of the margin this position uses (return on equity).';
  const MARGIN_HINT = 'Margin in use: the initial margin this position ties up at the mark price, in MRSN.';
  const NO_LIQ_HINT = 'Your balance covers this position at any price.';
  const rowOf = (p: typeof positions[0]) => {
    const size = Number(p.size);
    const entry = Number(p.entryPrice);
    const pnl = p.unrealizedPnl || 0;
    const margin = Number(p.margin) || 0;
    return {
      size, entry, pnl, margin,
      mark: p.markPrice || entry,
      liq: p.liquidationPrice || 0,
      // PnL over the margin in use; null when the margin is unknown.
      roe: margin > 0 ? (pnl / margin) * 100 : null,
    };
  };
  type Row = ReturnType<typeof rowOf>;
  // Sizes are whole chain units: "41", not "41.0000".
  const fmtSize = (size: number) => {
    const a = Math.abs(size);
    return Number.isInteger(a) ? a.toLocaleString('en-US') : formatNumber(a, 4);
  };
  const fmtPnl = (pnl: number) => (Math.abs(pnl) < 0.005 ? '0.00' : `${pnl > 0 ? '+' : ''}${formatNumber(pnl, 2)}`);
  const fmtRoe = (roe: number | null) => {
    if (roe == null) return '-';
    if (Math.abs(roe) < 0.005) return '0.00%';
    return `${roe > 0 ? '+' : ''}${Math.abs(roe) >= 1000 ? roe.toFixed(0) : roe.toFixed(2)}%`;
  };
  const sideTag = (size: number, leverage?: number | null) => (
    <>
      <span className={cn('font-medium', size > 0 ? 'text-green' : 'text-red')}>{size > 0 ? 'Long' : 'Short'}</span>
      {leverage ? (
        <span className="ml-1.5 text-dim cursor-help font-mono"
          title="Effective leverage: position value ÷ account equity. Every order in a market joins this one position; the leverage picked on the ticket only sizes each order.">
          {leverage}x
        </span>
      ) : null}
    </>
  );
  // No liquidation price: say why instead of a dash. The sentence is the
  // tooltip, and a tap shows it too (a phone has no hover).
  const noLiq = (cls: string) => (
    <button
      type="button"
      title={NO_LIQ_HINT}
      onClick={() => toast(NO_LIQ_HINT, 'info')}
      className={cn('inline-block text-dim font-[family-name:var(--font-sans)] font-normal underline decoration-dotted decoration-dim/50 underline-offset-2 cursor-help', cls)}
    >none at this size</button>
  );
  const tpslCell = (p: typeof positions[0], align: 'start' | 'end' = 'end') => {
    const br = bracketFor(p.marketId);
    if (!br) {
      return (
        <button
          onClick={() => { setTpslEditFor(tpslEditFor === p.marketId ? null : p.marketId); setTpInput(''); setSlInput(''); }}
          className="px-2 py-1 text-[10px] font-medium text-dim hover:text-primary border border-border rounded-md hover:border-primary/40 transition-colors whitespace-nowrap"
        >+ Add</button>
      );
    }
    return (
      <div className={cn('flex items-center gap-1 flex-wrap', align === 'end' ? 'justify-end' : 'justify-start')}>
        {br.tp && (
          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-mono bg-green/10 text-green whitespace-nowrap">
            TP {formatPrice(Number(br.tp))}
          </span>
        )}
        {br.sl && (
          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-mono bg-red/10 text-red whitespace-nowrap">
            SL {formatPrice(Number(br.sl))}
          </span>
        )}
        {/* Edit and remove stay together when the chips wrap. */}
        <span className="inline-flex items-center whitespace-nowrap">
          <button
            onClick={() => { setTpslEditFor(tpslEditFor === p.marketId ? null : p.marketId); setTpInput(br.tp || ''); setSlInput(br.sl || ''); }}
            className="px-1.5 py-0.5 text-[10px] text-dim hover:text-primary transition-colors"
          >Edit</button>
          <button
            onClick={() => removeBracket(br.id)}
            aria-label="Remove bracket"
            className="px-1.5 py-0.5 text-[10px] text-dim hover:text-red transition-colors"
          >×</button>
        </span>
      </div>
    );
  };
  const tpslEditor = (p: typeof positions[0], size: number) => (
    <div className="flex items-center gap-2 flex-wrap">
      <span className="text-[10px] text-dim font-medium">Bracket for {p.symbol}</span>
      <input
        type="number" value={tpInput} onChange={(e) => setTpInput(e.target.value)}
        placeholder={size > 0 ? 'TP above mark' : 'TP below mark'}
        aria-label="Take-profit trigger price"
        className="w-32 bg-surface border border-border rounded-md px-2 py-1.5 text-[11px] text-foreground font-mono outline-none focus:border-green/40"
      />
      <input
        type="number" value={slInput} onChange={(e) => setSlInput(e.target.value)}
        placeholder={size > 0 ? 'SL below mark' : 'SL above mark'}
        aria-label="Stop-loss trigger price"
        className="w-32 bg-surface border border-border rounded-md px-2 py-1.5 text-[11px] text-foreground font-mono outline-none focus:border-red/40"
      />
      <button
        onClick={() => handleSetTpsl(p)}
        disabled={tpslSaving}
        className="px-3 py-1.5 bg-primary text-black rounded-md text-[11px] font-semibold hover:brightness-110 disabled:opacity-50 transition-all"
      >{tpslSaving ? 'Saving…' : 'Set bracket'}</button>
      <button
        onClick={() => setTpslEditFor(null)}
        className="px-2 py-1.5 text-[11px] text-dim hover:text-foreground transition-colors"
      >Cancel</button>
      <span className="text-[10px] text-dim">Closing orders only. Fires while this session is open (instant with one-click trading).</span>
    </div>
  );
  const shareButton = (p: typeof positions[0], v: Row) => (
    <button
      onClick={() => { void shareCard({ symbol: p.symbol, isLong: v.size >= 0, leverage: p.leverage, entry: v.entry, mark: v.mark, pnl: v.pnl }); }}
      className="px-1.5 py-1 text-[10px] text-dim hover:text-primary transition-colors rounded"
      title="Download shareable PnL card"
      aria-label={`Share ${p.symbol} trade as image`}
    >
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"/><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"/></svg>
    </button>
  );
  const partialButtons = (p: typeof positions[0]) => (
    <div className="flex items-center gap-0.5 justify-end">
      {[0.25, 0.5, 1].map((f) => (
        <button
          key={f}
          onClick={() => handleClosePosition(p, f)}
          title={`${f === 1 ? 'Close entire position' : `Close ${f * 100}% of the position`} (${closeSigner})`}
          className="px-1.5 py-1 text-[9px] font-medium text-dim hover:text-foreground bg-surface-2 rounded border border-border hover:border-foreground/20 transition-colors whitespace-nowrap"
        >{f === 1 ? '100' : `${f * 100}`}%</button>
      ))}
    </div>
  );
  const closeButton = (p: typeof positions[0]) => (
    <button
      onClick={() => handleClosePosition(p)}
      title={`Close at market (${closeSigner})`}
      className="px-2.5 py-1 text-[10px] font-medium bg-red/10 text-red rounded-md hover:bg-red/20 transition-colors whitespace-nowrap"
    >Close</button>
  );

  // Position cells: the two-line pairs (entry over mark, PnL over ROE) sit on
  // one line where the panel is a size container at least 1040 px wide.
  const cellY = 'py-2 @min-[1040px]:py-1.5';
  const pairRow = '@min-[1040px]:flex @min-[1040px]:items-baseline @min-[1040px]:justify-end @min-[1040px]:gap-1.5';

  const TABS: { key: Tab; label: string; count?: number }[] = [
    { key: 'positions', label: 'Positions', count: filteredPositions.length },
    { key: 'orders', label: 'Orders', count: filteredOrders.length + myConditionals.length },
    { key: 'trades', label: 'Trades' },
    { key: 'history', label: 'History' },
  ];

  return (
    <div className="bg-surface border border-border rounded-xl md:border-0 md:rounded-none overflow-hidden flex flex-col h-full">
      <div className="flex items-center border-b border-border shrink-0">
        <div className="flex flex-1 overflow-x-auto scrollbar-none">
          {TABS.map((t) => (
            <button
              key={t.key}
              onClick={() => { setTab(t.key); if (folded) onFoldChange?.(false); }}
              className={cn(
                'px-2.5 md:px-3 py-2.5 text-[10px] font-bold uppercase tracking-[0.14em] transition-all duration-200 whitespace-nowrap shrink-0',
                tab === t.key ? 'bg-[var(--primary-dim)] text-primary-bright' : 'text-dim hover:text-muted'
              )}
            >
              {t.label}
              {t.count !== undefined && t.count > 0 && (
                <span className="ml-1 px-1.5 py-0.5 bg-primary/10 text-primary rounded-full text-[9px] font-semibold">{t.count}</span>
              )}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-2 shrink-0 mr-2">
          <label className="flex items-center gap-1.5 cursor-pointer select-none" title="Show only the selected market">
            <input type="checkbox" checked={hideOtherSymbols} onChange={(e) => setHideOtherSymbols(e.target.checked)} className="accent-primary w-3 h-3 rounded" />
            {/* Label text hides at narrow widths so it never collides with the
                scrolling tab strip; the checkbox + tooltip remain. */}
            <span className="text-[10px] text-dim whitespace-nowrap hidden lg:inline">Current Only</span>
          </label>
          {tab === 'orders' && filteredOrders.length > 0 && (
            <button onClick={handleCancelAll} className="text-[10px] text-red hover:text-red/80 font-medium transition-colors whitespace-nowrap">
              Cancel All
            </button>
          )}
          {tab === 'trades' && address && (
            <button onClick={() => api.exportTrades(address)} className="text-[10px] text-primary hover:text-primary-hover font-medium transition-colors whitespace-nowrap">
              Export
            </button>
          )}
          {tab === 'history' && address && (
            <button onClick={() => api.exportOrders(address)} className="text-[10px] text-primary hover:text-primary-hover font-medium transition-colors whitespace-nowrap">
              Export
            </button>
          )}
          {onFoldChange && (
            <button
              type="button"
              data-fold-toggle
              onClick={() => onFoldChange(!folded)}
              aria-expanded={!folded}
              aria-label={folded ? 'Open the positions panel' : 'Fold the positions panel'}
              title={folded ? 'Open the panel' : 'Fold the panel down to this bar'}
              className="w-7 h-7 flex items-center justify-center rounded text-dim hover:text-foreground hover:bg-surface-2 transition-colors"
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden className={cn(folded && 'rotate-180')}>
                <polyline points="6 9 12 15 18 9" />
              </svg>
            </button>
          )}
        </div>
      </div>

      {closedWin && !folded && (
        <div role="status" data-testid="share-offer" className="flex items-center gap-2 pl-3 pr-1.5 py-1.5 border-b border-border bg-surface-2 text-[13px] shrink-0">
          <span className="flex-1 min-w-0 text-foreground" title={`${closedWin.symbol} ${closedWin.isLong ? 'long' : 'short'}`}>
            Closed with <span className="text-green"><span className="font-mono">+{formatNumber(closedWin.pnl, 2)}</span> MRSN</span>. Share it?
          </span>
          <button
            type="button"
            onClick={() => { const c = closedWin; setClosedWin(null); void shareCard(c); }}
            className="px-2.5 py-1 rounded-md bg-primary/15 text-primary text-[12px] font-medium hover:bg-primary/25 transition-colors whitespace-nowrap"
          >Share card</button>
          <button
            type="button"
            onClick={() => setClosedWin(null)}
            aria-label="Dismiss the share offer"
            className="w-7 h-7 flex items-center justify-center rounded text-dim hover:text-foreground hover:bg-surface-3 transition-colors"
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" aria-hidden><line x1="6" y1="6" x2="18" y2="18" /><line x1="18" y1="6" x2="6" y2="18" /></svg>
          </button>
        </div>
      )}

      {/* overflow-x-auto: a table wider than the panel scrolls sideways inside it, never the page. Positions are cards on a phone.
          On the desktop trade screen the panel is a size container: from 1040 px of width a position is one line. */}
      <div className={cn('flex-1 overflow-y-auto overflow-x-auto', onFoldChange && '@container', folded && 'hidden')}>
        {tab === 'positions' && (
          loading ? (
            <SkeletonRows rows={3} />
          ) : filteredPositions.length > 0 ? (
            <>
            {/* md and up: a table. The Close column stays at the right edge
                while the others scroll under it in a narrow panel. */}
            <table className="hidden md:table w-full min-w-[720px] text-xs">
              <thead><tr className="text-dim text-[10px] border-b border-border">
                <th className="text-left pl-3 pr-1.5 py-2 font-medium">Market</th>
                <th className="text-right px-1.5 py-2 font-medium">Size</th>
                <th className="text-right px-1.5 py-2 font-medium leading-tight">Entry<br className="@min-[1040px]:hidden" /><span className="hidden @min-[1040px]:inline"> / </span>Mark</th>
                <th className="text-right px-1.5 py-2 font-medium leading-tight" title={ROE_HINT}>PnL<br className="@min-[1040px]:hidden" /><span className="hidden @min-[1040px]:inline"> / </span>ROE</th>
                <th className="text-right px-1.5 py-2 font-medium" title={MARGIN_HINT}>Margin</th>
                <th className="text-right px-1.5 py-2 font-medium">Liq. price</th>
                <th className="text-right px-1.5 py-2 font-medium">TP/SL</th>
                <th className="px-1.5 py-2 font-medium"></th>
                <th className="sticky right-0 bg-surface text-right pl-1.5 pr-3 py-2 font-medium">
                  {filteredPositions.length > 1 && (
                    <button
                      type="button"
                      onClick={() => setCloseAllOpen(true)}
                      title="Close every listed position at market, after one confirmation"
                      className="text-red hover:text-red/80 font-semibold transition-colors whitespace-nowrap"
                    >Close all</button>
                  )}
                </th>
              </tr></thead>
              <tbody>
                {filteredPositions.map((p, i) => {
                  const v = rowOf(p);
                  return (
                    <Fragment key={p.marketId ?? i}>
                    <tr className="group border-b border-border/30 hover:bg-surface-2/50 transition-colors">
                      <td className={cn('pl-3 pr-1.5 whitespace-nowrap', cellY)}>
                        <div className="@min-[1040px]:flex @min-[1040px]:items-baseline @min-[1040px]:gap-2.5">
                          <div className="text-foreground font-semibold">{p.symbol}</div>
                          <div className="text-[10px]">{sideTag(v.size, p.leverage)}</div>
                        </div>
                      </td>
                      <td className={cn('px-1.5 text-right font-mono tabular-nums whitespace-nowrap', cellY, v.size > 0 ? 'text-green' : 'text-red')}>
                        {fmtSize(v.size)}
                      </td>
                      <td className={cn('px-1.5 text-right font-mono tabular-nums whitespace-nowrap', cellY)}>
                        <div className={pairRow}>
                          <div className="text-foreground/70">{formatPrice(v.entry, knownScale(p.marketId))}</div>
                          <span className="hidden @min-[1040px]:inline text-dim" aria-hidden>/</span>
                          <div className="text-foreground/70">{formatPrice(v.mark, knownScale(p.marketId))}</div>
                        </div>
                      </td>
                      <td className={cn('px-1.5 text-right font-mono tabular-nums whitespace-nowrap', cellY, v.pnl >= 0 ? 'text-green' : 'text-red')} title={ROE_HINT}>
                        <div className={pairRow}>
                          <div className="font-semibold">{fmtPnl(v.pnl)}</div>
                          <span className="hidden @min-[1040px]:inline text-dim" aria-hidden>/</span>
                          <div>{fmtRoe(v.roe)}</div>
                        </div>
                      </td>
                      <td className={cn('px-1.5 text-right text-foreground/70 font-mono tabular-nums whitespace-nowrap', cellY)} title={MARGIN_HINT}>
                        {v.margin > 0 ? formatNumber(v.margin, 2) : '-'}
                      </td>
                      <td className={cn('px-1.5 text-right text-yellow/70 font-mono tabular-nums', cellY)}>
                        {v.liq > 0 ? formatPrice(v.liq, knownScale(p.marketId)) : noLiq('max-w-[4.5rem] @min-[1040px]:max-w-none @min-[1040px]:whitespace-nowrap text-right leading-tight')}
                      </td>
                      <td className={cn('px-1.5 text-right', cellY)}>{tpslCell(p)}</td>
                      <td className={cn('px-1.5 text-right', cellY)}>
                        <div className="flex items-center gap-1 justify-end">
                          {shareButton(p, v)}
                          {partialButtons(p)}
                        </div>
                      </td>
                      <td className={cn('sticky right-0 bg-surface group-hover:bg-surface-2 transition-colors pl-1.5 pr-3 text-right', cellY)}>
                        {closeButton(p)}
                      </td>
                    </tr>
                    {tpslEditFor === p.marketId && (
                      <tr className="border-b border-border/30 bg-surface-2/40">
                        <td colSpan={9} className="px-3 py-2.5">{tpslEditor(p, v.size)}</td>
                      </tr>
                    )}
                  </Fragment>
                  );
                })}
              </tbody>
            </table>

            {/* Phone: one card per position, nothing to scroll sideways. */}
            <div className="md:hidden">
              {filteredPositions.length > 1 && (
                <div className="flex items-center justify-between px-3 py-2 border-b border-border">
                  <span className="text-[0.75rem] text-dim">{filteredPositions.length} open positions</span>
                  <button
                    type="button"
                    onClick={() => setCloseAllOpen(true)}
                    className="px-3 text-[0.75rem] font-semibold text-red bg-red/10 rounded-md active:bg-red/20 transition-colors"
                  >Close all</button>
                </div>
              )}
              {filteredPositions.map((p, i) => {
                const v = rowOf(p);
                const cell = 'flex flex-col gap-0.5 min-w-0';
                const label = 'text-[0.75rem] text-dim';
                const value = 'text-[13px] font-mono tabular-nums text-foreground/80 truncate';
                return (
                  <div key={p.marketId ?? i} className="px-3 py-3 border-b border-border/40" data-testid="position-card">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="text-[14px] font-semibold text-foreground">{p.symbol}</div>
                        <div className="text-[0.75rem]">{sideTag(v.size, p.leverage)}</div>
                      </div>
                      <div className={cn('text-right font-mono tabular-nums', v.pnl >= 0 ? 'text-green' : 'text-red')}>
                        <div className="text-[14px] font-semibold">{fmtPnl(v.pnl)}</div>
                        <div className="text-[0.75rem]">{fmtRoe(v.roe)} <span className="text-dim font-[family-name:var(--font-sans)]">ROE</span></div>
                      </div>
                    </div>
                    <div className="grid grid-cols-3 gap-x-3 gap-y-2 mt-2.5">
                      <div className={cell}><span className={label}>Size</span><span className={cn(value, v.size > 0 ? 'text-green' : 'text-red')}>{fmtSize(v.size)}</span></div>
                      <div className={cell}><span className={label}>Entry</span><span className={value}>{formatPrice(v.entry, knownScale(p.marketId))}</span></div>
                      <div className={cell}><span className={label}>Mark</span><span className={value}>{formatPrice(v.mark, knownScale(p.marketId))}</span></div>
                      <div className={cell}><span className={label}>Margin</span><span className={value}>{v.margin > 0 ? formatNumber(v.margin, 2) : '-'}</span></div>
                      <div className={cell}>
                        <span className={label}>Liq. price</span>
                        {v.liq > 0 ? <span className={cn(value, 'text-yellow/80')}>{formatPrice(v.liq, knownScale(p.marketId))}</span> : noLiq('!flex items-start self-start text-left text-[13px]')}
                      </div>
                      <div className={cn(cell, 'items-start')}>
                        <span className={label}>TP/SL</span>
                        {tpslCell(p, 'start')}
                      </div>
                    </div>
                    <div className="flex items-center justify-end gap-1 mt-2.5">
                      {shareButton(p, v)}
                      {partialButtons(p)}
                      {closeButton(p)}
                    </div>
                    {tpslEditFor === p.marketId && <div className="mt-3 pt-3 border-t border-border/40">{tpslEditor(p, v.size)}</div>}
                  </div>
                );
              })}
            </div>
            </>
          ) : (
            <EmptyState
              label="No open positions"
              hint={isConnected ? 'Place your first order to open a position' : 'Connect a wallet to see your positions, margin and P&L'}
              action={!isConnected ? (
                <button
                  onClick={() => useAppStore.getState().requestConnect()}
                  className="px-4 h-7 premium-gradient text-black rounded-lg text-[11px] font-semibold transition-all hover:brightness-110"
                >
                  Connect Wallet
                </button>
              ) : undefined}
            />
          )
        )}

        {tab === 'orders' && (
          (filteredOrders.length > 0 || visiblePending.length > 0 || myConditionals.length > 0) ? (
            <table className="w-full text-xs">
              <thead><tr className="text-dim text-[10px] border-b border-border">
                <th className="text-left px-3 py-2 font-medium">Side</th>
                <th className="text-right px-2 py-2 font-medium">Price</th>
                <th className="text-right px-2 py-2 font-medium">Size</th>
                <th className="text-right px-2 py-2 font-medium">TIF</th>
                <th className="text-right px-2 py-2 font-medium"></th>
              </tr></thead>
              <tbody>
                {/* Armed conditional orders (client-side; fire while a tab is open) */}
                {myConditionals.map((c) => {
                  const kind = c.kind === 'stop' ? (c.limitPrice ? 'Stop-limit' : 'Stop') : c.kind === 'trailing' ? 'Trail' : 'TWAP';
                  const when = c.kind === 'stop'
                    ? `${c.isBuy ? '≥' : '≤'} ${c.triggerPrice}${c.limitPrice ? ` → ${c.limitPrice}` : ''}`
                    : c.kind === 'trailing'
                      ? `${c.trailPct}% from ${c.extreme ?? '-'}`
                      : `${c.executed || 0}/${c.slices} slices`;
                  return (
                    <tr key={c.id} className="border-b border-border/30 bg-yellow/[0.04]" title="Armed in this browser: fires while a Mersennet Trade tab is open (silently with one-click, otherwise with a wallet popup).">
                      <td className={cn('px-3 py-2.5 font-semibold', c.isBuy ? 'text-green' : 'text-red')}>
                        {c.isBuy ? 'Buy' : 'Sell'} <span className="text-[10px] text-dim font-normal">{kind}{c.marketSymbol && c.marketId !== market.id ? ` · ${c.marketSymbol}` : ''}</span>
                      </td>
                      <td className="px-2 py-2.5 text-right text-foreground/70 font-mono tabular-nums text-[11px]">{when}</td>
                      <td className="px-2 py-2.5 text-right text-foreground/70 font-mono tabular-nums">{c.size}</td>
                      <td className="px-2 py-2.5 text-right text-dim text-[10px]">armed</td>
                      <td className="px-2 py-2.5 text-right">
                        <button onClick={() => removeConditional(c.id)} className="px-2 py-1 text-[10px] font-medium text-dim hover:text-red border border-border hover:border-red/40 rounded-md transition-colors">Cancel</button>
                      </td>
                    </tr>
                  );
                })}
                {visiblePending.map((p) => (
                  <tr key={p.tempId} className="border-b border-border/30 bg-primary/[0.04]">
                    <td className={cn('px-3 py-2.5 font-semibold', p.side === 'buy' ? 'text-green' : 'text-red')}>
                      {p.side === 'buy' ? 'Buy' : 'Sell'}
                    </td>
                    <td className="px-2 py-2.5 text-right text-foreground/70 font-mono tabular-nums">{p.price}</td>
                    <td className="px-2 py-2.5 text-right text-foreground/70 font-mono tabular-nums">{p.size}</td>
                    <td className="px-2 py-2.5 text-right text-dim text-[10px]">{p.tif.toUpperCase()}</td>
                    <td className="px-2 py-2.5 text-right">
                      <span className="inline-flex items-center gap-1 px-2 py-1 text-[10px] font-medium bg-yellow/10 text-yellow rounded-md">
                        <span className="w-1.5 h-1.5 rounded-full bg-yellow animate-pulse" />
                        Pending
                      </span>
                    </td>
                  </tr>
                ))}
                {filteredOrders.map((o, i) => {
                  const id = o.order_id || o.id || i;
                  return (
                    <tr key={i} className="border-b border-border/30 hover:bg-surface-2/50 transition-colors">
                      <td className={cn('px-3 py-2.5 font-semibold', o.side?.toLowerCase() === 'buy' ? 'text-green' : 'text-red')}>
                        {o.side}
                      </td>
                      <td className="px-2 py-2.5 text-right text-foreground/70 font-mono tabular-nums">{o.price}</td>
                      <td className="px-2 py-2.5 text-right text-foreground/70 font-mono tabular-nums">{o.size}</td>
                      <td className="px-2 py-2.5 text-right text-dim text-[10px]">{o.tif || 'GTC'}</td>
                      <td className="px-2 py-2.5 text-right">
                        <button
                          onClick={() => handleCancel(id as number)}
                          disabled={cancellingId === id}
                          className="px-2.5 py-1 text-[10px] font-medium bg-red/10 text-red rounded-md hover:bg-red/20 transition-colors disabled:opacity-40"
                        >{cancellingId === id ? '...' : 'Cancel'}</button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          ) : (
            <EmptyState
              label="No open orders"
              hint="Resting limit orders will appear here"
            />
          )
        )}

        {tab === 'trades' && (
          trades.length > 0 ? (
            <table className="w-full text-xs">
              <thead><tr className="text-dim text-[10px] border-b border-border">
                <th className="text-left px-3 py-2 font-medium">Price</th>
                <th className="text-right px-2 py-2 font-medium">Size</th>
                <th className="text-right px-2 py-2 font-medium">Time</th>
              </tr></thead>
              <tbody>
                {trades.map((t) => (
                  <tr key={t.id} className="border-b border-border/30 hover:bg-surface-2/50 transition-colors">
                    <td className={cn('px-3 py-2 font-mono tabular-nums', t.side === 'buy' ? 'text-green' : 'text-red')}>
                      {formatPrice(t.price, knownScale(t.marketId))}
                    </td>
                    <td className="px-2 py-2 text-right text-foreground/70 font-mono tabular-nums">{formatSize(t.size)}</td>
                    <td className="px-2 py-2 text-right text-dim text-[11px]">{new Date(t.time).toLocaleTimeString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <EmptyState
              label="No recent trades"
              hint={`Trades on ${market.symbol} will stream in here`}
            />
          )
        )}

        {tab === 'history' && (
          orderHistory.length > 0 ? (
            <table className="w-full text-xs">
              <thead><tr className="text-dim text-[10px] border-b border-border">
                <th className="text-left px-3 py-2 font-medium">Time</th>
                <th className="text-left px-2 py-2 font-medium">Market</th>
                <th className="text-left px-2 py-2 font-medium">Side</th>
                <th className="text-right px-2 py-2 font-medium">Price</th>
                <th className="text-right px-2 py-2 font-medium">Size</th>
                <th className="text-right px-2 py-2 font-medium">Status</th>
                <th className="text-right px-2 py-2 font-medium">Block</th>
              </tr></thead>
              <tbody>
                {orderHistory.map((o, i) => {
                  const rec = o as Order & { created_at?: string; block_number?: number; market?: string; status?: string };
                  const when = rec.created_at ? new Date(rec.created_at) : null;
                  const statusTitle: Record<string, string> = {
                    open: 'Resting on the book',
                    filled: 'Filled when placed',
                    closed: 'No longer on the book: filled, expired or closed by a liquidation',
                    cancelled: 'Cancelled',
                    partial: 'Partly filled; the rest was not kept (IOC/FOK)',
                    unfilled: 'Not filled; nothing was kept (IOC/FOK)',
                  };
                  return (
                    <tr key={i} className="border-b border-border/30 hover:bg-surface-2/50 transition-colors">
                      <td className="px-3 py-2 text-dim font-mono text-[10px] whitespace-nowrap" title={when ? when.toLocaleString() : ''}>
                        {when ? when.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '-'}
                      </td>
                      <td className="px-2 py-2 text-foreground/80">{rec.market || '-'}</td>
                      <td className={cn('px-2 py-2 font-semibold capitalize', o.side?.toLowerCase() === 'buy' ? 'text-green' : 'text-red')}>
                        {o.side}
                      </td>
                      <td className="px-2 py-2 text-right text-foreground/70 font-mono tabular-nums">{o.price}</td>
                      <td className="px-2 py-2 text-right text-foreground/70 font-mono tabular-nums">{o.size}</td>
                      <td className="px-2 py-2 text-right">
                        <span title={statusTitle[rec.status || ''] || ''} className={cn(
                          'text-[10px] px-1.5 py-0.5 rounded font-medium capitalize',
                          rec.status === 'filled' ? 'bg-green/10 text-green' :
                          rec.status === 'cancelled' ? 'bg-red/10 text-red' :
                          rec.status === 'open' ? 'bg-yellow/10 text-yellow' :
                          'bg-surface-2 text-dim'
                        )}>
                          {rec.status || 'unknown'}
                        </span>
                      </td>
                      <td className="px-2 py-2 text-right font-mono text-[10px]">
                        {rec.block_number ? (
                          <a
                            href={`https://explorer.mersennet.com/block/${rec.block_number}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-primary/70 hover:text-primary transition-colors"
                          >#{rec.block_number}</a>
                        ) : '-'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          ) : (
            <EmptyState
              label="No order history"
              hint="The orders you place appear here, read from the chain"
            />
          )
        )}
      </div>

      {closeAllOpen && filteredPositions.length > 0 && (
        <div
          className="fixed inset-0 z-[90] flex items-end sm:items-center justify-center bg-black/70 p-3 sm:p-4"
          onClick={() => { if (!closingAll) setCloseAllOpen(false); }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="close-all-title"
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm bg-surface border border-border rounded-xl shadow-2xl overflow-hidden"
          >
            <div className="px-4 pt-4 pb-3">
              <h2 id="close-all-title" className="text-[15px] font-semibold text-foreground">
                Close {filteredPositions.length} {filteredPositions.length === 1 ? 'position' : 'positions'} at market?
              </h2>
              <p className="text-[13px] text-dim mt-1 leading-relaxed">
                One closing order per position, sent one after the other. {oneClickOn ? 'Your one-click key signs them, with no wallet popup.' : 'Your wallet asks you to confirm each one.'}
              </p>
            </div>
            <ul className="mx-4 mb-3 bg-surface-2 border border-border rounded-lg divide-y divide-border/50 max-h-[40vh] overflow-y-auto">
              {filteredPositions.map((p, i) => {
                const v = rowOf(p);
                return (
                  <li key={p.marketId ?? i} className="flex items-center justify-between gap-3 px-3 py-2 text-[13px]">
                    <span className="min-w-0 truncate">
                      <span className="font-semibold text-foreground">{p.symbol}</span>
                      <span className={cn('ml-2', v.size > 0 ? 'text-green' : 'text-red')}>{v.size > 0 ? 'Long' : 'Short'}</span>
                      <span className="ml-1.5 font-mono tabular-nums text-foreground/80">{fmtSize(v.size)}</span>
                    </span>
                    <span className={cn('font-mono tabular-nums shrink-0', v.pnl >= 0 ? 'text-green' : 'text-red')}>{fmtPnl(v.pnl)}</span>
                  </li>
                );
              })}
            </ul>
            <div className="px-4 pb-4 flex gap-2">
              <button
                ref={closeAllCancelRef}
                type="button"
                onClick={() => setCloseAllOpen(false)}
                disabled={closingAll}
                className="flex-1 h-10 rounded-lg bg-surface-2 border border-border text-[13px] font-medium text-muted hover:text-foreground transition-colors disabled:opacity-50"
              >Keep them open</button>
              <button
                type="button"
                onClick={() => handleCloseAll(filteredPositions)}
                disabled={closingAll}
                className="flex-1 h-10 rounded-lg bg-red/15 border border-red/40 text-[13px] font-semibold text-red hover:bg-red/25 transition-colors disabled:opacity-60"
              >{closingAll ? 'Closing…' : 'Close all'}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
