'use client';
import { useState, useEffect, useLayoutEffect, useRef } from 'react';
import MarketBar from '@/components/trade/MarketBar';
import MarketLoader from '@/components/trade/MarketLoader';
import Chart from '@/components/trade/Chart';
import OrderBook from '@/components/trade/OrderBook';
import TradeForm from '@/components/trade/TradeForm';
import PositionsTable from '@/components/trade/PositionsTable';
import AccountPanel from '@/components/trade/AccountPanel';
import PrivacyPanel from '@/components/trade/PrivacyPanel';
import GettingStarted from '@/components/trade/GettingStarted';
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
    if (firstOrderRequestTs) setMobileTab('trade');
  }, [firstOrderRequestTs]);
  useEffect(() => {
    if (depositRequestTs) setMobileTab('trade');
  }, [depositRequestTs]);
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
      if (!hasWallet || !done) setMobileTab('trade');
      sessionStorage.setItem('mersennet-trade_mobile_landed', '1');
    }, 700);
    return () => clearTimeout(t);
  }, []);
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
      document.title = `${formatPrice(ticker.markPrice)} | ${market.base} | Mersennet Trade`;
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
            onClick={() => setMobileTab(tab.key)}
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

      {/* Mobile layout — chart/book/positions swap. The Trade tab is a sheet
          that takes the panel: market context (price, change) is already in the
          MarketBar above, and the chart strip that used to peek out behind the
          sheet showed only its toolbar, never the plot. */}
      <div className="flex-1 md:hidden min-h-0 overflow-hidden relative">
        {mobileTab === 'chart' && (
          <div className="h-full"><Chart /></div>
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

      {/* Desktop layout - seamless grid with 1px shared borders, no rounded corners on inner panels */}
      <div className="hidden md:grid flex-1 min-h-0 border-t border-border gap-px bg-border" style={{ gridTemplateColumns: 'minmax(0, 1fr) 240px 280px' }}>
        <div className="flex flex-col gap-px min-h-0 min-w-0">
          <div className="flex-1 min-h-[200px] bg-surface">
            <Chart />
          </div>
          <div className="h-[200px] lg:h-[240px] bg-surface shrink-0" data-tour="positions">
            <PositionsTable />
          </div>
        </div>
        <div className="min-h-0 min-w-0 bg-surface overflow-hidden">
          <OrderBook />
        </div>
        <div className="min-h-0 min-w-0 overflow-y-auto bg-surface flex flex-col gap-px">
          <ReferralConfirm />
          <GettingStarted />
          <TradeForm />
          <AccountPanel />
          <PrivacyPanel />
        </div>
      </div>
    </div>
  );
}
