'use client';
import { knownScale } from '@/lib/priceScale';
import DailyResult from '@/components/shared/DailyResult';
import { useState, useEffect, useCallback, useMemo } from 'react';
import { cn, formatNumber, formatPoints, formatPrice, formatUsd, formatSize } from '@/lib/utils';
import { useWallet } from '@/hooks/useWallet';
import { api, type PortfolioMarginData, type TraderProfile, type Market, type Ticker, type AccountSummary, type AccountHistory, type ResultPoint, type ResultRange, type Trade, walletFill } from '@/lib/api';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useStore } from '@/stores/useStore';
import TokenLogo from '@/components/TokenLogo';
import EmptyState, { SkeletonRows } from '@/components/shared/EmptyState';
import EquityCurve from '@/components/shared/EquityCurve';
import { RESULT_RANGES, RESULT_TOOLTIP, formatReturn, formatSigned, historyStartText, periodResult, rangeCaption, rangeMs, returnOnDeposits } from '@/lib/pnl';
import { useToast } from '@/components/shared/Toast';
import { startPoll } from '@/lib/poll';
import { readVault, type VaultOnChain } from '@/lib/makerVault';

function HealthGauge({ factor }: { factor: number }) {
  // No margin in use: there is nothing to be healthy or at risk (it read "0.00" in red).
  if (!(typeof factor === 'number' && isFinite(factor) && factor > 0)) {
    return (
      <div className="w-full">
        <p className="text-[10px] text-dim uppercase tracking-wider font-medium mb-1.5">Health factor</p>
        <p className="text-sm text-foreground">No margin in use</p>
      </div>
    );
  }
  const f = factor;
  const clampedFactor = Math.min(Math.max(f, 0), 5);
  const pct = (clampedFactor / 5) * 100;
  const color = f >= 3 ? 'text-green' : f >= 1.5 ? 'text-yellow' : 'text-red';
  const bgColor = f >= 3 ? 'bg-green' : f >= 1.5 ? 'bg-yellow' : 'bg-red';
  const status = f >= 3 ? 'Healthy' : f >= 1.5 ? 'Warning' : f > 0 ? 'At risk' : '-';

  return (
    <div className="flex items-center gap-4">
      <div className="relative w-24 h-12 overflow-hidden shrink-0">
        <div className="absolute inset-0 rounded-t-full border-[3px] border-surface-2" style={{ borderBottom: 'none' }} />
        <div
          className={cn('absolute bottom-0 left-0 right-0 rounded-t-full transition-all duration-700', bgColor)}
          style={{ height: `${pct}%`, opacity: 0.18 }}
        />
        <div className="absolute inset-0 flex items-end justify-center pb-0.5">
          <span className={cn('text-lg font-bold font-mono leading-none', color)}>{f.toFixed(2)}</span>
        </div>
      </div>
      <div className="flex flex-col gap-1">
        <span className="text-[10px] uppercase tracking-wider text-dim leading-none">Health Factor</span>
        <span className={cn('text-[12px] font-semibold leading-none', color)}>{status}</span>
      </div>
    </div>
  );
}

// Fills export: built in the browser from GET /trades/user/:address, 500 rows a page.
const EXPORT_PAGE = 500;
const EXPORT_CAP = 10_000;

/**
 * The wallet's fills as CSV, newest first. Side is the wallet's own side
 * (walletFill). Notional is price
 * times size at the market's USD-quoted price. The API has no transaction hash
 * for a fill, so the block is given instead. A capped file says so in its last line.
 */
function fillsCsv(address: string, fills: Trade[], symbols: Map<number, string>, capped: boolean): string {
  const cell = (v: string | number) => { const t = String(v); return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
  const plain = (n: number) => (Number.isFinite(n) ? String(Number(n.toFixed(8))) : '');
  const lines = ['Date (UTC),Market,Side,Price,Size,Notional (USD),Role,Block'];
  for (const f of fills) {
    const { side, role } = walletFill(f, address);
    const when = new Date(f.time);
    const date = Number.isNaN(when.getTime()) ? String(f.time) : when.toISOString().slice(0, 19).replace('T', ' ');
    const price = Number(f.price);
    const size = Number(f.size);
    lines.push([date, symbols.get(Number(f.marketId)) ?? `Market ${f.marketId}`, side, plain(price), plain(size), plain(price * size), role, f.block].map(cell).join(','));
  }
  if (capped) lines.push(`Capped at ${EXPORT_CAP} rows: older fills are not in this file.`);
  return lines.join('\n') + '\n';
}

function StatCard({ label, value, valueClass }: { label: string; value: string; valueClass?: string }) {
  return (
    <div className="bg-surface border border-border rounded-xl p-3.5">
      <p className="text-[10px] text-dim uppercase tracking-wider font-medium mb-1.5">{label}</p>
      <p className={cn('text-[17px] font-mono font-semibold tabular-nums leading-none', valueClass ?? 'text-foreground')}>{value}</p>
    </div>
  );
}

export default function PortfolioPage() {
  const { address, isConnected, connect } = useWallet();
  const [data, setData] = useState<PortfolioMarginData | null>(null);
  const [loading, setLoading] = useState(true);
  const [profile, setProfile] = useState<TraderProfile | null>(null);
  const [summary, setSummary] = useState<AccountSummary | null>(null);
  // The address whose summary call has answered or failed (the snapshot stands in only after that).
  const [summaryDoneFor, setSummaryDoneFor] = useState<string | null>(null);
  const [history, setHistory] = useState<AccountHistory | null>(null);
  const [vault, setVault] = useState<VaultOnChain | null>(null);
  const [range, setRange] = useState<ResultRange>('all');
  // null: idle; a number: fills read so far by a running export.
  const [exporting, setExporting] = useState<number | null>(null);
  const { toast } = useToast();

  const exportFills = useCallback(async () => {
    if (!address || exporting != null) return;
    setExporting(0);
    try {
      const symbols = new Map<number, string>();
      await api.getMarkets().then((r) => { for (const m of r.markets || []) symbols.set(m.id, m.symbol); }).catch(() => {});
      const seen = new Set<string>();
      const fills: Trade[] = [];
      let capped = false;
      for (let offset = 0; ; offset += EXPORT_PAGE) {
        const page = (await api.getUserTrades(address, EXPORT_PAGE, offset)).trades || [];
        // A fill stored while paging shifts the offsets by one: no row twice.
        for (const f of page) { const id = String(f.id); if (!seen.has(id)) { seen.add(id); fills.push(f); } }
        setExporting(Math.min(fills.length, EXPORT_CAP));
        if (page.length < EXPORT_PAGE) break;
        if (fills.length >= EXPORT_CAP) {
          capped = fills.length > EXPORT_CAP
            || ((await api.getUserTrades(address, 1, offset + EXPORT_PAGE).catch(() => ({ trades: [] as Trade[] }))).trades || []).length > 0;
          break;
        }
      }
      if (fills.length === 0) { toast('No fills to export yet', 'info'); return; }
      const rows = fills.slice(0, EXPORT_CAP);
      const url = URL.createObjectURL(new Blob([fillsCsv(address, rows, symbols, capped)], { type: 'text/csv;charset=utf-8' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = `mersennet-fills-${address.slice(0, 8).toLowerCase()}-${new Date().toISOString().slice(0, 10)}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      toast(capped ? `Exported the newest ${EXPORT_CAP.toLocaleString('en-US')} fills (the file is capped there)` : `Exported ${rows.length.toLocaleString('en-US')} fills`, 'success');
    } catch (e) {
      toast(`Export failed: ${(e as Error).message || 'the fills could not be read'}`, 'error');
    } finally {
      setExporting(null);
    }
  }, [address, exporting, toast]);

  const refresh = useCallback(async () => {
    if (!address) return;
    readVault(address).then(setVault).catch(() => {});
    try {
      const res = await api.getPortfolioMargin(address);
      setData(res);
    } catch (e) {
      console.error('[portfolio] load error:', e);
    } finally {
      setLoading(false);
    }
  }, [address]);

  useEffect(() => {
    refresh();
    if (address) {
      api.getTraderProfile(address).then(setProfile).catch(() => {});
      // The same call as the account page, so "Result" here is the number shown there.
      api.getAccountSummary(address).then(setSummary).catch(() => {}).finally(() => setSummaryDoneFor(address));
      api.getAccountHistory(address).then(setHistory).catch(() => {});
      return startPoll(refresh, 10000);
    }
  }, [refresh, address]);

  // Trading performance: the exchange result (equity on the order book plus
  // withdrawals minus deposits). Live from the account summary; the hourly
  // snapshots draw the line, and stand in for the figure if the summary fails.
  const perf = useMemo(() => {
    const mine = (a?: string | null) => !!a && !!address && a.toLowerCase() === address.toLowerCase();
    const exchange = mine(summary?.address) ? summary?.products.find((p) => p.key === 'exchange') : undefined;
    const recorded = mine(history?.address) ? history : null;
    const live = exchange && exchange.mrsn != null ? exchange.mrsn : null;
    // Until the summary has answered nothing is shown: the figure must not jump from
    // the last snapshot (up to 10 minutes old) to the live one a moment later.
    const fallback = summaryDoneFor === address ? recorded?.latest ?? null : null;
    const result = live ?? fallback?.result ?? null;
    const deposited = (live != null ? exchange?.detail?.deposited : undefined) ?? fallback?.deposited ?? null;
    const points = recorded?.points ?? [];
    // The line ends on the figure in the header: the live result is its last point.
    let withLive: ResultPoint[] = points;
    if (live != null && summary && points.length > 0) {
      const at = new Date(summary.updatedAt).getTime();
      const newest = Math.max(...points.map((pt) => new Date(pt.time).getTime()).filter(Number.isFinite));
      if (Number.isFinite(at) && at > newest) withLive = [...points, { time: new Date(at).toISOString(), result: live }];
    }
    // The chosen range: the change since its start (all time: the result itself) and its line.
    const ranged = periodResult(withLive, rangeMs(range));
    return { result, returnPct: returnOnDeposits(result, deposited), points, ranged };
  }, [summary, summaryDoneFor, history, address, range]);

  if (!isConnected) {
    return (
      <div className="page-shell space-y-4">
        <header className="mb-2">
          <h1 className="page-title">Portfolio</h1>
          <p className="page-sub">Unified view of positions, collateral, and margin</p>
        </header>
        <div className="bg-surface border border-border rounded-xl p-6 md:p-8 flex flex-col md:flex-row items-start md:items-center gap-5">
          <div className="flex-1">
            <p className="text-sm text-foreground font-semibold">Connect a wallet to see your portfolio</p>
            <p className="text-xs text-dim mt-1 leading-relaxed">
              Equity, unrealized PnL, margin usage, open positions and orders, collateral by asset and your trading result, all read from the chain.
              New here? <Link href="/faucet" className="text-primary hover:underline">Claim testnet MRSN</Link>, deposit it as collateral from the account panel, and place a first order on <Link href="/trade" className="text-primary hover:underline">Trade</Link>.
            </p>
          </div>
          <button
            onClick={() => { connect().catch(() => {}); }}
            className="px-5 h-9 premium-gradient text-black rounded-lg text-[11.5px] font-semibold transition-all hover:brightness-110 shrink-0"
          >
            Connect Wallet
          </button>
        </div>
        <PortfolioPreview />
      </div>
    );
  }

  const upnlTotal = (data?.positions ?? []).reduce((s, p) => s + (p.unrealizedPnl || 0), 0);

  return (
    <div className="page-shell space-y-5">
      {/* Header — left-aligned, with margin-mode segmented control on the right */}
      <header className="flex items-end justify-between flex-wrap gap-3">
        <div>
          <h1 className="page-title">Portfolio</h1>
          <p className="page-sub">Unified view of positions, collateral, and margin</p>
        </div>
        {/* The chain keeps one cross-margin account per wallet, in MRSN: every position
            draws on the same collateral. There is no isolated or portfolio mode to pick. */}
        <div className="flex items-center flex-wrap gap-2">
          <button
            onClick={exportFills}
            disabled={exporting != null}
            data-testid="export-fills"
            title={`Your fills as a CSV file: date, market, side, price, size, notional, maker or taker. The newest ${EXPORT_CAP.toLocaleString('en-US')} at most.`}
            className="px-3 py-1.5 text-xs font-medium text-foreground border border-border rounded-md bg-surface hover:border-primary transition-colors disabled:opacity-60"
          >
            {exporting == null ? 'Export CSV' : <>Reading fills <span className="font-mono">{exporting.toLocaleString('en-US')}</span></>}
          </button>
          <span className="px-3 py-1.5 text-xs font-medium text-dim border border-border rounded-md bg-surface-2" title="One cross-margin account per wallet, collateral in MRSN">
            Cross margin · MRSN
          </span>
        </div>
      </header>

      {loading ? (
        <div className="bg-surface border border-border rounded-xl py-4">
          <SkeletonRows rows={5} />
        </div>
      ) : !data ? (
        <div className="bg-surface border border-border rounded-xl">
          <EmptyState
            label="No portfolio data"
            hint="Connect a wallet and place a trade to build your portfolio"
          />
        </div>
      ) : (
        <>
          {/* Overview row: 4 stat cards + health gauge card */}
          <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
            <StatCard label="Total Collateral" value={`${formatNumber(data.totalCollateral ?? 0)} MRSN`} />
            <StatCard
              label="Margin Used"
              value={`${formatNumber(data.totalMarginUsed ?? 0)} MRSN`}
              valueClass="text-yellow"
            />
            <StatCard
              label="Available Margin"
              value={`${formatNumber(data.availableMargin ?? 0)} MRSN`}
              valueClass="text-green"
            />
            <StatCard
              label="Margin Ratio"
              value={`${((data.marginRatio ?? 0) * 100).toFixed(2)}%`}
              valueClass={(data.marginRatio ?? 0) < 0.8 ? 'text-green' : 'text-red'}
            />
            <div className="col-span-2 lg:col-span-1 bg-surface border border-border rounded-xl p-3.5 flex items-center">
              <HealthGauge factor={data.healthFactor ?? 0} />
            </div>
          </div>

          {/* Trading performance: the exchange result, its return on deposits, and
              the wallet's volume and trade count from the leaderboard. Shown once the
              wallet has traded (only those wallets have a result history). */}
          {(() => {
            const all = (profile && profile.address.toLowerCase() === (address || '').toLowerCase() && profile.stats?.['alltime']) || null;
            const trades = Number(all?.trade_count ?? 0);
            if (perf.result == null || (trades <= 0 && perf.points.length === 0)) return null;
            const { result, returnPct, points, ranged } = perf;
            const change = ranged.value;
            return (
              <div className="bg-surface border border-border rounded-xl p-4" data-testid="trading-performance">
                <div className="flex items-center justify-between mb-3 flex-wrap gap-2">
                  <h3 className="text-[11px] font-semibold text-foreground uppercase tracking-wider">Trading Performance</h3>
                  <div className="flex items-center flex-wrap gap-x-4 gap-y-1 text-xs">
                    <span className="text-dim cursor-help" title={RESULT_TOOLTIP}>Result <span className={cn('font-mono font-semibold', result >= 0 ? 'text-green' : 'text-red')}>{formatSigned(result)} MRSN</span></span>
                    <span className="text-dim cursor-help" title="The result as a percentage of everything you deposited">Return on deposits <span className={cn('font-mono', returnPct == null || returnPct === 0 ? 'text-foreground' : returnPct > 0 ? 'text-green' : 'text-red')}>{formatReturn(returnPct)}</span></span>
                    <span className="text-dim" title="Notional traded at USD-quoted prices">Volume <span className="font-mono text-foreground">{formatUsd(Number(all?.volume ?? 0))}</span></span>
                    <span className="text-dim">Trades <span className="font-mono text-foreground">{formatPoints(trades)}</span></span>
                  </div>
                </div>
                <div className="flex items-center justify-between flex-wrap gap-x-4 gap-y-2 mb-2">
                  <div className="flex items-center gap-1" role="group" aria-label="Range of the result chart">
                    {RESULT_RANGES.map((r) => (
                      <button
                        key={r.key}
                        onClick={() => setRange(r.key)}
                        aria-pressed={range === r.key}
                        data-testid={`range-${r.key}`}
                        className={cn(
                          'px-3 py-1 text-xs font-mono rounded-md border transition-colors',
                          range === r.key ? 'bg-primary/10 text-primary border-primary/20' : 'text-dim border-transparent hover:text-muted'
                        )}
                      >{r.label}</button>
                    ))}
                  </div>
                  <p className="text-xs text-dim" data-testid="range-change">
                    {rangeCaption(range, ranged)}{' '}
                    <span className={cn('font-mono font-semibold', change == null || change === 0 ? 'text-foreground' : change > 0 ? 'text-green' : 'text-red')}>
                      {formatSigned(change)}{change != null && ' MRSN'}
                    </span>
                  </p>
                </div>
                {ranged.curve.length >= 2 ? (
                  <>
                    <EquityCurve data={ranged.curve} height={160} flows={history?.flows} />
                    <DailyResult curve={ranged.curve} />
                  </>
                ) : (
                  <p className="text-xs text-dim py-6 text-center">{historyStartText(points)}</p>
                )}
                <p className="text-[10px] text-dim mt-2">{RESULT_TOOLTIP}</p>
              </div>
            );
          })()}

          {/* Collateral Breakdown */}
          <div className="bg-surface border border-border rounded-xl overflow-hidden">
            <div className="px-4 py-2.5 border-b border-border flex items-center justify-between">
              <h3 className="text-[11px] font-semibold text-foreground uppercase tracking-wider">Collateral Breakdown</h3>
            </div>
            <div className={cn('grid grid-cols-1 divide-y md:divide-y-0 md:divide-x divide-border', vault && vault.myShares > 0 ? 'md:grid-cols-3' : 'md:grid-cols-2')}>
              <div className="p-4">
                <h4 className="text-[10px] text-dim uppercase tracking-wider font-medium mb-3">Perp Margin</h4>
                <div className="space-y-2">
                  <Row label="MRSN Deposited" value={`${formatNumber(data.totalCollateral ?? 0)} MRSN`} />
                  <Row
                    label="Unrealized PnL"
                    value={`${upnlTotal >= 0 ? '+' : '−'}${formatNumber(Math.abs(upnlTotal))} MRSN`}
                    valueClass={upnlTotal >= 0 ? 'text-green' : 'text-red'}
                  />
                  <div className="h-px bg-border my-2" />
                  <Row
                    label="Account Equity"
                    labelClass="text-foreground font-medium"
                    value={`${formatNumber((data.totalCollateral ?? 0) + upnlTotal)} MRSN`}
                    valueClass="text-foreground font-medium"
                  />
                </div>
              </div>

              {vault && vault.myShares > 0 && (
                <div className="p-4">
                  <h4 className="text-[10px] text-dim uppercase tracking-wider font-medium mb-3">Maker vault</h4>
                  <div className="space-y-2">
                    <Row label="mvMRSN shares" value={formatNumber(vault.myShares, 4)} />
                    <Row label="Value at NAV" value={`${formatNumber(vault.myValue, 2)} MRSN`} valueClass="text-foreground font-medium" />
                    <Row label="Share price" value={`${vault.sharePrice.toFixed(6)} MRSN`} valueClass={vault.sharePrice >= 1 ? 'text-green' : 'text-red'} />
                    <Link href="/vault" className="inline-block text-[11px] text-primary hover:underline">Manage on the Vault page →</Link>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Positions table — with paired logos */}
          <div className="bg-surface border border-border rounded-xl overflow-hidden">
            <div className="px-4 py-2.5 border-b border-border flex items-center justify-between">
              <h3 className="text-[11px] font-semibold text-foreground uppercase tracking-wider">
                Positions
              </h3>
              <span className="text-[10px] text-dim font-mono tabular-nums">
                {(data.positions ?? []).length} open
              </span>
            </div>
            {(data.positions ?? []).length === 0 ? (
              <EmptyState label="No open positions" hint="Place your first order on the trade page" />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="text-[10px] text-dim uppercase tracking-wider border-b border-border bg-surface-2/30">
                      <th className="px-4 py-2 text-left font-medium">Market</th>
                      <th className="px-3 py-2 text-left font-medium">Side</th>
                      <th className="px-3 py-2 text-right font-medium">Size</th>
                      <th className="px-3 py-2 text-right font-medium">Entry</th>
                      <th className="px-3 py-2 text-right font-medium">Mark</th>
                      <th className="px-3 py-2 text-right font-medium">uPnL</th>
                      <th className="px-3 py-2 text-right font-medium">Margin</th>
                      <th className="px-4 py-2 text-right font-medium">Liq. Price</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(data.positions ?? []).map((p, i) => {
                      const sizeNum = Number(p.size);
                      const isLong = sizeNum > 0;
                      const pnl = p.unrealizedPnl ?? 0;
                      const base = (p.symbol || '').split('/')[0] || (p.symbol || '?');
                      return (
                        <tr key={i} className="border-b border-border last:border-0 hover:bg-surface-2/40 transition-colors">
                          <td className="px-4 py-2.5">
                            <div className="flex items-center gap-2">
                              <TokenLogo symbol={base} size={20} />
                              <span className="font-medium text-foreground">{p.symbol || `#${p.marketId}`}</span>
                            </div>
                          </td>
                          <td className="px-3 py-2.5">
                            <span className={cn(
                              'inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-semibold uppercase tracking-wider',
                              isLong ? 'text-green bg-green/10' : 'text-red bg-red/10'
                            )}>
                              {isLong ? 'Long' : 'Short'}
                            </span>
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono text-foreground tabular-nums">{formatSize(Math.abs(sizeNum))}</td>
                          <td className="px-3 py-2.5 text-right font-mono text-muted tabular-nums">{formatPrice(Number(p.entryPrice), knownScale(p.marketId))}</td>
                          <td className="px-3 py-2.5 text-right font-mono text-muted tabular-nums">{formatPrice(p.markPrice ?? 0, knownScale(p.marketId))}</td>
                          <td className={cn('px-3 py-2.5 text-right font-mono font-medium tabular-nums', pnl >= 0 ? 'text-green' : 'text-red')}>
                            {pnl >= 0 ? '+' : ''}{formatNumber(pnl)}
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono text-dim tabular-nums">{formatNumber(p.margin ?? 0)}</td>
                          <td className="px-4 py-2.5 text-right font-mono text-yellow tabular-nums">{p.liquidationPrice ? formatPrice(p.liquidationPrice) : '-'}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}

function Row({ label, labelClass, value, valueClass }: { label: string; labelClass?: string; value: string; valueClass?: string }) {
  return (
    <div className="flex items-center justify-between text-xs">
      <span className={cn('text-muted', labelClass)}>{label}</span>
      <span className={cn('font-mono tabular-nums text-foreground', valueClass)}>{value}</span>
    </div>
  );
}


/**
 * What the page shows before a wallet is connected: the live markets a
 * portfolio would hold (real mark prices, open interest), so the
 * page is never a blank prompt. Nothing here pretends to be the visitor's.
 */
function PortfolioPreview() {
  const router = useRouter();
  const setMarket = useStore((s) => s.setMarket);
  const [markets, setMarkets] = useState<Market[]>([]);
  const [failed, setFailed] = useState(false);
  const [tickers, setTickers] = useState<Record<number, Ticker>>({});
  useEffect(() => {
    api.getMarkets().then((r) => setMarkets(r.markets || [])).catch(() => setFailed(true));
  }, []);
  useEffect(() => {
    if (markets.length === 0) return;
    const load = () => api.getTickers().then((r) => setTickers(Object.fromEntries((r.tickers || []).map((t) => [t.marketId, t]))));
    load().catch(() => {});
    return startPoll(load, 10_000);
  }, [markets]);
  if (failed) return null;
  // The panel is drawn before the markets arrive, with rows of the real height:
  // appearing whole, it pushed the page down.
  const loadingMarkets = markets.length === 0;
  const totalOi = Object.values(tickers).reduce((a, t) => a + (t.openInterest || 0), 0);
  return (
    <div className="bg-surface border border-border rounded-xl overflow-hidden" data-testid="portfolio-preview">
      <div className="px-4 py-2.5 border-b border-border flex items-center justify-between">
        <h3 className="text-[11px] font-semibold text-foreground uppercase tracking-wider">Live markets</h3>
        <span className="text-[10px] text-dim font-mono">{loadingMarkets ? '-' : markets.length} perps · open interest {formatNumber(totalOi, 0)} · live</span>
      </div>
      <table className="w-full text-xs">
        <thead>
          <tr className="text-dim text-[10px] uppercase tracking-wider border-b border-border">
            <th className="text-left px-4 py-2 font-medium">Market</th>
            <th className="text-right px-4 py-2 font-medium">Mark</th>
            <th className="text-right px-4 py-2 font-medium hidden md:table-cell">24h</th>
            <th className="text-right px-4 py-2 font-medium hidden md:table-cell">Open interest</th>
            <th className="text-right px-4 py-2 font-medium">Max lev.</th>
            <th className="text-right px-4 py-2 font-medium"></th>
          </tr>
        </thead>
        <tbody>
          {loadingMarkets && Array.from({ length: 5 }, (_, i) => (
            <tr key={`placeholder-${i}`} className="border-b border-border/40 last:border-0 h-[37px]">
              <td colSpan={6} className="px-4"><span aria-hidden className="block h-2.5 max-w-[480px] rounded bg-surface-2/70 animate-pulse" /></td>
            </tr>
          ))}
          {markets.map((m) => {
            const t = tickers[m.id];
            const chg = t?.change24h ?? 0;
            return (
              <tr key={m.id} className="border-b border-border/40 last:border-0 hover:bg-surface-2/40">
                <td className="px-4 py-2.5 font-mono text-foreground">{m.symbol}</td>
                <td className="px-4 py-2.5 text-right font-mono tabular-nums text-foreground">{t ? formatPrice(t.markPrice, m.priceScale) : '-'}</td>
                <td className={cn('px-4 py-2.5 text-right font-mono tabular-nums hidden md:table-cell', chg >= 0 ? 'text-green' : 'text-red')}>{t ? `${chg >= 0 ? '+' : ''}${chg.toFixed(2)}%` : '-'}</td>
                <td className="px-4 py-2.5 text-right font-mono tabular-nums text-foreground/70 hidden md:table-cell">{t?.openInterest != null ? `$${formatNumber(t.openInterest)}` : '-'}</td>
                <td className="px-4 py-2.5 text-right font-mono text-foreground/70">{m.maxLeverage}×</td>
                <td className="px-4 py-2.5 text-right">
                  <button onClick={() => { setMarket(m); router.push('/trade'); }} className="text-[10px] uppercase tracking-wider text-primary hover:underline">Trade</button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
