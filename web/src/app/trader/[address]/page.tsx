'use client';
import { useEffect, useMemo, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { api, type TraderProfile, type TraderStatRow, type AccountHistory, type ResultRange, walletFill } from '@/lib/api';
import EquityCurve from '@/components/shared/EquityCurve';
import { RESULT_RANGES, RESULT_TOOLTIP, formatDay, formatReturn, formatSigned, historyStartText, periodResult, rangeCaption, rangeMs, returnOnDeposits } from '@/lib/pnl';
import { formatNumber, formatPoints, formatPrice, formatUsd, formatUtcShort, shortenAddress, cn, formatSize } from '@/lib/utils';

type Period = ResultRange;

// The leaderboard table keys stats by daily/weekly/monthly/alltime; the UI
// presents them as 24h/7d/30d/all.
const PERIOD_KEY: Record<Period, string> = {
  '24h': 'daily', '7d': 'weekly', '30d': 'monthly', 'all': 'alltime',
};

const num = (v: number | string | undefined): number => {
  const n = typeof v === 'string' ? Number(v) : v ?? 0;
  return Number.isFinite(n) ? (n as number) : 0;
};

// Volume and trade count of the period, from the indexer's leaderboard row
// (absent when the wallet made no trade in the window).
function readStats(stats: Record<string, TraderStatRow>, period: Period) {
  const row = stats[PERIOD_KEY[period]];
  return { totalTrades: num(row?.trade_count), totalVolume: num(row?.volume) };
}

export default function TraderProfilePage() {
  const params = useParams();
  const router = useRouter();
  const address = params.address as string;
  const [profile, setProfile] = useState<TraderProfile | null>(null);
  const [history, setHistory] = useState<AccountHistory | null>(null);
  const [period, setPeriod] = useState<Period>('all');
  const [loading, setLoading] = useState(true);
  const [symbols, setSymbols] = useState<Record<number, string>>({});

  useEffect(() => {
    api.getMarkets().then((r) => setSymbols(Object.fromEntries((r.markets || []).map((m) => [m.id, m.symbol])))).catch(() => {});
  }, []);

  useEffect(() => {
    if (!address) return;
    let cancelled = false;
    setLoading(true);
    // Both before anything is drawn: the chart and the figures come from the history.
    Promise.all([
      api.getTraderProfile(address).catch(() => null),
      api.getAccountHistory(address).catch(() => null),
    ]).then(([p, h]) => {
      if (cancelled) return;
      setProfile(p);
      setHistory(h);
      setLoading(false);
    });
    return () => { cancelled = true; };
  }, [address]);

  const trades = profile?.recentTrades ?? [];
  const stats = readStats(profile?.stats ?? {}, period);
  // The exchange result (equity on the order book plus withdrawals minus deposits) from the
  // hourly snapshots: the same figure and the same period rule as the leaderboard, so the
  // headline, the line and the board agree. All time is the result itself; a period is the
  // change since the start of its window.
  const points = history?.points;
  const result = useMemo(() => periodResult(points ?? [], rangeMs(period)), [points, period]);
  const returnPct = returnOnDeposits(result.value, history?.latest?.deposited);
  const tone = (v: number | null) => (v == null || v === 0 ? 'text-foreground' : v > 0 ? 'text-green' : 'text-red');

  return (
    <div className="page-shell space-y-6">
      <div className="flex items-center gap-3">
        <button onClick={() => router.back()} className="text-dim hover:text-muted text-sm transition-colors">
          &larr; Back
        </button>
      </div>

      <div className="bg-surface border border-border rounded-xl p-5">
        <div className="flex items-center gap-4 mb-4">
          <div className="w-12 h-12 shrink-0 rounded-full bg-primary/10 flex items-center justify-center">
            <span className="text-primary text-lg font-bold font-mono">{address.slice(2, 4).toUpperCase()}</span>
          </div>
          <div className="min-w-0">
            <h2 className="text-lg font-semibold text-foreground font-mono">{shortenAddress(address, 8)}</h2>
            <p className="text-xs text-dim font-mono break-all">{address}</p>
          </div>
        </div>
      </div>

      {loading ? (
        // About the loaded profile's height (period tabs, result chart, stats): a
        // 192 px spinner let the footer show, then pushed it away.
        <div className="flex items-start justify-center pt-16 h-[680px]">
          <div className="w-5 h-5 border-2 border-primary/30 border-t-primary rounded-full animate-spin" />
        </div>
      ) : !profile ? (
        <div className="bg-surface border border-border rounded-xl p-10 text-center">
          <p className="text-sm text-dim">No profile data found for this trader.</p>
        </div>
      ) : (
        <>
          {/* The range applies to the whole page: the chart, the change beside it and the tiles below. */}
          <div className="flex items-center gap-1" role="group" aria-label="Range">
            {RESULT_RANGES.map((r) => (
              <button
                key={r.key}
                onClick={() => setPeriod(r.key)}
                aria-pressed={period === r.key}
                data-testid={`range-${r.key}`}
                className={cn(
                  'px-3 py-1 text-xs font-mono rounded-md border transition-colors',
                  period === r.key ? 'bg-primary/10 text-primary border-primary/20' : 'text-dim border-transparent hover:text-muted'
                )}
              >{r.label}</button>
            ))}
          </div>

          <div className="bg-surface border border-border rounded-xl p-4" data-testid="trading-performance">
            <div className="flex items-center justify-between flex-wrap mb-3 gap-x-4 gap-y-1">
              <h3 className="text-xs font-medium text-foreground uppercase tracking-wider">Trading Performance</h3>
              <p className="text-xs text-dim cursor-help" title={RESULT_TOOLTIP} data-testid="range-change">
                {rangeCaption(period, result)}{' '}
                <span className={cn('text-sm font-mono font-semibold', tone(result.value))}>
                  {formatSigned(result.value)}{result.value != null && ' MRSN'}
                </span>
              </p>
            </div>
            {result.curve.length >= 2 ? (
              <EquityCurve data={result.curve} height={250} />
            ) : (
              <p className="text-xs text-dim py-10 text-center">
                {(points?.length ?? 0) > 0 || stats.totalTrades > 0 ? historyStartText(points ?? []) : 'No result on record for this wallet.'}
              </p>
            )}
            <p className="text-[10px] text-dim mt-2 leading-relaxed">
              {RESULT_TOOLTIP}
              {history?.latest && <> Updated every {history.updateMinutes} minutes, last on {formatUtcShort(history.latest.time)} UTC.</>}
              {result.short && result.since != null && <> Measured since {formatDay(result.since)}, when the result history starts.</>}
            </p>
          </div>

          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            {[
              { label: 'Result', value: result.value == null ? '-' : `${formatSigned(result.value)} MRSN`, color: tone(result.value), title: RESULT_TOOLTIP },
              { label: 'Return on deposits', value: formatReturn(returnPct), color: tone(returnPct), title: 'The result as a percentage of everything the wallet deposited' },
              { label: 'Volume', value: formatUsd(stats.totalVolume), color: 'text-foreground', title: 'Notional traded at USD-quoted prices' },
              { label: 'Trades', value: formatPoints(stats.totalTrades), color: 'text-foreground', title: undefined },
            ].map((item) => (
              <div key={item.label} className="bg-surface border border-border rounded-xl p-3" title={item.title}>
                <p className="text-[10px] text-dim uppercase tracking-wider font-medium mb-1">{item.label}</p>
                <p className={cn('text-base font-semibold font-mono', item.color)}>{item.value}</p>
              </div>
            ))}
          </div>

          {trades.length > 0 && (
            <div className="bg-surface border border-border rounded-xl overflow-hidden">
              <div className="px-4 py-3 border-b border-border">
                <h3 className="text-xs font-medium text-foreground uppercase tracking-wider">Recent Trades</h3>
              </div>
              <div className="max-h-96 overflow-auto">
                <table className="w-full text-[11px] whitespace-nowrap">
                  <thead><tr className="text-dim text-[10px] border-b border-border uppercase tracking-wider sticky top-0 bg-surface">
                    <th className="text-left px-4 py-2 font-medium">Time (UTC)</th>
                    <th className="text-left px-4 py-2 font-medium">Market</th>
                    <th className="text-center px-4 py-2 font-medium">Side</th>
                    <th className="text-right px-4 py-2 font-medium">Price</th>
                    <th className="text-right px-4 py-2 font-medium">Size</th>
                  </tr></thead>
                  <tbody>
                    {trades.slice(0, 100).map((t) => {
                      // The side this wallet traded: the API's side is the taker's.
                      const { side } = walletFill(t, address);
                      return (
                        <tr key={t.id} className="border-b border-border/30 hover:bg-surface-2 transition-colors">
                          <td className="px-4 py-2 text-dim font-mono">{formatUtcShort(t.time, true)}</td>
                          <td className="px-4 py-2 text-foreground">{symbols[Number(t.marketId)] ?? `Market ${t.marketId}`}</td>
                          <td className="px-4 py-2 text-center">
                            <span className={cn('px-1.5 py-0.5 rounded text-[10px] font-bold uppercase',
                              side === 'buy' ? 'bg-green/10 text-green' : 'bg-red/10 text-red'
                            )}>{side}</span>
                          </td>
                          <td className="px-4 py-2 text-right text-foreground font-mono">{formatPrice(Number(t.price))}</td>
                          <td className="px-4 py-2 text-right text-foreground font-mono">{formatSize(Number(t.size))}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
