'use client';
import { knownScale } from '@/lib/priceScale';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useWallet } from '@/hooks/useWallet';
import { api, type LargeTrade, type LargeTradesFeed, type LargeTradesToday } from '@/lib/api';
import { formatNumber, formatPoints, formatPrice, formatTimeAgo, formatUsd, formatUtcShort, shortenAddress, cn } from '@/lib/utils';
import AddressAvatar from '@/components/AddressAvatar';
import TokenLogo from '@/components/TokenLogo';
import YouBadge, { isSameAddress } from '@/components/YouBadge';
import { startPoll } from '@/lib/poll';

/**
 * Large fills by people, from the API (GET /whales/activity and /whales/today):
 * the network's market-making bots, the Maker Vault and excluded wallets are
 * left out there, with the list the leaderboard uses. The minimum size is per
 * market by default; the filters ask for one market or one minimum for all.
 */
const EXPLORER = 'https://explorer.mersennet.com';
const FEED_POLL_MS = 15_000;
const PHONE_ROWS = 25;
const MINIMUMS: { value: number | null; label: string }[] = [
  { value: null, label: 'Per market' },
  { value: 10_000, label: '$10K' },
  { value: 25_000, label: '$25K' },
  { value: 50_000, label: '$50K' },
  { value: 100_000, label: '$100K' },
];
const WINDOWS: { value: number; label: string }[] = [
  { value: 24, label: '24h' },
  { value: 168, label: '7d' },
];
/** "$100K", "$7.5K": a whole amount without trailing zeros. */
const shortMin = (n: number) => (n >= 1e6 ? `$${+(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `$${+(n / 1e3).toFixed(1)}K` : `$${n}`);

export default function LargeTradesPage() {
  const { address } = useWallet();
  const [market, setMarket] = useState<number | null>(null);
  const [min, setMin] = useState<number | null>(null);
  const [hours, setHours] = useState(24);
  const [feed, setFeed] = useState<{ key: string; data: LargeTradesFeed | null; error: string | null } | null>(null);
  const [today, setToday] = useState<LargeTradesToday | null>(null);
  const [todaySettled, setTodaySettled] = useState(false);
  // A phone lists this many fills until "Show all" is pressed (the desktop table scrolls inside its panel).
  const [showAllPhone, setShowAllPhone] = useState(false);

  const key = `${market}:${min}:${hours}`;
  useEffect(() => {
    let alive = true;
    const k = `${market}:${min}:${hours}`;
    const load = () => api.getLargeTrades({ market, min, hours, limit: 100 })
      .then((data) => { if (alive) setFeed({ key: k, data, error: null }); })
      .catch((e: Error) => {
        // A failed refresh keeps the rows already shown; a failed first load says so.
        if (alive) setFeed((prev) => (prev && prev.key === k && prev.data ? prev : { key: k, data: null, error: e?.message || 'request failed' }));
        throw e;
      });
    load().catch(() => {});
    const stop = startPoll(load, FEED_POLL_MS);
    return () => { alive = false; stop(); };
  }, [market, min, hours]);

  useEffect(() => {
    let alive = true;
    const load = () => api.getLargeTradesToday().then((d) => { if (alive) setToday(d); });
    load().catch(() => {}).finally(() => { if (alive) setTodaySettled(true); });
    const stop = startPoll(load, 60_000);
    return () => { alive = false; stop(); };
  }, []);

  const current = feed && feed.key === key ? feed : null;
  const trades = current?.data?.trades ?? [];
  // The market list and its default minimums come with every answer; keep the last one while a filter loads.
  const thresholds = (current?.data ?? feed?.data)?.thresholds ?? [];
  const windowWords = hours === 24 ? 'the last 24 hours' : 'the last 7 days';

  return (
    <div className="page-shell space-y-5">
      <header>
        <h1 className="page-title">Large trades</h1>
        <p className="page-sub">
          Large fills by traders on the order book, newest first. The network&apos;s market-making bots and the Maker Vault are left out, with the same list the leaderboard uses.
        </p>
      </header>

      {/* Filters: one row above everything they change */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2" data-testid="whales-filters">
        <label className="flex items-center gap-2 text-xs text-dim">
          Market
          <select
            value={market ?? ''}
            onChange={(e) => setMarket(e.target.value === '' ? null : Number(e.target.value))}
            className="bg-surface-2 border border-border rounded-md px-2 py-1.5 text-xs text-foreground font-text"
          >
            <option value="">All markets</option>
            {thresholds.map((t) => <option key={t.marketId} value={t.marketId}>{t.symbol}</option>)}
          </select>
        </label>
        <div className="flex items-center gap-2 text-xs text-dim" role="group" aria-label="Minimum size">
          <span>Minimum size</span>
          <Segmented options={MINIMUMS.map((m) => ({ value: String(m.value), label: m.label }))} value={String(min)} onChange={(v) => setMin(v === 'null' ? null : Number(v))} />
        </div>
        <div className="flex items-center gap-2 text-xs text-dim" role="group" aria-label="Period">
          <span>Period</span>
          <Segmented options={WINDOWS.map((w) => ({ value: String(w.value), label: w.label }))} value={String(hours)} onChange={(v) => setHours(Number(v))} />
        </div>
      </div>
      {thresholds.length > 0 && (
        <p className="text-xs text-dim leading-relaxed -mt-2" data-testid="whales-thresholds">
          {min == null ? 'Minimum per market' : `Every market from ${shortMin(min)}. The per-market minimums are`}:{' '}
          {thresholds.map((t, i) => (
            <span key={t.marketId}>{i > 0 && ' · '}{t.symbol.split('/')[0]} <span className="font-mono text-foreground/80">{shortMin(t.minUsd)}</span></span>
          ))}
          . Size is the fill&apos;s notional: price times size at USD-quoted prices.
        </p>
      )}

      {/* Feed */}
      <section className="bg-surface border border-border rounded-xl overflow-hidden" data-testid="whales-feed">
        <div className="px-4 py-2.5 border-b border-border flex items-center justify-between gap-3">
          <h2 className="text-sm font-semibold text-foreground">Large trades, {windowWords}</h2>
          <span className="text-xs text-dim">
            {current?.data ? <><span className="font-mono">{trades.length}</span>{trades.length >= 100 ? ' newest' : ''} · refreshed every 15 s</> : ''}
          </span>
        </div>
        {!current ? (
          <div className="h-[420px] flex items-center justify-center text-dim text-xs">Loading large trades…</div>
        ) : current.error && !current.data ? (
          <div className="py-12 text-center px-4">
            <p className="text-sm font-semibold text-foreground">Large trades unavailable</p>
            <p className="text-xs text-dim mt-1">The trade API did not answer ({current.error}). Try again in a moment.</p>
          </div>
        ) : trades.length === 0 ? (
          <p className="text-dim text-xs text-center py-12 px-4">No trade by a person reached the minimum in {windowWords}. Lower the minimum or pick a longer period.</p>
        ) : (
          <>
            {/* Phone: cards */}
            <ul className="md:hidden divide-y divide-border/50">
              {(showAllPhone ? trades : trades.slice(0, PHONE_ROWS)).map((t) => (
                <li key={t.id} className="px-3 py-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="flex items-center gap-2 min-w-0">
                      <SideTag side={t.side} />
                      <span className="text-[13px] font-medium text-foreground truncate">{t.symbol}</span>
                    </span>
                    <span className="font-mono text-[13px] font-semibold text-foreground shrink-0">{formatUsd(t.notional)}</span>
                  </div>
                  <div className="mt-1 flex items-center justify-between gap-2 text-xs text-dim">
                    <span className="flex items-center min-w-0">
                      <Link href={`/trader/${t.trader}`} className="font-mono text-foreground/80 hover:text-primary truncate">{shortenAddress(t.trader, 4)}</Link>
                      {isSameAddress(t.trader, address) && <YouBadge />}
                      <span className="ml-1.5">{t.role}</span>
                    </span>
                    <span className="shrink-0">
                      <span className="font-mono">{formatNumber(t.size, 0)} @ {formatPrice(t.price, knownScale(t.marketId))}</span>
                    </span>
                  </div>
                  <div className="mt-0.5 flex items-center justify-between gap-2 text-xs text-dim">
                    <span title={`${formatUtcShort(t.time, true)} UTC`}>{formatTimeAgo(t.time)}</span>
                    <a href={`${EXPLORER}/block/${t.block}`} target="_blank" rel="noopener noreferrer" className="hover:text-primary">block <span className="font-mono">{t.block}</span> ↗</a>
                  </div>
                </li>
              ))}
            </ul>
            {trades.length > PHONE_ROWS && (
              <button
                type="button"
                onClick={() => setShowAllPhone((v) => !v)}
                aria-expanded={showAllPhone}
                data-testid="whales-show-all"
                className="md:hidden w-full px-3 py-3 border-t border-border text-[13px] font-medium text-primary active:bg-surface-2"
              >{showAllPhone ? `Show the newest ${PHONE_ROWS}` : `Show all ${trades.length}`}</button>
            )}
            {/* Desktop: table */}
            <div className="hidden md:block max-h-[560px] overflow-y-auto">
              <table className="w-full text-xs">
                <thead className="sticky top-0 bg-surface z-[1]">
                  <tr className="text-dim border-b border-border">
                    <th className="text-left font-medium px-4 py-2">Time (UTC)</th>
                    <th className="text-left font-medium px-3 py-2">Market</th>
                    <th className="text-left font-medium px-3 py-2">Side</th>
                    <th className="text-left font-medium px-3 py-2">Trader</th>
                    <th className="text-right font-medium px-3 py-2">Price</th>
                    <th className="text-right font-medium px-3 py-2">Size</th>
                    <th className="text-right font-medium px-3 py-2">Notional</th>
                    <th className="text-right font-medium px-4 py-2">Block</th>
                  </tr>
                </thead>
                <tbody>
                  {trades.map((t) => (
                    <tr key={t.id} className={cn('border-b border-border/40 last:border-0 hover:bg-surface-2/40', isSameAddress(t.trader, address) && 'bg-primary/[0.04]')}>
                      <td className="px-4 py-2 text-foreground/80 whitespace-nowrap" title={formatTimeAgo(t.time)}>{formatUtcShort(t.time, true)}</td>
                      <th scope="row" className="px-3 py-2 text-left font-medium text-foreground whitespace-nowrap">
                        <span className="inline-flex items-center gap-2 font-text"><TokenLogo symbol={t.symbol.split('/')[0]} size={16} />{t.symbol}</span>
                      </th>
                      <td className="px-3 py-2"><SideTag side={t.side} /></td>
                      <td className="px-3 py-2">
                        <span className="flex items-center whitespace-nowrap">
                          <Link href={`/trader/${t.trader}`} className="inline-flex items-center gap-2 text-foreground hover:text-primary">
                            <AddressAvatar address={t.trader} size={18} initials={false} />
                            <span>{shortenAddress(t.trader, 5)}</span>
                          </Link>
                          {isSameAddress(t.trader, address) && <YouBadge />}
                          <span className="ml-2 text-dim font-text" title={t.role === 'taker' ? 'This trader\'s order took liquidity' : 'This trader\'s resting order was taken'}>{t.role}</span>
                          {t.counterparty && (
                            <span className="ml-2 text-dim font-text">with <Link href={`/trader/${t.counterparty}`} className="font-mono hover:text-primary">{shortenAddress(t.counterparty, 4)}</Link></span>
                          )}
                        </span>
                      </td>
                      <td className="px-3 py-2 text-right text-foreground/80">{formatPrice(t.price, knownScale(t.marketId))}</td>
                      <td className="px-3 py-2 text-right text-foreground/80">{formatNumber(t.size, 0)}</td>
                      <td className="px-3 py-2 text-right text-foreground font-semibold">{formatUsd(t.notional)}</td>
                      <td className="px-4 py-2 text-right">
                        <a href={`${EXPLORER}/block/${t.block}`} target="_blank" rel="noopener noreferrer" className="text-dim hover:text-primary" title="Open the block on the explorer">{t.block} ↗</a>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </section>

      {/* The last 24 hours, whatever the filters */}
      <div className="grid lg:grid-cols-2 gap-5">
        <section className="bg-surface border border-border rounded-xl overflow-hidden" data-testid="whales-largest">
          <h2 className="text-sm font-semibold text-foreground px-4 py-2.5 border-b border-border">Largest trades, last 24 hours</h2>
          {!todaySettled ? <div className="h-[300px] flex items-center justify-center text-dim text-xs">Loading…</div>
            : !today ? <p className="text-dim text-xs text-center py-10 px-4">Unavailable right now.</p>
            : today.largest.length === 0 ? <p className="text-dim text-xs text-center py-10 px-4">Nobody traded in the last 24 hours.</p>
            : (
              <ol className="divide-y divide-border/40">
                {today.largest.map((t: LargeTrade, i) => (
                  <li key={t.id} className="flex items-center gap-3 px-4 py-2 text-xs">
                    <span className="w-5 text-dim font-mono shrink-0">{i + 1}</span>
                    <span className="flex-1 min-w-0">
                      <span className="flex items-center gap-2">
                        <SideTag side={t.side} />
                        <span className="text-foreground font-medium truncate">{t.symbol}</span>
                      </span>
                      <span className="flex items-center mt-0.5 text-dim min-w-0">
                        <Link href={`/trader/${t.trader}`} className="font-mono text-foreground/80 hover:text-primary">{shortenAddress(t.trader, 4)}</Link>
                        {isSameAddress(t.trader, address) && <YouBadge />}
                        <span className="ml-1.5 truncate">{formatTimeAgo(t.time)}</span>
                      </span>
                    </span>
                    <span className="text-right shrink-0">
                      <span className="block font-mono font-semibold text-foreground">{formatUsd(t.notional)}</span>
                      <a href={`${EXPLORER}/block/${t.block}`} target="_blank" rel="noopener noreferrer" className="text-dim hover:text-primary">block <span className="font-mono">{t.block}</span> ↗</a>
                    </span>
                  </li>
                ))}
              </ol>
            )}
        </section>

        <section className="bg-surface border border-border rounded-xl overflow-hidden" data-testid="whales-traders">
          <h2 className="text-sm font-semibold text-foreground px-4 py-2.5 border-b border-border">Most active traders, last 24 hours</h2>
          {!todaySettled ? <div className="h-[300px] flex items-center justify-center text-dim text-xs">Loading…</div>
            : !today ? <p className="text-dim text-xs text-center py-10 px-4">Unavailable right now.</p>
            : today.traders.length === 0 ? <p className="text-dim text-xs text-center py-10 px-4">Nobody traded in the last 24 hours.</p>
            : (
              <table className="w-full text-xs">
                <thead>
                  <tr className="text-dim border-b border-border">
                    <th className="text-left font-medium pl-4 pr-2 py-2 w-8">#</th>
                    <th className="text-left font-medium px-2 py-2">Trader</th>
                    <th className="text-right font-medium px-2 py-2">Fills</th>
                    <th className="text-right font-medium px-2 py-2 hidden sm:table-cell">Largest</th>
                    <th className="text-right font-medium pl-2 pr-4 py-2" title="Notional traded, as taker and as maker">Volume</th>
                  </tr>
                </thead>
                <tbody>
                  {today.traders.map((w) => (
                    <tr key={w.address} className={cn('border-b border-border/40 last:border-0', isSameAddress(w.address, address) && 'bg-primary/[0.04]')}>
                      <td className="pl-4 pr-2 py-2 text-dim">{w.rank}</td>
                      <td className="px-2 py-2">
                        <span className="flex items-center">
                          <Link href={`/trader/${w.address}`} className="inline-flex items-center gap-2 text-foreground hover:text-primary">
                            <AddressAvatar address={w.address} size={18} initials={false} />
                            <span>{shortenAddress(w.address, 4)}</span>
                          </Link>
                          {isSameAddress(w.address, address) && <YouBadge />}
                        </span>
                      </td>
                      <td className="px-2 py-2 text-right text-foreground/80">{formatPoints(w.fills)}</td>
                      <td className="px-2 py-2 text-right text-foreground/80 hidden sm:table-cell">{formatUsd(w.largestFill)}</td>
                      <td className="pl-2 pr-4 py-2 text-right text-foreground font-semibold">{formatUsd(w.volume)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
        </section>
      </div>
      <p className="text-xs text-dim leading-relaxed">
        A fill is listed when its taker or its maker is a person; the trader shown is that person, and the side is the side that person took.
        In the list of traders a fill counts for its taker and for its maker. Price alerts for a market are set with the bell on the <Link href="/trade" className="text-primary hover:underline">trade screen</Link>.
      </p>
    </div>
  );
}

function SideTag({ side }: { side: 'buy' | 'sell' }) {
  return (
    <span className={cn('inline-flex px-1.5 py-0.5 rounded text-xs font-medium font-text', side === 'buy' ? 'bg-green/10 text-green' : 'bg-red/10 text-red')}>
      {side === 'buy' ? 'Buy' : 'Sell'}
    </span>
  );
}

function Segmented({ options, value, onChange }: { options: { value: string; label: string }[]; value: string; onChange: (v: string) => void }) {
  return (
    <div className="flex items-center gap-px bg-background rounded-md border border-border overflow-hidden">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          onClick={() => onChange(o.value)}
          aria-pressed={value === o.value}
          className={cn(
            'px-2.5 py-1.5 text-xs font-medium transition-colors',
            value === o.value ? 'bg-foreground/[0.07] text-foreground' : 'bg-surface-2 text-dim hover:text-foreground'
          )}
        >{o.label}</button>
      ))}
    </div>
  );
}
