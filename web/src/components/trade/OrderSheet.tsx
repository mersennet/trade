'use client';
import { useEffect, useRef, useState } from 'react';
import TradeForm from '@/components/trade/TradeForm';
import { useStore } from '@/stores/useStore';
import { cn } from '@/lib/utils';

/**
 * Phone order flow. On the Chart and Book tabs two buttons, Long and Short, sit
 * above the bottom navigation; one tap opens the order form as a bottom sheet
 * over the chart or book, so the price being traded stays on screen.
 *
 * Both are fixed to the viewport and end where the bottom navigation
 * (layout/BottomBar: 3.25rem plus the safe area) begins, never under it. They
 * sit under the header (z-30), so its menus open over them.
 */
const ABOVE_NAV = 'calc(3.25rem + env(safe-area-inset-bottom, 0px))';

/** The strip of the chart or book the open sheet leaves in view, in px (see `keepTop`). */
export const KEEP_STRIP = 88;

/** Height of the Long / Short bar: the tab under it keeps this much room free. */
export const ORDER_BAR_HEIGHT = '3.75rem';

export function OrderBar({ onOpen, focusSide }: {
  onOpen: (side: 'buy' | 'sell') => void;
  /** Set when the sheet was just closed: focus returns to the button that opened it. */
  focusSide?: 'buy' | 'sell' | null;
}) {
  const isSpot = useStore((s) => s.tradeMode === 'spot');
  const buyRef = useRef<HTMLButtonElement>(null);
  const sellRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (focusSide) (focusSide === 'buy' ? buyRef : sellRef).current?.focus({ preventScroll: true });
  }, [focusSide]);
  return (
    <div
      data-order-bar
      className="md:hidden fixed inset-x-0 z-[28] flex items-center gap-2 px-2.5 bg-surface border-t border-border"
      style={{ bottom: ABOVE_NAV, height: ORDER_BAR_HEIGHT }}
    >
      <button
        ref={buyRef} type="button" data-order-bar-side="buy"
        onClick={() => onOpen('buy')}
        className="flex-1 h-11 rounded-md bg-green text-[15px] font-semibold text-[#02120a] active:opacity-90 transition-opacity focus-visible:outline-offset-2!"
      >{isSpot ? 'Buy' : 'Long'}</button>
      <button
        ref={sellRef} type="button" data-order-bar-side="sell"
        onClick={() => onOpen('sell')}
        className="flex-1 h-11 rounded-md bg-red text-[15px] font-semibold text-[#160503] active:opacity-90 transition-opacity focus-visible:outline-offset-2!"
      >{isSpot ? 'Sell' : 'Short'}</button>
    </div>
  );
}

export default function OrderSheet({ onClose, onHeight, keepTop }: {
  onClose: () => void;
  /** The sheet's height in px whenever it changes: the tab behind makes room for it. */
  onHeight?: (px: number) => void;
  /** Viewport y the sheet never rises above, so a strip of the chart or book stays in view. */
  keepTop: number;
}) {
  const market = useStore((s) => s.market);
  const side = useStore((s) => s.trade.side);
  const setTrade = useStore((s) => s.setTrade);
  const isSpot = useStore((s) => s.tradeMode === 'spot');
  const sheetRef = useRef<HTMLDivElement>(null);
  // While the order is being confirmed or sent the side cannot be switched,
  // and the sheet may use the strip it otherwise leaves to the chart or book.
  const [locked, setLocked] = useState(false);

  // Opened by a tap: focus moves into the sheet (not into a field, which would
  // raise the keyboard over the chart before anything was asked).
  useEffect(() => { sheetRef.current?.focus({ preventScroll: true }); }, []);

  // The page behind stays where it is while the sheet is open.
  useEffect(() => {
    const el = document.documentElement;
    const prev = el.style.overflow;
    el.style.overflow = 'hidden';
    return () => { el.style.overflow = prev; };
  }, []);

  // A wider window has the form in its own column: the sheet has no place there.
  useEffect(() => {
    const mq = window.matchMedia('(min-width: 768px)');
    const onChange = () => { if (mq.matches) onClose(); };
    onChange();
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, [onClose]);

  // On-screen keyboard: lift the sheet onto it and fit the space that is left.
  const [keyboard, setKeyboard] = useState<{ inset: number; room: number } | null>(null);
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const measure = () => {
      const inset = Math.round(window.innerHeight - vv.height - vv.offsetTop);
      setKeyboard(inset > 120 ? { inset, room: Math.round(vv.height) } : null);
    };
    measure();
    vv.addEventListener('resize', measure);
    vv.addEventListener('scroll', measure);
    return () => { vv.removeEventListener('resize', measure); vv.removeEventListener('scroll', measure); };
  }, []);

  // The tab behind is told how tall the sheet is (not while the keyboard lifts it).
  const keyboardUp = !!keyboard;
  useEffect(() => {
    const el = sheetRef.current;
    if (!el || !onHeight || keyboardUp || typeof ResizeObserver === 'undefined') return;
    const report = () => onHeight(Math.round(el.getBoundingClientRect().height));
    report();
    const ro = new ResizeObserver(report);
    ro.observe(el);
    return () => ro.disconnect();
  }, [onHeight, keyboardUp]);

  // Swipe down on the handle closes; a short drag springs back.
  const dragStart = useRef<number | null>(null);
  // A drag ends with a click on the handle: that click is not a tap.
  const dragged = useRef(false);
  const [dragY, setDragY] = useState(0);
  // The slide-in plays once, not again each time a drag lets go.
  const [entering, setEntering] = useState(true);
  const endDrag = (close: boolean) => {
    dragStart.current = null;
    if (close) onClose(); else setDragY(0);
  };

  return (
    <div
      ref={sheetRef}
      role="dialog"
      aria-modal="false"
      aria-label={`Order form, ${market.symbol}`}
      tabIndex={-1}
      data-order-sheet
      onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } }}
      className={cn(
        'md:hidden fixed inset-x-0 z-[29] flex flex-col bg-surface border-t border-border rounded-t-xl outline-none',
        entering && 'animate-[slideUp_0.2s_ease-out]',
        dragY === 0 && !entering && 'transition-transform',
      )}
      style={{
        bottom: keyboard ? keyboard.inset : ABOVE_NAV,
        maxHeight: keyboard ? Math.max(200, keyboard.room - 8) : `calc(100dvh - 3.25rem - env(safe-area-inset-bottom, 0px) - ${Math.round(locked ? keepTop - KEEP_STRIP : keepTop)}px)`,
        transform: dragY > 0 ? `translateY(${dragY}px)` : undefined,
      }}
    >
      {/* One row: the side, the handle (tap or swipe down to close) and the close button. */}
      <div className="shrink-0 flex items-center gap-2 px-2.5 py-1.5">
        <div className="flex gap-px bg-background border border-border rounded-md overflow-hidden" role="group" aria-label="Side">
          {(['buy', 'sell'] as const).map((sd) => (
            <button
              key={sd} type="button" data-order-sheet-side={sd}
              aria-pressed={side === sd}
              disabled={locked}
              onClick={() => setTrade({ side: sd })}
              className={cn(
                'px-3.5 h-8 text-[13px] font-semibold transition-colors disabled:cursor-not-allowed focus-visible:-outline-offset-2!',
                locked && side !== sd && 'opacity-40',
                side === sd
                  ? sd === 'buy' ? 'bg-green text-[#02120a]' : 'bg-red text-[#160503]'
                  : 'bg-surface-2 text-dim',
              )}
            >{sd === 'buy' ? (isSpot ? 'Buy' : 'Long') : (isSpot ? 'Sell' : 'Short')}</button>
          ))}
        </div>
        <button
          type="button" data-order-sheet-handle
          aria-label="Close order form"
          title="Tap or swipe down to close"
          onClick={() => { if (dragged.current) { dragged.current = false; return; } onClose(); }}
          onPointerDown={(e) => { dragStart.current = e.clientY; dragged.current = false; setEntering(false); e.currentTarget.setPointerCapture(e.pointerId); }}
          onPointerMove={(e) => {
            if (dragStart.current == null) return;
            const dy = Math.max(0, e.clientY - dragStart.current);
            if (dy > 8) dragged.current = true;
            setDragY(dy);
          }}
          onPointerUp={() => { if (dragStart.current != null && dragged.current) endDrag(dragY > 64); else { dragStart.current = null; setDragY(0); } }}
          onPointerCancel={() => endDrag(false)}
          className="flex-1 h-8 flex items-center justify-center touch-none rounded-md"
        >
          <span className="block w-10 h-1 rounded-full bg-dim/60" aria-hidden />
        </button>
        <button
          type="button" data-order-sheet-close
          onClick={onClose}
          aria-label="Close order form"
          className="shrink-0 w-8 h-8 flex items-center justify-center rounded-md text-dim hover:text-foreground hover:bg-surface-2 transition-colors"
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
            <line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" />
          </svg>
        </button>
      </div>
      {/* The sheet scrolls inside itself; a scroll that reaches its end stops here. */}
      <div data-order-sheet-scroll className="flex-1 min-h-0 overflow-y-auto overscroll-contain border-t border-border">
        <TradeForm variant="sheet" onTicketLock={setLocked} />
      </div>
    </div>
  );
}
