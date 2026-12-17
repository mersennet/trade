'use client';
import { useState, useEffect, useLayoutEffect, useRef, useCallback, useSyncExternalStore } from 'react';
import MarketBar from '@/components/trade/MarketBar';
import MarketLoader from '@/components/trade/MarketLoader';
import Chart from '@/components/trade/Chart';
import OrderBook from '@/components/trade/OrderBook';
import TradeForm from '@/components/trade/TradeForm';
import OrderSheet, { OrderBar, ORDER_BAR_HEIGHT, KEEP_STRIP } from '@/components/trade/OrderSheet';
import PositionsTable from '@/components/trade/PositionsTable';
import AccountPanel from '@/components/trade/AccountPanel';
import PrivacyPanel from '@/components/trade/PrivacyPanel';
import GettingStarted from '@/components/trade/GettingStarted';
import Disclosure from '@/components/trade/Disclosure';
import InstallPrompt from '@/components/trade/InstallPrompt';
import SprintStanding from '@/components/trade/SprintStanding';
import ReferralConfirm from '@/components/shared/ReferralConfirm';
import OnboardingTour from '@/components/trade/OnboardingTour';
import { useBrackets } from '@/hooks/useBrackets';
import { useConditionalOrders } from '@/hooks/useConditionalOrders';
import { usePriceAlerts } from '@/hooks/usePriceAlerts';
import { useAccountEvents } from '@/hooks/useAccountEvents';
import { cn, formatPrice } from '@/lib/utils';
import { useStore, readLastMarket, defaultMarket } from '@/stores/useStore';
import { api } from '@/lib/api';

type MobileTab = 'chart' | 'book' | 'trade' | 'positions';

// False on the server and while hydrating, true after: gates what is read from browser storage.
const subscribeNever = () => () => {};

const MOBILE_TABS: { key: MobileTab; label: string; icon: React.ReactNode }[] = [
  {
    key: 'chart',
    label: 'Chart',
    icon: (
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M3 3v18h18" /><path d="m19 9-5 5-4-4-3 3" />
      </svg>
    ),
  },
  {
    key: 'book',
    label: 'Book',
    icon: (
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <rect x="3" y="3" width="7" height="18" rx="1" /><rect x="14" y="3" width="7" height="18" rx="1" />
      </svg>
    ),
  },
  {
    key: 'trade',
    label: 'Trade',
    icon: (
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <circle cx="12" cy="12" r="10" /><path d="M12 6v6l4 2" />
      </svg>
    ),
  },
  {
    key: 'positions',
    label: 'Positions',
    icon: (
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M3 3h18v18H3z" /><path d="M3 9h18M3 15h18M9 3v18" />
      </svg>
    ),
  },
];

export default function TradePage() {
  const [mobileTab, setMobileTab] = useState<MobileTab>('chart');
  // Phone: on the Chart and Book tabs Long and Short sit above the bottom
  // navigation and open the order form as a sheet over the chart or book.
  const sheetTab = mobileTab === 'chart' || mobileTab === 'book';
  const [sheetOpen, setSheetOpen] = useState(false);
  const [sheetReturnFocus, setSheetReturnFocus] = useState<'buy' | 'sell' | null>(null);
  // The tab behind the sheet shrinks to the room above it, so the chart re-fits
  // and the book stays centred on the spread instead of sitting under the sheet.
  const [sheetHeight, setSheetHeight] = useState(0);
  const [sheetKeepTop, setSheetKeepTop] = useState(0);
  const mobilePanelRef = useRef<HTMLDivElement>(null);
  const openSheet = (side: 'buy' | 'sell') => {
    useStore.getState().setTrade({ side });
    setSheetReturnFocus(null);
    setSheetHeight(0);
    // A strip of the tab stays in view above the sheet.
    setSheetKeepTop((mobilePanelRef.current?.getBoundingClientRect().top ?? 190) + KEEP_STRIP);
    setSheetOpen(true);
  };
  // With the sheet open, the chart gives its toolbar rows (about 100 px on a
  // phone) to the plot: the wrapper is lifted by the toolbar's height and the
  // panel clips it. The toolbar is found by shape (the chart's first block, with
  // buttons and no canvas); anything else leaves the chart as it is. A proper
  // switch belongs in Chart.tsx.
  const chartWrapRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const wrap = chartWrapRef.current;
    if (!wrap || !sheetOpen || mobileTab !== 'chart') return;
    const bar = wrap.firstElementChild?.firstElementChild as HTMLElement | null;
    if (!bar || !bar.querySelector('button') || bar.querySelector('canvas')) return;
    const apply = () => {
      const h = bar.offsetHeight;
      const lift = h > 0 && h <= 160 ? h : 0;
      wrap.style.marginTop = lift ? `-${lift}px` : '';
      wrap.style.height = lift ? `calc(100% + ${lift}px)` : '';
      bar.inert = lift > 0;
    };
    apply();
    window.addEventListener('resize', apply);
    return () => {
      window.removeEventListener('resize', apply);
      wrap.style.marginTop = '';
      wrap.style.height = '';
      bar.inert = false;
    };
  }, [sheetOpen, mobileTab]);
  const closeSheet = useCallback(() => {
    setSheetReturnFocus(useStore.getState().trade.side);
    setSheetOpen(false);
  }, []);
  // The Trade and Positions tabs take the whole panel: the sheet goes away
  // (also when a Deposit or first-order request switches the tab).
  const goTab = useCallback((tab: MobileTab) => {
    if (tab !== 'chart' && tab !== 'book') { setSheetOpen(false); setSheetReturnFocus(null); }
    setMobileTab(tab);
  }, []);
  // Which market opens: a first visit gets BTC/USD (the store default); after
  // that, the market this browser last had selected. A market picked on another
  // page in this session (Markets, Portfolio) is already both in the store and
  // remembered, so it wins. Runs before the first paint, after hydration.
  useLayoutEffect(() => {
    const last = readLastMarket();
    const st = useStore.getState();
    if (last && last.id !== st.market.id) st.setMarket(last);
    // A remembered (or default) market the chain no longer lists under that id
    // falls back to the same symbol, then BTC/USD, then the first market.
    let alive = true;
    api.getMarkets().then(({ markets }) => {
      if (!alive || !markets?.length) return;
      const cur = useStore.getState().market;
      if (markets.some((m) => m.id === cur.id && m.symbol === cur.symbol)) return;
      const next = markets.find((m) => m.symbol === cur.symbol)
        ?? markets.find((m) => m.symbol === defaultMarket.symbol)
        ?? markets[0];
      useStore.getState().setMarket(next);
    }).catch(() => { /* the list is unavailable: keep the market as it is */ });
    return () => { alive = false; };
  }, []);
  // The header's Deposit button lands here from any page: on a phone the
  // account panel lives in the Trade tab, so switch to it (the panel then
  // scrolls itself into view and opens in deposit mode).
  const depositRequestTs = useStore((s) => s.depositRequestTs);
  const firstOrderRequestTs = useStore((s) => s.firstOrderRequestTs);
  useEffect(() => {
    if (firstOrderRequestTs) goTab('trade');
  }, [firstOrderRequestTs, goTab]);
  useEffect(() => {
    if (depositRequestTs) goTab('trade');
  }, [depositRequestTs, goTab]);
  // First visit on a phone: open on the Trade tab, where the connect / faucet /
  // deposit checklist lives, instead of a chart with nothing to do. Returning
  // visitors (a wallet session or a finished checklist) keep the chart.
  useEffect(() => {
    if (typeof window === 'undefined' || window.matchMedia('(min-width: 768px)').matches) return;
    if (sessionStorage.getItem('mersennet-trade_mobile_landed')) return;
    const t = setTimeout(() => {
      const st = useStore.getState();
      const hasWallet = !!st.wallet.address;
      const done = hasWallet && localStorage.getItem(`mersennet-trade_onboarding_done_${st.wallet.address!.toLowerCase()}`) === '1';
      if (!hasWallet || !done) goTab('trade');
      sessionStorage.setItem('mersennet-trade_mobile_landed', '1');
    }, 700);
    return () => clearTimeout(t);
  }, [goTab]);
  // The faucet's "Place your first trade" CTA links to /trade?deposit=1:
  // open the account panel in deposit mode so claim → deposit is one motion.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const q = new URLSearchParams(window.location.search);
    if (q.get('deposit') === '1') {
      useStore.getState().requestDeposit();
      window.history.replaceState(null, '', '/trade');
    }
  }, []);
  const { market, tickers } = useStore();
  // Desktop: the positions panel folded down to its tab bar (remembered). The
  // stored choice applies after hydration, before the first paint.
  const storedFolded = useStore((s) => s.bottomPanelFolded);
  const setBottomPanelFolded = useStore((s) => s.setBottomPanelFolded);
  const hydrated = useSyncExternalStore(subscribeNever, () => true, () => false);
  const folded = hydrated && storedFolded;
  const privacyForkActive = useStore((s) => s.privacyForkActive);
  // Phone: the terminal ends exactly at the bottom navigation, whatever strips
  // sit above it (the announcement bar is not part of the fixed 2.75rem the
  // class below assumes). Without this the last ~30 px of the order sheet,
  // where the submit bar sticks, sat under the navigation until the page was
  // scrolled. Desktop keeps its flex layout.
  const rootRef = useRef<HTMLDivElement>(null);
  const [phoneTop, setPhoneTop] = useState<number | null>(null);
  useLayoutEffect(() => {
    const el = rootRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const measure = () => {
      const phone = !window.matchMedia('(min-width: 768px)').matches;
      const top = phone ? Math.max(0, Math.round(el.getBoundingClientRect().top + window.scrollY)) : null;
      setPhoneTop((prev) => (prev === top ? prev : top));
    };
    measure();
    // A strip appearing or being dismissed changes the document's height.
    const ro = new ResizeObserver(measure);
    ro.observe(document.body);
    window.addEventListener('resize', measure);
    return () => { ro.disconnect(); window.removeEventListener('resize', measure); };
  }, []);
  // Watch TP/SL brackets and fire signed closing orders when triggers cross.
  useBrackets();
  useConditionalOrders();
  // Watch price alerts and notify on crossings.
  usePriceAlerts();
  useAccountEvents();

  useEffect(() => {
    const ticker = tickers[market.id];
    if (ticker?.markPrice) {
      document.title = `${formatPrice(ticker.markPrice, market.priceScale)} | ${market.base} | Mersennet Trade`;
    } else {
      document.title = `${market.base} | Mersennet Trade`;
    }
    return () => { document.title = 'Mersennet Trade | Decentralized Perpetual Exchange'; };
  }, [market, tickers]);

  return (
    // Desktop height subtracts header (3rem) + status line (1.5rem).
    <div
      ref={rootRef}
      style={phoneTop != null ? { height: `calc(100dvh - ${phoneTop}px - 3.25rem)` } : undefined}
      className="relative flex flex-col h-[calc(100dvh-2.75rem-3.25rem)] md:h-auto md:flex-1 md:min-h-0 md:-mb-6 overflow-hidden"
    >
      <MarketLoader />
      <OnboardingTour />
      <div data-tour="market-bar">
        <MarketBar />
      </div>

      {/* Mobile tab bar */}
      <div className="flex md:hidden bg-surface border-b border-border shrink-0">
        {MOBILE_TABS.map((tab) => (
          <button
            key={tab.key}
            onClick={() => goTab(tab.key)}
            className={cn(
              'flex-1 flex items-center justify-center gap-1.5 py-2.5 text-[11px] font-medium transition-colors touch-manipulation',
              mobileTab === tab.key
                ? 'text-primary border-b-2 border-primary bg-primary/[0.03]'
                : 'text-dim active:text-muted'
            )}
          >
            <span className={cn(mobileTab === tab.key && 'text-primary')}>{tab.icon}</span>
            {tab.label}
          </button>
        ))}
      </div>

      {/* Two occasional one-line notes: installing the app (phone), and the
          weekly sprint standing (phone: here; desktop: in the status line). */}
      <InstallPrompt />
      <SprintStanding />

      {/* Mobile layout — chart/book/positions swap. The Trade tab is a sheet
          that takes the panel: market context (price, change) is already in the
          MarketBar above, and the chart strip that used to peek out behind the
          sheet showed only its toolbar, never the plot. */}
      <div
        ref={mobilePanelRef}
        className="flex-1 md:hidden min-h-0 overflow-hidden relative"
        // Room for the Long / Short bar, or the open sheet, fixed over the bottom of these two tabs.
        style={sheetTab ? { paddingBottom: sheetOpen && sheetHeight > 0 ? sheetHeight : ORDER_BAR_HEIGHT } : undefined}
      >
        {mobileTab === 'chart' && (
          // The chart's plot asks for 300 px at least; on a phone it takes the room
          // there is (less under the Long / Short bar or the sheet) instead of being cut off.
          <div ref={chartWrapRef} className="h-full [&_.min-h-\[300px\]]:min-h-0"><Chart /></div>
        )}
        {mobileTab === 'book' && (
          <div className="h-full overflow-hidden"><OrderBook /></div>
        )}
        {mobileTab === 'positions' && (
          <div className="h-full overflow-hidden"><PositionsTable /></div>
        )}
        {mobileTab === 'trade' && (
          <div className="absolute inset-0 z-30 flex flex-col bg-surface animate-[slideUp_0.2s_ease-out]">
            <div className="flex-1 overflow-y-auto pb-[env(safe-area-inset-bottom)]">
              <ReferralConfirm /><GettingStarted /><TradeForm /><AccountPanel /><PrivacyPanel />
            </div>
          </div>
        )}
      </div>

      {sheetTab && !sheetOpen && <OrderBar onOpen={openSheet} focusSide={sheetReturnFocus} />}
      {sheetTab && sheetOpen && <OrderSheet onClose={closeSheet} onHeight={setSheetHeight} keepTop={sheetKeepTop} />}

      {/* Desktop layout: 1 px shared borders, no rounded corners on inner panels.
          Left: the chart and the order book (from 1700 px also the recent trades)
          over the positions panel, which spans them and folds down to its tab
          bar. Right: the order column, the full height of both rows.
          The terminal runs 24 px under the fixed status line (md:-mb-6 above),
          which is what the order form's sticky submit bar is set for: the left
          region stops at the status line (mb-6) and the order column ends its
          content there (pb-6). */}
      <div className="hidden md:flex flex-1 min-h-0 border-t border-border gap-px bg-border">
        <div className="trade-grid flex-1 min-w-0 min-h-0 mb-6" data-folded={folded ? '' : undefined}>
          {/* The plot asks for 300 px at least; in a short window it takes the room there is. */}
          <div className="[grid-area:chart] min-w-0 min-h-0 bg-surface overflow-hidden [&_.min-h-\[300px\]]:min-h-0">
            <Chart />
          </div>
          <div className="[grid-area:book] min-w-0 min-h-0 bg-surface overflow-hidden">
            <OrderBook splitWide />
          </div>
          <div className="[grid-area:panel] min-w-0 min-h-0 bg-surface overflow-hidden" data-tour="positions">
            <PositionsTable folded={folded} onFoldChange={setBottomPanelFolded} />
          </div>
        </div>
        <div className="w-[280px] lg:w-[320px] shrink-0 min-h-0 overflow-y-auto bg-surface flex flex-col pb-6" data-order-column>
          <ReferralConfirm />
          <GettingStarted />
          <TradeForm />
          <AccountPanel compact />
          <Disclosure title={privacyForkActive ? 'Privacy' : 'Privacy (pre-fork)'} className="border-t border-border">
            <PrivacyPanel hideHeading />
          </Disclosure>
        </div>
      </div>
    </div>
  );
}
