'use client';
import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useWallet } from '@/hooks/useWallet';
import { api, type AccountAnalytics, type AccountHistory, type Position, type ResultRange } from '@/lib/api';
import EquityCurve from '@/components/shared/EquityCurve';
import StackedBars, { type StackedBar } from '@/components/shared/StackedBars';
import TokenLogo from '@/components/TokenLogo';
import { RESULT_RANGES, RESULT_TOOLTIP, formatDay, formatReturn, formatSigned, historyStartText, periodResult, rangeCaption, rangeMs, returnOnDeposits } from '@/lib/pnl';
import { formatNumber, formatPoints, formatUsd, formatUtcShort, cn } from '@/lib/utils';

/**
 * A wallet's own trading, every figure from the API:
 *   result        GET /account/:address/history (the hourly snapshots the leaderboard uses)
 *   activity      GET /account/:address/analytics (its fills per day, market and hour)
 *   positions     GET /positions/:address (read from the chain)
 * The range buttons apply to the whole page except the open positions, which are now.
 */

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pad = (n: number) => String(n).padStart(2, '0');
const tone = (v: number | null | undefined) => (v == null || v === 0 ? 'text-foreground' : v > 0 ? 'text-green' : 'text-red');
const pct = (v: number | null) => (v == null ? '-' : `${v.toFixed(1)}%`);
const hourSpan = (h: number) => `${pad(h)}:00 to ${pad((h + 1) % 24)}:00 UTC`;

/** "2026-12-09" -> "Wed 9 Dec 2026" and "9 Dec". */
function dayNames(day: string): { long: string; short: string } {
  const d = new Date(`${day}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return { long: day, short: day };
  const short = `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
  return { long: `${WEEKDAYS[d.getUTCDay()]} ${short} ${d.getUTCFullYear()}`, short };
}

const OFFER = [
  'Your result over time: equity on the order book plus withdrawals minus deposits, in MRSN',
  'Volume and number of fills per day and per market',
  'How much you traded as the taker and how much as the maker',
  'Your average and largest fill, your most traded market and your busiest hours',
  'A summary of your open positions',
];

export default function AnalyticsPage() {
  const { address, isConnected, connect } = useWallet();
  const [range, setRange] = useState<ResultRange>('30d');
  const [history, setHistory] = useState<AccountHistory | null>(null);
  const [positions, setPositions] = useState<Position[] | null>(null);
  const [activity, setActivity] = useState<{ key: string; data: AccountAnalytics | null; error: string | null } | null>(null);

  // Result history and open positions: once per wallet.
  useEffect(() => {
    if (!isConnected || !address) return;
    let cancelled = false;
    setHistory(null);
    setPositions(null);
    api.getAccountHistory(address).then((h) => { if (!cancelled) setHistory(h); }).catch(() => {});
    api.getPositions(address).then((p) => { if (!cancelled) setPositions(p.positions || []); }).catch(() => {});
    return () => { cancelled = true; };
  }, [address, isConnected]);

  // Activity: per wallet and range.
  const activityKey = address ? `${address.toLowerCase()}:${range}` : '';
  useEffect(() => {
    if (!isConnected || !address) return;
    let cancelled = false;
    const key = `${address.toLowerCase()}:${range}`;
    api.getAccountAnalytics(address, range)
      .then((data) => { if (!cancelled) setActivity({ key, data, error: null }); })
      .catch((e: Error) => { if (!cancelled) setActivity({ key, data: null, error: e?.message || 'request failed' }); });
    return () => { cancelled = true; };
  }, [address, isConnected, range]);

  const points = history?.points;
  const line = useMemo(() => periodResult(points ?? [], rangeMs(range)), [points, range]);
  const returnPct = returnOnDeposits(line.value, history?.latest?.deposited);
  const current = activity && activity.key === activityKey ? activity : null;
  const a = current?.data ?? null;
  const loadingActivity = !current;

  const dayBars: StackedBar[] = useMemo(() => (a?.byDay ?? []).map((d) => {
    const n = dayNames(d.day);
    return { key: d.day, label: n.long, tick: n.short, a: d.takerVolume, b: d.makerVolume, note: `${formatPoints(d.fills)} ${d.fills === 1 ? 'fill' : 'fills'}` };
  }), [a]);
  const dayTicks = useMemo(() => {
    if (dayBars.length === 0) return [];
    const picks = dayBars.length <= 3 ? dayBars.map((_, i) => i) : [0, Math.floor((dayBars.length - 1) / 2), dayBars.length - 1];
    return picks.map((i) => dayBars[i].key);
  }, [dayBars]);
  const hourBars: StackedBar[] = useMemo(() => (a?.byHour ?? []).map((h) => ({
    key: String(h.hour), label: hourSpan(h.hour), tick: pad(h.hour), a: h.takerFills, b: h.makerFills, note: `${formatUsd(h.volume)} volume`,
  })), [a]);

  const open = positions ?? [];
  const longs = open.filter((p) => Number(p.size) > 0).length;
  const openNotional = open.reduce((s, p) => s + (p.notional || 0), 0);
  const openPnl = open.reduce((s, p) => s + (p.unrealizedPnl || 0), 0);

  return (
    <div className="page-shell space-y-5">
      <header className="flex items-end justify-between flex-wrap gap-3">
        <div>
          <h1 className="page-title">Analytics</h1>
          <p className="page-sub">Your own trading on the order book: your result, and your fills by day, market and hour.</p>
        </div>
        {isConnected && address && (
          <div className="flex items-center gap-1" role="group" aria-label="Range">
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
        )}
      </header>

      {!isConnected || !address ? (
        <div className="bg-surface border border-border rounded-xl p-6 md:p-8 flex flex-col md:flex-row items-start gap-6" data-testid="analytics-visitor">
          <div className="flex-1 min-w-0">
            <p className="text-sm text-foreground font-semibold">Connect a wallet to see its analytics</p>
            <p className="text-xs text-dim mt-1 leading-relaxed">
              This page shows one wallet&apos;s trading, read from its fills on the order book and from the chain. Nothing is estimated. You get:
            </p>
            <ul className="mt-3 space-y-1.5 text-xs text-foreground/80 leading-relaxed list-disc pl-4">
              {OFFER.map((line) => <li key={line}>{line}</li>)}
            </ul>
            <p className="text-xs text-dim mt-3 leading-relaxed">
              Any wallet&apos;s public figures are on its trader page, reached from the <Link href="/leaderboard" className="text-primary hover:underline">leaderboard</Link>.
            </p>
          </div>
          <button
            onClick={() => { connect().catch(() => {}); }}
            className="px-5 h-9 premium-gradient text-black rounded-lg text-xs font-semibold transition-all hover:brightness-110 shrink-0"
          >
            Connect Wallet
          </button>
        </div>
      ) : (
        <>
          {/* Result */}
          <section className="bg-surface border border-border rounded-xl p-4" data-testid="analytics-result">
            <div className="flex items-baseline justify-between flex-wrap mb-3 gap-x-4 gap-y-1">
              <h2 className="text-sm font-semibold text-foreground">Result</h2>
              <p className="text-xs text-dim">
                {rangeCaption(range, line)}{' '}
                <span className={cn('text-sm font-mono font-semibold', tone(line.value))}>
                  {formatSigned(line.value)}{line.value != null && ' MRSN'}
                </span>
                {returnPct != null && <> · <span className={cn('font-mono', tone(returnPct))}>{formatReturn(returnPct)}</span> of deposits</>}
              </p>
            </div>
            {history == null ? (
              <div className="h-[260px] flex items-center justify-center text-xs text-dim">Loading the result history…</div>
            ) : line.curve.length >= 2 ? (
              <EquityCurve data={line.curve} height={260} />
            ) : (
              <p className="text-xs text-dim py-10 text-center">
                {(points?.length ?? 0) > 0 ? historyStartText(points ?? []) : 'No result on record for this wallet yet. Results are measured for wallets on the leaderboard, which a wallet joins with its first trade as a taker.'}
              </p>
            )}
            <p className="text-xs text-dim mt-2 leading-relaxed">
              {RESULT_TOOLTIP} The same figure as on the leaderboard.
              {history?.latest && <> Measured every {history.updateMinutes} minutes, last on {formatUtcShort(history.latest.time)} UTC.</>}
              {line.short && line.since != null && <> Measured since {formatDay(line.since)}, when the result history starts.</>}
            </p>
          </section>

          {/* Activity */}
          {current?.error ? (
            <div className="bg-surface border border-border rounded-xl p-6 text-center">
              <p className="text-sm font-semibold text-foreground">Your fills could not be loaded</p>
              <p className="text-xs text-dim mt-1">The trade API did not answer ({current.error}). Try again in a moment.</p>
            </div>
          ) : (
            <>
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3" data-testid="analytics-tiles">
                <Tile label="Volume" value={a ? formatUsd(a.totals.volume) : null} note="Notional at USD-quoted prices" />
                <Tile label="Fills" value={a ? formatPoints(a.totals.fills) : null} note={a ? `on ${a.totals.activeDays} ${a.totals.activeDays === 1 ? 'day' : 'days'}` : undefined} />
                <Tile label="Average fill" value={a ? (a.totals.averageFill == null ? '-' : formatUsd(a.totals.averageFill)) : null} note={a?.totals.largestFill != null ? `largest ${formatUsd(a.totals.largestFill)}` : undefined} />
                <Tile label="As taker / as maker" value={a ? (a.totals.takerShare == null ? '-' : `${pct(a.totals.takerShare)} / ${pct(a.totals.makerShare)}`) : null} note="Share of volume" />
                <Tile label="Most traded market" value={a ? (a.mostTraded ? a.mostTraded.symbol : '-') : null} note={a?.mostTraded ? `${pct(a.mostTraded.share)} of volume` : undefined} mono={false} />
                <Tile label="Busiest hour" value={a ? (a.busiestHour ? `${pad(a.busiestHour.hour)}:00 UTC` : '-') : null} note={a?.busiestHour ? `${formatPoints(a.busiestHour.fills)} fills` : undefined} />
                <Tile label="Bought / sold" value={a ? (a.totals.volume > 0 ? `${formatUsd(a.totals.buyVolume)} / ${formatUsd(a.totals.sellVolume)}` : '-') : null} note="Volume by your side of the fill" />
                <Tile
                  label="Trading fees paid"
                  value={a ? (a.fees.paid == null ? 'Not recorded' : a.fees.paid === 0 ? 'None' : `${formatNumber(a.fees.paid)} MRSN`) : null}
                  note={a ? (a.fees.charged ? 'This network charges a fee; no amount is stored per fill' : 'This network charges no trading fee') : undefined}
                />
              </div>

              {a && a.totals.fills === 0 ? (
                <div className="bg-surface border border-border rounded-xl p-8 text-center" data-testid="analytics-empty">
                  <p className="text-sm font-semibold text-foreground">No fills in the {RESULT_RANGES.find((r) => r.key === range)?.words ?? 'range'}</p>
                  <p className="text-xs text-dim mt-1">Pick a longer range, or place an order on <Link href="/trade" className="text-primary hover:underline">Trade</Link>: your fills show up here within a minute.</p>
                </div>
              ) : (
                <>
                  <section className="bg-surface border border-border rounded-xl p-4" data-testid="analytics-days">
                    <h2 className="text-sm font-semibold text-foreground mb-3">Volume per day <span className="font-normal text-dim">(UTC days)</span></h2>
                    {loadingActivity ? <Loading height={210} /> : (
                      <StackedBars bars={dayBars} ticks={dayTicks} aLabel="As taker" bLabel="As maker" format={formatUsd} tableLabel="Day" caption="Your volume per UTC day, as taker and as maker, in USD notional" />
                    )}
                  </section>

                  <div className="grid lg:grid-cols-2 gap-5">
                    <section className="bg-surface border border-border rounded-xl overflow-hidden" data-testid="analytics-markets">
                      <h2 className="text-sm font-semibold text-foreground px-4 pt-4 pb-3">Per market</h2>
                      {loadingActivity ? <div className="px-4 pb-4"><Loading height={180} /></div> : (
                        <table className="w-full text-xs">
                          <thead>
                            <tr className="text-dim border-y border-border bg-surface-2/30">
                              <th className="text-left font-medium px-4 py-2">Market</th>
                              <th className="text-right font-medium px-3 py-2">Fills</th>
                              <th className="text-right font-medium px-3 py-2">Volume</th>
                              <th className="text-right font-medium px-3 py-2">Share</th>
                              <th className="text-right font-medium px-4 py-2 hidden sm:table-cell" title="Share of this market's volume you traded as the taker">As taker</th>
                            </tr>
                          </thead>
                          <tbody>
                            {(a?.byMarket ?? []).map((m) => (
                              <tr key={m.marketId} className="border-b border-border/40 last:border-0">
                                <th scope="row" className="px-4 py-2.5 text-left font-medium text-foreground">
                                  <span className="inline-flex items-center gap-2">
                                    <TokenLogo symbol={m.symbol.split('/')[0]} size={18} />
                                    <span className="font-text">{m.symbol}</span>
                                  </span>
                                </th>
                                <td className="px-3 py-2.5 text-right text-foreground/80">{formatPoints(m.fills)}</td>
                                <td className="px-3 py-2.5 text-right text-foreground">{formatUsd(m.volume)}</td>
                                <td className="px-3 py-2.5 text-right text-foreground/80">{pct(m.share)}</td>
                                <td className="px-4 py-2.5 text-right text-foreground/80 hidden sm:table-cell">{m.volume > 0 ? pct(Math.round((m.takerVolume / m.volume) * 1000) / 10) : '-'}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      )}
                    </section>

                    <section className="bg-surface border border-border rounded-xl p-4" data-testid="analytics-hours">
                      <h2 className="text-sm font-semibold text-foreground mb-3">Fills per hour of the day <span className="font-normal text-dim">(UTC)</span></h2>
                      {loadingActivity ? <Loading height={180} /> : (
                        <StackedBars bars={hourBars} ticks={['0', '6', '12', '18', '23']} aLabel="As taker" bLabel="As maker" format={(n) => formatPoints(n)} height={130} tableLabel="Hour" caption="Your number of fills per UTC hour of the day, as taker and as maker" />
                      )}
                    </section>
                  </div>
                </>
              )}
              {a && (
                <p className="text-xs text-dim leading-relaxed" data-testid="analytics-note">
                  Each fill counts once: as the taker when your order took liquidity, as the maker when somebody took your resting order.
                  Volume is price times size at USD-quoted prices. The taker volume is the volume the leaderboard shows for the same range.
                  {a.totals.firstFill && <> First fill in this range: {formatUtcShort(a.totals.firstFill)} UTC.</>}
                  {' '}Updated once a minute. <button type="button" onClick={() => api.exportTrades(address)} className="text-primary hover:underline">Download your fills (CSV)</button>
                </p>
              )}
            </>
          )}

          {/* Open positions: now, whatever the range */}
          <section className="bg-surface border border-border rounded-xl p-4" data-testid="analytics-positions">
            <div className="flex items-baseline justify-between flex-wrap gap-x-4 gap-y-1 mb-3">
              <h2 className="text-sm font-semibold text-foreground">Open positions <span className="font-normal text-dim">(now)</span></h2>
              <Link href="/portfolio" className="text-xs text-primary hover:underline">Portfolio</Link>
            </div>
            {positions == null ? <Loading height={64} /> : open.length === 0 ? (
              <p className="text-xs text-dim">No open position.</p>
            ) : (
              <>
                <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-3">
                  <Fact label="Positions" value={String(open.length)} />
                  <Fact label="Long / short" value={`${longs} / ${open.length - longs}`} />
                  <Fact label="Notional at mark" value={formatUsd(openNotional)} />
                  <Fact label="Unrealized PnL" value={`${formatSigned(openPnl)} MRSN`} valueClass={tone(openPnl)} />
                </div>
                <ul className="text-xs divide-y divide-border/40 border-t border-border/40">
                  {open.map((p) => {
                    const size = Number(p.size);
                    return (
                      <li key={p.marketId} className="flex items-center justify-between gap-3 py-2">
                        <span className="flex items-center gap-2 min-w-0">
                          <span className={cn('px-1.5 py-0.5 rounded text-xs font-medium', size > 0 ? 'bg-green/10 text-green' : 'bg-red/10 text-red')}>{size > 0 ? 'Long' : 'Short'}</span>
                          <span className="text-foreground truncate">{p.symbol}</span>
                          <span className="font-mono text-dim">{String(+Math.abs(size).toFixed(4))}</span>
                        </span>
                        <span className={cn('font-mono shrink-0', tone(p.unrealizedPnl))}>{formatSigned(p.unrealizedPnl)} MRSN</span>
                      </li>
                    );
                  })}
                </ul>
              </>
            )}
          </section>
        </>
      )}
    </div>
  );
}

/** One figure. `value` null while it loads: the tile keeps its height. */
function Tile({ label, value, note, mono = true }: { label: string; value: string | null; note?: string; mono?: boolean }) {
  return (
    <div className="bg-surface border border-border rounded-xl p-3 min-w-0">
      <p className="text-xs text-dim font-medium mb-1">{label}</p>
      <p className={cn('text-base font-semibold text-foreground break-words', mono && 'font-mono')}>
        {value ?? <span aria-hidden className="inline-block h-3 w-16 rounded bg-surface-2 animate-pulse align-middle" />}
      </p>
      <p className="text-xs text-dim mt-0.5 min-h-[1.2rem] leading-snug">{note}</p>
    </div>
  );
}

function Fact({ label, value, valueClass }: { label: string; value: string; valueClass?: string }) {
  return (
    <div>
      <p className="text-xs text-dim">{label}</p>
      <p className={cn('text-sm font-mono font-semibold', valueClass || 'text-foreground')}>{value}</p>
    </div>
  );
}

function Loading({ height }: { height: number }) {
  return <div className="flex items-center justify-center text-xs text-dim" style={{ height }}>Loading…</div>;
}
