'use client';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { Market, Ticker } from '@/lib/api';
import { formatPrice, cn } from '@/lib/utils';
import TokenLogo from '@/components/TokenLogo';

function compactUsd(n: number): string {
  if (n >= 1e9) return `$${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `$${(n / 1e6).toFixed(2)}M`;
  if (n >= 1e3) return `$${(n / 1e3).toFixed(1)}K`;
  return `$${n.toFixed(0)}`;
}

/**
 * Desktop market selector: a button naming the open market, and under it a
 * panel that lists every market with price, 24 h change and 24 h volume.
 * The search field takes the focus when the panel opens; the arrow keys move
 * through the list, Enter selects, Escape closes and hands the focus back.
 */
export default function MarketSelector({ market, markets, tickers, onSelect }: {
  market: Market;
  /** Every market, live ones first (the order the list shows them in). */
  markets: Market[];
  tickers: Record<number, Ticker>;
  onSelect: (m: Market) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const listId = useId();

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return markets;
    return markets.filter((m) => m.base.toLowerCase().includes(q) || m.symbol.toLowerCase().includes(q) || m.quote.toLowerCase().includes(q));
  }, [markets, query]);

  const openPanel = () => {
    setQuery('');
    setActive(Math.max(0, markets.findIndex((m) => m.id === market.id)));
    setOpen(true);
  };
  const close = (returnFocus: boolean) => {
    setOpen(false);
    if (returnFocus) buttonRef.current?.focus();
  };
  const pick = (m: Market | undefined) => {
    if (!m) return;
    onSelect(m);
    close(true);
  };

  // Focus the search field on open; a click or a focus move outside closes.
  useEffect(() => {
    if (!open) return;
    searchRef.current?.focus();
    const outside = (e: Event) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', outside);
    document.addEventListener('focusin', outside);
    return () => {
      document.removeEventListener('mousedown', outside);
      document.removeEventListener('focusin', outside);
    };
  }, [open]);

  // Keep the highlighted row in view while the arrow keys move it.
  useEffect(() => {
    if (!open) return;
    listRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [active, open]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(true); return; }
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive((i) => (rows.length ? (i + 1) % rows.length : 0)); return; }
    if (e.key === 'ArrowUp') { e.preventDefault(); setActive((i) => (rows.length ? (i - 1 + rows.length) % rows.length : 0)); return; }
    if (e.key === 'Home') { e.preventDefault(); setActive(0); return; }
    if (e.key === 'End') { e.preventDefault(); setActive(Math.max(0, rows.length - 1)); return; }
    if (e.key === 'Enter') { e.preventDefault(); pick(rows[Math.min(active, rows.length - 1)]); }
  };

  const activeIndex = Math.min(active, Math.max(0, rows.length - 1));

  return (
    <div ref={rootRef} className="relative shrink-0">
      <button
        ref={buttonRef}
        type="button"
        data-market-selector
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`Market: ${market.base}/${market.quote}. Change market`}
        onClick={() => (open ? close(false) : openPanel())}
        onKeyDown={(e) => { if (!open && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) { e.preventDefault(); openPanel(); } }}
        className={cn(
          'flex items-center gap-2 h-9 pl-2 pr-2.5 rounded-md border transition-colors',
          open ? 'bg-surface-2 border-border' : 'border-transparent hover:bg-surface-2 hover:border-border',
        )}
      >
        <TokenLogo symbol={market.base} size={22} />
        <span className="text-[15px] font-semibold text-foreground whitespace-nowrap">{market.base}/{market.quote}</span>
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden className={cn('text-dim transition-transform motion-reduce:transition-none', open && 'rotate-180')}>
          <polyline points="6 9 12 15 18 9" />
        </svg>
      </button>

      {open && (
        <div
          className="absolute left-0 top-full mt-1.5 z-50 w-[460px] max-w-[calc(100vw-5rem)] bg-surface border border-border rounded-lg shadow-xl overflow-hidden flex flex-col"
          onKeyDown={onKeyDown}
        >
          <div className="p-2 border-b border-border">
            <div className="relative">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden className="absolute left-2.5 top-1/2 -translate-y-1/2 text-dim">
                <circle cx="11" cy="11" r="8" /><line x1="21" y1="21" x2="16.65" y2="16.65" />
              </svg>
              <input
                ref={searchRef}
                type="text"
                role="combobox"
                aria-expanded
                aria-controls={listId}
                aria-activedescendant={rows.length ? `${listId}-${activeIndex}` : undefined}
                aria-autocomplete="list"
                aria-label="Search markets"
                value={query}
                onChange={(e) => { setQuery(e.target.value); setActive(0); }}
                placeholder="Search markets"
                autoComplete="off"
                spellCheck={false}
                className="w-full h-9 bg-surface-2 border border-border rounded-md pl-8 pr-3 text-[13px] text-foreground placeholder:text-dim outline-none"
                style={{ fontFamily: 'var(--font-sans)' }}
              />
            </div>
          </div>
          <div className="grid grid-cols-[minmax(0,1.5fr)_1fr_0.8fr_0.9fr] gap-x-3 px-3 py-1.5 text-[12px] text-dim border-b border-border">
            <span>Perpetuals</span>
            <span className="text-right">Price</span>
            <span className="text-right">24h change</span>
            <span className="text-right">24h volume</span>
          </div>
          <div ref={listRef} id={listId} role="listbox" aria-label="Markets" className="max-h-[320px] overflow-y-auto py-1">
            {rows.map((m, i) => {
              const t = tickers[m.id];
              const ch = t?.change24h ?? 0;
              const current = m.id === market.id;
              const hi = i === activeIndex;
              return (
                <div
                  key={m.id}
                  id={`${listId}-${i}`}
                  data-index={i}
                  role="option"
                  aria-selected={current}
                  onMouseMove={() => { if (!hi) setActive(i); }}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => pick(m)}
                  className={cn(
                    'grid grid-cols-[minmax(0,1.5fr)_1fr_0.8fr_0.9fr] gap-x-3 items-center px-3 h-10 cursor-pointer',
                    hi && 'bg-surface-2',
                  )}
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <TokenLogo symbol={m.base} size={20} />
                    <span className={cn('text-[13px] font-semibold truncate', current ? 'text-primary' : 'text-foreground')}>
                      {m.base}<span className="text-dim font-normal">/{m.quote}</span>
                    </span>
                    <span className="text-[12px] text-dim font-mono shrink-0">{m.maxLeverage}x</span>
                    {current && (
                      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden className="text-primary shrink-0"><polyline points="20 6 9 17 4 12" /></svg>
                    )}
                  </span>
                  <span className="text-right text-[13px] font-mono tabular-nums text-foreground">{t ? formatPrice(t.markPrice, m.priceScale) : '-'}</span>
                  <span className={cn('text-right text-[13px] font-mono tabular-nums', !t ? 'text-dim' : ch >= 0 ? 'text-green' : 'text-red')}>
                    {t ? `${ch >= 0 ? '+' : ''}${ch.toFixed(2)}%` : '-'}
                  </span>
                  <span className="text-right text-[13px] font-mono tabular-nums text-muted">{t ? compactUsd(t.volume24h || 0) : '-'}</span>
                </div>
              );
            })}
            {rows.length === 0 && (
              <div className="py-6 text-center text-[13px] text-dim">No market matches “{query.trim()}”</div>
            )}
          </div>
          <div className="px-3 py-1.5 border-t border-border text-[12px] text-dim flex items-center gap-3">
            <span><kbd>↑</kbd> <kbd>↓</kbd> move</span>
            <span><kbd>Enter</kbd> select</span>
            <span><kbd>Esc</kbd> close</span>
          </div>
        </div>
      )}
    </div>
  );
}
