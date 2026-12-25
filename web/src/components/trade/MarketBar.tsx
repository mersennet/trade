'use client';
import { useEffect, useLayoutEffect, useState, useRef, useMemo, useCallback } from 'react';
import { useStore } from '@/stores/useStore';
import { useWebSocket } from '@/hooks/useWebSocket';
import { api, type Market, type Ticker, type Trade } from '@/lib/api';
import { startPoll } from '@/lib/poll';
import { formatPrice, formatNumber, cn } from '@/lib/utils';
import TokenLogo from '@/components/TokenLogo';
import PriceAlertBell from '@/components/trade/PriceAlertBell';
import MarketSelector from '@/components/trade/MarketSelector';

function formatCompact(n: number): string {
  if (n >= 1e9) return `$${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `$${(n / 1e6).toFixed(2)}M`;
  if (n >= 1e3) return `$${(n / 1e3).toFixed(1)}K`;
  return `$${n.toFixed(0)}`;
}


export default function MarketBar() {
  const { market, tickers, setMarket, updateTicker, favorites, toggleFavorite, recentMarkets } = useStore();
  const { subscribe } = useWebSocket();
  const [markets, setMarkets] = useState<Market[]>([]);
  const [showSelector, setShowSelector] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const tradeMode = useStore((s) => s.tradeMode);
  const selectorRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    api.getMarkets().then((data) => setMarkets(data.markets || [])).catch(() => {});
  }, []);

  // 24h high / low per market. They come with the REST ticker only (the
  // WebSocket ticker replaces the store entry and does not carry them), so
  // they are kept here: read with each market's first ticker, re-read for the
  // open market every five minutes (old extremes leave the window), and
  // widened at once by each trade that prints outside the range.
  const [dayRange, setDayRange] = useState<Record<number, { high: number; low: number }>>({});
  const keepDayRange = useCallback((id: number, t: Ticker) => {
    const high = Number(t.high24h);
    const low = Number(t.low24h);
    setDayRange((r) => {
      if (high > 0 && low > 0) return r[id]?.high === high && r[id]?.low === low ? r : { ...r, [id]: { high, low } };
      // Answered without a range (nothing traded in 24 h): forget an old one.
      if (t.high24h === null && r[id]) { const next = { ...r }; delete next[id]; return next; }
      return r;
    });
  }, []);

  useEffect(() => {
    if (markets.length === 0) return;
    const unsubs: (() => void)[] = [];
    api.getTickers()
      .then((r) => { for (const t of r.tickers || []) { updateTicker(t.marketId, t); keepDayRange(t.marketId, t); } })
      .catch(() => {});
    for (const m of markets) {
      unsubs.push(subscribe(`ticker:${m.id}`, (d) => updateTicker(m.id, d as never)));
    }
    return () => unsubs.forEach((u) => u());
  }, [markets, subscribe, updateTicker, keepDayRange]);

  // The outside market's price, next to our mark (display only).
  const [index, setIndex] = useState<Record<string, number>>({});
  useEffect(() => {
    const load = () => api.getIndexPrices().then((r) => setIndex(r.prices || {}));
    load().catch(() => {});
    return startPoll(load, 15_000);
  }, []);

  useEffect(() => {
    const id = market.id;
    const stop = startPoll(() => api.getTicker(id).then((t) => keepDayRange(id, t)), 300_000);
    const unsub = subscribe(`trades:${id}`, (data: unknown) => {
      const px = Number((data as Trade)?.price);
      if (!(px > 0)) return;
      setDayRange((r) => {
        const cur = r[id];
        // No range yet: the next REST read sets it (one trade is not a day).
        if (!cur || (px <= cur.high && px >= cur.low)) return r;
        return { ...r, [id]: { high: Math.max(cur.high, px), low: Math.min(cur.low, px) } };
      });
    });
    return () => { stop(); unsub(); };
  }, [market.id, subscribe, keepDayRange]);

  useEffect(() => {
    if (!showSelector) return;
    const handler = (e: MouseEvent) => {
      if (selectorRef.current && !selectorRef.current.contains(e.target as Node)) {
        setShowSelector(false);
        setSearchQuery('');
      }
    };
    document.addEventListener('mousedown', handler);
    setTimeout(() => searchRef.current?.focus(), 100);
    return () => document.removeEventListener('mousedown', handler);
  }, [showSelector]);

  // Untraded (permissionlessly listed) markets sink to the end of the tab
  // strip so dead "-" tabs never sit ahead of live markets.
  const activeMarkets = useMemo(() => {
    const quiet = (m: Market) => {
      const t = tickers[m.id];
      return !(t && ((t.markPrice ?? 0) > 0 || (t.volume24h ?? 0) > 0));
    };
    if (Object.keys(tickers).length === 0) return markets;
    return [...markets].sort((a, b) => (quiet(a) ? 1 : 0) - (quiet(b) ? 1 : 0));
  }, [markets, tickers]);

  const filteredMarkets = useMemo(() => {
    if (!searchQuery) return activeMarkets;
    const q = searchQuery.toLowerCase();
    return activeMarkets.filter((m) =>
      m.base.toLowerCase().includes(q) ||
      m.symbol.toLowerCase().includes(q) ||
      m.quote.toLowerCase().includes(q)
    );
  }, [activeMarkets, searchQuery]);

  const currentTicker = tickers[market.id];
  const change24h = currentTicker?.change24h ?? 0;
  const isPositive = change24h >= 0;

  const range = dayRange[market.id];
  const stats = useMemo(() => {
    if (!currentTicker) return null;
    const longs = currentTicker.longAccounts ?? 0;
    const shorts = currentTicker.shortAccounts ?? 0;
    return {
      // A ticker that carries the range itself wins over the kept one.
      high24h: Number(currentTicker.high24h) > 0 ? Number(currentTicker.high24h) : range?.high ?? null,
      low24h: Number(currentTicker.low24h) > 0 ? Number(currentTicker.low24h) : range?.low ?? null,
      markPrice: currentTicker.markPrice,
      bestBid: currentTicker.bestBid,
      bestAsk: currentTicker.bestAsk,
      volume24h: currentTicker.volume24h || 0,
      trades24h: currentTicker.trades24h || 0,
      // null until the chain-position snapshot exists (API); never a made-up number
      openInterest: currentTicker.openInterest == null ? null : Number(currentTicker.openInterest),
      longPct: longs + shorts > 0 ? Math.round((longs / (longs + shorts)) * 100) : null,
    };
  }, [currentTicker, range]);

  // Desktop stats: all of them when there is room; in a narrower bar the ones
  // with the lowest data-drop number are left out first, until the rest fit on
  // the one line. Runs after every render (a value can grow) and on resize.
  const statsRef = useRef<HTMLDivElement>(null);
  const fitStats = useCallback(() => {
    const el = statsRef.current;
    if (!el) return;
    const items = Array.from(el.querySelectorAll<HTMLElement>('[data-drop]'));
    for (const it of items) it.style.display = '';
    const levels = [...new Set(items.map((it) => Number(it.dataset.drop)))].sort((x, y) => x - y);
    for (const level of levels) {
      if (el.scrollWidth <= el.clientWidth) break;
      for (const it of items) if (Number(it.dataset.drop) === level) it.style.display = 'none';
    }
  }, []);
  useLayoutEffect(() => { fitStats(); });
  const hasStats = !!stats;
  useEffect(() => {
    const el = statsRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(fitStats);
    ro.observe(el);
    return () => ro.disconnect();
  }, [fitStats, hasStats]);

  return (
    <div className="shrink-0">
      {/* Phone: compact market display with dropdown */}
      <div className="md:hidden relative" ref={selectorRef}>
        <button
          onClick={() => setShowSelector(!showSelector)}
          className="w-full flex items-center justify-between px-3 py-2.5 bg-surface border-b border-border"
        >
          <div className="flex items-center gap-2.5">
            <div className="flex items-center gap-1">
              <span className={cn('text-[9px] px-1.5 py-0.5 rounded font-bold', tradeMode === 'perps' ? 'bg-primary/10 text-primary' : 'bg-cyan/10 text-cyan')}>
                {tradeMode === 'perps' ? 'PERP' : 'SPOT'}
              </span>
              <span className="text-sm font-bold text-foreground">{market.base}/{market.quote}</span>
              <span className="text-[9px] px-1.5 py-0.5 bg-primary/10 text-primary rounded font-semibold">{market.maxLeverage}x</span>
            </div>
            <span className="font-mono text-sm font-bold text-foreground tabular-nums">
              {currentTicker ? formatPrice(currentTicker.markPrice, market.priceScale) : '-'}
            </span>
            <span className={cn(
              'text-[10px] font-mono font-semibold tabular-nums px-1.5 py-0.5 rounded',
              isPositive ? 'text-green bg-green/10' : 'text-red bg-red/10'
            )}>
              {isPositive ? '+' : ''}{formatNumber(change24h, 2)}%
            </span>
          </div>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className={cn('text-muted transition-transform', showSelector && 'rotate-180')}>
            <polyline points="6 9 12 15 18 9" />
          </svg>
        </button>

        {showSelector && (
          <div className="absolute top-full left-0 right-0 z-50 bg-surface border-b border-border shadow-xl max-h-[70vh] overflow-hidden flex flex-col">
            {/* Search input */}
            <div className="px-3 py-2 border-b border-border shrink-0">
              <div className="relative">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="absolute left-2.5 top-1/2 -translate-y-1/2 text-dim">
                  <circle cx="11" cy="11" r="8" /><line x1="21" y1="21" x2="16.65" y2="16.65" />
                </svg>
                <input
                  ref={searchRef}
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search markets..."
                  className="w-full bg-surface-2 border border-border rounded-lg pl-8 pr-3 py-2 text-xs text-foreground placeholder:text-dim outline-none focus:border-primary/40"
                />
              </div>
            </div>
            <div className="overflow-y-auto flex-1">
              {/* Recently viewed markets — quick switch-back row */}
              {!searchQuery && recentMarkets.length > 1 && (
                <div className="px-3 py-1.5 border-b border-border/50 flex items-center gap-1.5 flex-wrap">
                  <span className="text-[9px] text-dim uppercase tracking-wider font-medium">Recent</span>
                  {recentMarkets.filter((id) => id !== market.id).slice(0, 4).map((id) => {
                    const m = activeMarkets.find((x) => x.id === id) || markets.find((x) => x.id === id);
                    if (!m) return null;
                    return (
                      <button
                        key={id}
                        onClick={() => { setMarket(m); setShowSelector(false); setSearchQuery(''); }}
                        className="px-1.5 py-0.5 text-[10px] font-medium text-dim hover:text-foreground bg-surface-2 rounded border border-border transition-colors"
                      >{m.base}</button>
                    );
                  })}
                </div>
              )}
              {filteredMarkets.map((m) => {
                const t = tickers[m.id];
                const active = market.id === m.id;
                const ch = t?.change24h ?? 0;
                const isFav = favorites.includes(m.id);
                return (
                  <div
                    key={m.id}
                    role="button"
                    tabIndex={0}
                    aria-label={`Select ${m.base}/${m.quote} market`}
                    onClick={() => { setMarket(m); setShowSelector(false); setSearchQuery(''); }}
                    onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setMarket(m); setShowSelector(false); setSearchQuery(''); } }}
                    className={cn(
                      'w-full flex items-center justify-between px-3 py-2.5 transition-colors border-b border-border/50 cursor-pointer outline-none focus-visible:bg-surface-2',
                      active ? 'bg-primary/5' : 'active:bg-surface-2'
                    )}
                  >
                    <div className="flex items-center gap-2">
                      <button
                        onClick={(e) => { e.stopPropagation(); toggleFavorite(m.id); }}
                        aria-label={isFav ? `Remove ${m.base} from favorites` : `Add ${m.base} to favorites`}
                        aria-pressed={isFav}
                        className={cn('text-[14px] transition-colors', isFav ? 'text-yellow' : 'text-dim/30 hover:text-dim')}
                      >★</button>
                      <TokenLogo symbol={m.base} size={20} />
                      <span className={cn('text-xs font-semibold', active ? 'text-primary' : 'text-foreground')}>
                        {m.base}<span className="text-dim font-normal">/{m.quote}</span>
                      </span>
                      <span className="text-[9px] px-1 py-0.5 bg-surface-2 text-dim rounded">{m.maxLeverage}×</span>
                    </div>
                    <div className="flex items-center gap-3">
                      <span className="font-mono text-xs text-foreground tabular-nums">
                        {t ? formatPrice(t.markPrice, m.priceScale) : '-'}
                      </span>
                      <span className={cn('text-[10px] font-mono tabular-nums w-14 text-right', ch >= 0 ? 'text-green' : 'text-red')}>
                        {ch >= 0 ? '+' : ''}{formatNumber(ch, 2)}%
                      </span>
                    </div>
                  </div>
                );
              })}
              {filteredMarkets.length === 0 && (
                <div className="py-6 text-center text-xs text-dim">No markets found</div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Desktop: one bar. The market selector (it replaces the row of market
          tabs), the price and its 24 h change, then the stats on the same line.
          The stats never wrap or scroll: when the bar is too narrow the least
          important ones are left out (see fitStats). */}
      <div className="hidden md:flex items-center gap-3 h-[52px] pl-2 pr-4 bg-surface border-b border-border">
        <MarketSelector market={market} markets={activeMarkets.length ? activeMarkets : [market]} tickers={tickers} onSelect={setMarket} />
        {!stats ? (
          <div className="flex items-center gap-5" role="status" aria-label="Loading market stats">
            <div className="skeleton h-6 w-28" />
            <div className="w-px h-7 bg-border shrink-0" />
            <div className="skeleton h-3.5 w-20" />
            <div className="skeleton h-3.5 w-20" />
            <div className="skeleton h-3.5 w-20" />
            <span className="sr-only">Loading market stats…</span>
          </div>
        ) : (
          <>
            <div className="flex items-center gap-2.5 shrink-0">
              <span className="font-mono font-bold tabular-nums text-primary-bright text-[22px] leading-none" title="Mark price">
                {formatPrice(stats.markPrice, market.priceScale)}
              </span>
              <span
                className={cn(
                  'font-mono font-semibold tabular-nums text-[12px] px-1.5 py-0.5 rounded',
                  isPositive ? 'text-green bg-green/10' : 'text-red bg-red/10'
                )}
                title="Change over the last 24 hours"
              >
                {isPositive ? '+' : ''}{formatNumber(change24h, 2)}%
              </span>
              <PriceAlertBell marketId={market.id} />
            </div>

            <div className="w-px h-7 bg-border shrink-0" />

            {/* data-drop: the lower the number, the sooner a stat gives way. */}
            <div ref={statsRef} className="flex-1 min-w-0 h-full flex items-center gap-x-6 overflow-hidden">
              <Stat
                drop={5}
                label="24h high"
                value={stats.high24h ? formatPrice(stats.high24h, market.priceScale) : '-'}
                valueClass={stats.high24h ? undefined : 'text-dim'}
                title="Highest price traded on this book in the last 24 hours"
              />
              <Stat
                drop={5}
                label="24h low"
                value={stats.low24h ? formatPrice(stats.low24h, market.priceScale) : '-'}
                valueClass={stats.low24h ? undefined : 'text-dim'}
                title="Lowest price traded on this book in the last 24 hours"
              />
              <Stat drop={8} label="24h volume" value={formatCompact(stats.volume24h)} />
              {tradeMode === 'perps' && (
                <>
                  <Stat drop={6} label="Open interest" value={stats.openInterest == null ? '-' : formatCompact(stats.openInterest)} title="Sum of long positions at the mark, read from chain accounts every minute" />
                  {stats.longPct !== null && (
                    <Stat
                      drop={4}
                      label="Long / short"
                      value={`${stats.longPct}% / ${100 - stats.longPct}%`}
                      valueClass={stats.longPct >= 50 ? 'text-green' : 'text-red'}
                      title="Accounts holding a long position against accounts holding a short one"
                    />
                  )}
                </>
              )}
              <Stat
                drop={7}
                label="Best bid"
                value={stats.bestBid > 0 ? formatPrice(stats.bestBid, market.priceScale) : '-'}
                valueClass={stats.bestBid > 0 ? 'text-green' : 'text-dim'}
              />
              <Stat
                drop={7}
                label="Best ask"
                value={stats.bestAsk > 0 ? formatPrice(stats.bestAsk, market.priceScale) : '-'}
                valueClass={stats.bestAsk > 0 ? 'text-red' : 'text-dim'}
              />
              {index[market.id] > 0 && (
                <Stat
                  drop={5}
                  label="Index"
                  value={formatPrice(index[market.id], market.priceScale)}
                  title="The price on outside markets (Binance, or Coinbase). For comparison: margin and liquidations use the mark."
                />
              )}
              {tradeMode === 'perps' && (
                <Stat drop={1} label="Funding" value="None" valueClass="text-dim" title="There is no funding payment between longs and shorts on this testnet." />
              )}
              {tradeMode === 'perps' && (
                // No funding mechanism exists on the testnet CLOB, so there is no
                // funding rate or countdown to show. Leverage is the inverse of
                // the initial margin the chain enforces (10% → 10×).
                <Stat
                  drop={3}
                  label="Max leverage"
                  value={`${market.maxLeverage}×`}
                  title={market.marginEnforced
                    ? 'Initial margin 10% of notional, maintenance 5%'
                    : 'From block 1,605,600 (Sun 20 Sep): 10% initial margin. Until then the chain enforces no margin. Keep positions inside this limit anyway.'}
                />
              )}
              <Stat drop={2} label="24h trades" value={formatNumber(stats.trades24h, 0)} />
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function Stat({ label, value, valueClass, className, title, drop }: { label: string; value: React.ReactNode; valueClass?: string; className?: string; title?: string; drop: number }) {
  return (
    <div className={cn('flex flex-col justify-center gap-1 shrink-0 min-w-0', className)} title={title} data-drop={drop}>
      {/* 12 px, normal case: the calm look's floor (was 9.5 px spaced capitals) */}
      <span className="text-[0.75rem] text-dim leading-none whitespace-nowrap">{label}</span>
      <span className={cn('font-mono font-medium tabular-nums text-[13px] text-foreground leading-none whitespace-nowrap', valueClass)}>
        {value}
      </span>
    </div>
  );
}
