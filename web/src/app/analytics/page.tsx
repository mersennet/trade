'use client';
import { useEffect, useMemo, useState } from 'react';
import { useWallet } from '@/hooks/useWallet';
import { api, type AccountHistory, type ProtocolStats, type ResultRange, type Trade, type TraderProfile } from '@/lib/api';
import EquityCurve from '@/components/shared/EquityCurve';
import { RESULT_RANGES, RESULT_TOOLTIP, formatReturn, formatSigned, historyStartText, periodResult, rangeCaption, rangeMs } from '@/lib/pnl';
import { formatNumber, formatPoints, cn, formatUsd } from '@/lib/utils';

// UI range -> leaderboard period key produced by the indexer (updateLeaderboard).
const LEADERBOARD_PERIOD: Record<ResultRange, string> = {
  '24h': 'daily',
  '7d': 'weekly',
  '30d': 'monthly',
  'all': 'alltime',
};

const num = (v: number | string | undefined): number | null => {
  if (v == null || v === '') return null;
  const n = typeof v === 'string' ? Number(v) : v;
  return Number.isFinite(n) ? (n as number) : null;
};

/** The wallet's most recent fills by UTC month: count and notional at USD-quoted prices. */
function recentByMonth(trades: Trade[]): { month: string; trades: number; volume: number }[] {
  const months: Record<string, { trades: number; volume: number }> = {};
  for (const t of trades) {
    const d = new Date(t.time);
    if (Number.isNaN(d.getTime())) continue;
    const key = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
    if (!months[key]) months[key] = { trades: 0, volume: 0 };
    months[key].trades++;
    months[key].volume += Number(t.price) * Number(t.size) || 0;
  }
  return Object.entries(months)
    .sort(([a], [b]) => b.localeCompare(a))
    .map(([month, data]) => ({ month, ...data }));
}

const tone = (v: number | null) => (v == null || v === 0 ? 'text-foreground' : v > 0 ? 'text-green' : 'text-red');

export default function AnalyticsPage() {
  const { address, isConnected } = useWallet();
  const [protocolStats, setProtocolStats] = useState<ProtocolStats | null>(null);
  const [profile, setProfile] = useState<TraderProfile | null>(null);
  const [history, setHistory] = useState<AccountHistory | null>(null);
  const [period, setPeriod] = useState<ResultRange>('all');
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    api.getStats().then(setProtocolStats).catch(() => {});
  }, []);

  useEffect(() => {
    if (!isConnected || !address) return;
    let cancelled = false;
    setLoading(true);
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
  }, [address, isConnected]);

  // The figures of the leaderboard for this wallet: result over the period in MRSN
  // (equity on the order book plus withdrawals minus deposits), that result as a
  // percentage of its deposits, volume and trade count. The line is the same
  // result from the hourly snapshots.
  const row = profile?.stats?.[LEADERBOARD_PERIOD[period]];
  const result = num(row?.pnl);
  const returnPct = num(row?.pnl_pct);
  const volume = num(row?.volume) ?? 0;
  const tradeCount = num(row?.trade_count) ?? 0;
  const points = history?.points;
  const line = useMemo(() => periodResult(points ?? [], rangeMs(period)), [points, period]);
  // One figure on the page: the leaderboard's, or the snapshots' while the wallet has no row for the period.
  const headline = result ?? line.value;
  const monthly = recentByMonth(profile?.recentTrades ?? []);

  return (
    <div className="page-shell space-y-6">
      <div className="text-center mb-2">
        <h1 className="page-title">
          Analytics{' '}
          <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-cyan/10 text-cyan text-xs font-semibold align-middle">
            Preview
          </span>
        </h1>
        <p className="page-sub mx-auto">Your trading result and activity, the same figures as the leaderboard</p>
      </div>

      {/* Drawn before the numbers arrive ("-"): appearing late, the tiles pushed the page 105-198 px down. */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        {[
          { label: '24h volume', value: protocolStats ? formatUsd(protocolStats.volume24h) : '-' },
          { label: '7d volume', value: protocolStats ? formatUsd(protocolStats.volume7d) : '-' },
          { label: 'Unique traders', value: protocolStats ? formatNumber(protocolStats.uniqueTraders, 0) : '-', color: 'text-primary' },
          { label: 'Total trades', value: protocolStats ? formatNumber(protocolStats.totalTrades || 0, 0) : '-' },
        ].map((item) => (
          <div key={item.label} className="bg-surface border border-border rounded-xl p-4 text-center">
            <p className="text-xs text-dim font-medium mb-1">{item.label}</p>
            <p className={cn('text-lg font-bold font-mono', item.color || 'text-foreground')}>{item.value}</p>
          </div>
        ))}
      </div>

      {isConnected && address ? (
        loading ? (
          <div className="flex items-center justify-center h-64">
            <div className="w-5 h-5 border-2 border-primary/30 border-t-primary rounded-full animate-spin" />
          </div>
        ) : (
          <>
            <div className="bg-cyan/10 border border-cyan/40 rounded-lg p-3 flex items-start gap-2.5">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-cyan shrink-0 mt-0.5">
                <circle cx="12" cy="12" r="10" /><line x1="12" y1="16" x2="12" y2="12" /><line x1="12" y1="8" x2="12.01" y2="8" />
              </svg>
              <div className="text-xs leading-relaxed">
                <span className="text-cyan font-semibold">Preview.</span>{' '}
                <span className="text-foreground/80">
                  Result is in MRSN. {RESULT_TOOLTIP} It is the figure the leaderboard shows, measured
                  every {history?.updateMinutes ?? 10} minutes. Volume is notional at USD-quoted prices.
                </span>
              </div>
            </div>

            <div className="flex items-center gap-1" role="group" aria-label="Range">
              {RESULT_RANGES.map((r) => (
                <button
                  key={r.key}
                  onClick={() => setPeriod(r.key)}
                  aria-pressed={period === r.key}
                  className={cn(
                    'px-3 py-1 text-xs font-mono rounded-md border transition-colors',
                    period === r.key ? 'bg-primary/10 text-primary border-primary/20' : 'text-dim border-transparent hover:text-muted'
                  )}
                >{r.label}</button>
              ))}
            </div>

            <div className="bg-surface border border-border rounded-xl p-4" data-testid="analytics-result">
              <div className="flex items-center justify-between flex-wrap mb-3 gap-x-4 gap-y-1">
                <h3 className="text-xs font-medium text-foreground">Result</h3>
                <p className="text-xs text-dim cursor-help" title={RESULT_TOOLTIP}>
                  {rangeCaption(period, line)}{' '}
                  <span className={cn('text-sm font-mono font-semibold', tone(headline))}>
                    {formatSigned(headline)}{headline != null && ' MRSN'}
                  </span>
                </p>
              </div>
              {line.curve.length >= 2 ? (
                <EquityCurve data={line.curve} height={300} />
              ) : (
                <p className="text-xs text-dim py-10 text-center">
                  {(points?.length ?? 0) > 0 || tradeCount > 0 ? historyStartText(points ?? []) : 'No result on record for this wallet yet. It appears after your first trade.'}
                </p>
              )}
            </div>

            <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
              {[
                { label: 'Result (MRSN)', value: formatSigned(headline), color: tone(headline), title: RESULT_TOOLTIP },
                { label: 'Return on deposits', value: formatReturn(returnPct), color: tone(returnPct), title: 'The result as a percentage of everything you deposited' },
                { label: 'Volume', value: formatUsd(volume), title: 'Notional traded at USD-quoted prices' },
                { label: 'Trades', value: formatPoints(tradeCount) },
                { label: 'Average trade', value: tradeCount > 0 ? formatUsd(volume / tradeCount) : '-', title: 'Volume divided by trades' },
              ].map((item) => (
                <div key={item.label} className="bg-surface border border-border rounded-xl p-3" title={item.title}>
                  <p className="text-xs text-dim font-medium mb-1">{item.label}</p>
                  <p className={cn('text-base font-semibold font-mono', item.color || 'text-foreground')}>{item.value}</p>
                </div>
              ))}
            </div>

            {monthly.length > 0 && (
              <div className="bg-surface border border-border rounded-xl overflow-hidden">
                <div className="px-4 py-3 border-b border-border">
                  <h3 className="text-xs font-medium text-foreground">Your most recent fills, by month</h3>
                </div>
                <table className="w-full text-xs">
                  <thead><tr className="text-dim border-b border-border">
                    <th className="text-left px-4 py-2 font-medium">Month</th>
                    <th className="text-right px-4 py-2 font-medium">Fills</th>
                    <th className="text-right px-4 py-2 font-medium" title="Notional traded at USD-quoted prices">Volume</th>
                  </tr></thead>
                  <tbody>
                    {monthly.map((m) => (
                      <tr key={m.month} className="border-b border-border/30 last:border-0 hover:bg-surface-2 transition-colors">
                        <td className="px-4 py-2.5 text-foreground font-medium font-mono">{m.month}</td>
                        <td className="px-4 py-2.5 text-right text-foreground/70 font-mono">{m.trades}</td>
                        <td className="px-4 py-2.5 text-right text-foreground font-mono">{formatUsd(m.volume)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )
      ) : (
        <div className="bg-surface border border-border rounded-xl p-10 text-center">
          <div className="w-14 h-14 mx-auto mb-4 rounded-2xl bg-primary/8 flex items-center justify-center">
            <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" className="text-primary/50">
              <path d="M3 3v18h18" /><path d="m19 9-5 5-4-4-3 3" />
            </svg>
          </div>
          <h3 className="text-sm font-medium text-foreground mb-1">Your trading analytics</h3>
          <p className="text-xs text-dim max-w-sm mx-auto">
            Connect your wallet to see your result in MRSN, your return on deposits, your volume and your recent fills.
          </p>
        </div>
      )}
    </div>
  );
}
