'use client';
import Season1Ended from '@/components/points/Season1Ended';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { api, type LeaderboardEntry, type PointsEntry, type SprintStatus } from '@/lib/api';
import { formatPoints, formatUsd, shortenAddress, cn } from '@/lib/utils';
import AddressAvatar from '@/components/AddressAvatar';
import YouBadge, { isSameAddress } from '@/components/YouBadge';
import { useWallet } from '@/hooks/useWallet';
import { RESULT_TOOLTIP, formatDay, formatReturn, formatSigned } from '@/lib/pnl';

const PERIODS = ['daily', 'weekly', 'monthly', 'alltime'] as const;
const SORTS = ['pnl', 'volume', 'trade_count'] as const;

const PERIOD_LABEL: Record<string, string> = {
  daily: '24h',
  weekly: '7d',
  monthly: '30d',
  alltime: 'All-time',
};
const SORT_LABEL: Record<string, string> = {
  pnl: 'Result',
  volume: 'Volume',
  trade_count: 'Trades',
};

// Boards hold this many rows of the real height (49 px) while loading, so the
// page does not jump when the data arrives (ten traders ranked on 30 Sep).
const PLACEHOLDER_ROWS = 10;
// A phone lists this many traders until "Show all" is pressed; the connected
// wallet's own row is listed regardless.
const PHONE_TRADERS = 20;

function placeholderRows(cols: number) {
  return Array.from({ length: PLACEHOLDER_ROWS }, (_, i) => (
    <tr key={`placeholder-${i}`} className="border-b border-border last:border-0 h-[49px]">
      <td colSpan={cols} className="px-4 text-dim text-xs">
        {i === 0 ? 'Loading…' : <span aria-hidden className="block h-2.5 max-w-[560px] rounded bg-surface-2/70 animate-pulse" />}
      </td>
    </tr>
  ));
}

function rankBadge(rank: number) {
  if (rank === 1) return { tone: 'text-yellow bg-yellow/10',  label: '1' };
  if (rank === 2) return { tone: 'text-foreground bg-surface-2', label: '2' };
  if (rank === 3) return { tone: 'text-orange bg-orange/10 ring-1 ring-orange/30', label: '3' };
  return null;
}

function fmtCountdown(iso: string): string {
  const ms = new Date(iso).getTime() - Date.now();
  if (ms <= 0) return 'now';
  const h = Math.floor(ms / 3_600_000);
  const d = Math.floor(h / 24);
  if (d >= 1) return `${d}d ${h % 24}h`;
  const m = Math.floor((ms % 3_600_000) / 60_000);
  return `${h}h ${m}m`;
}

export default function LeaderboardPage() {
  const { address } = useWallet();
  const [traders, setTraders] = useState<LeaderboardEntry[]>([]);
  const [period, setPeriod] = useState<string>('alltime');
  const [sort, setSort] = useState<string>('pnl');
  const [loading, setLoading] = useState(true);
  // Set while the result history is shorter than the chosen period: the time it starts.
  const [shortSince, setShortSince] = useState<string | null>(null);
  const [board, setBoard] = useState<'traders' | 'points'>('traders');
  const [points, setPoints] = useState<PointsEntry[]>([]);
  const [pointsLoaded, setPointsLoaded] = useState(false);
  const [sprint, setSprint] = useState<SprintStatus | null>(null);
  const [sprintSettled, setSprintSettled] = useState(false);

  const [loadError, setLoadError] = useState<string | null>(null);
  const [showAllTraders, setShowAllTraders] = useState(false);
  const phoneTraders = showAllTraders ? traders : traders.filter((t, i) => i < PHONE_TRADERS || isSameAddress(t.address, address));
  useEffect(() => {
    setLoading(true);
    api.getLeaderboard(period, sort, 100)
      .then((r) => { setTraders(r.traders); setShortSince(r.pnlHistoryShort && r.pnlSince ? r.pnlSince : null); setLoadError(null); })
      .catch((e: Error) => setLoadError(e?.message || 'request failed'))
      .finally(() => setLoading(false));
  }, [period, sort]);
  useEffect(() => {
    api.getPointsLeaderboard(1).then((r) => setPoints(r.leaderboard || [])).catch(() => {}).finally(() => setPointsLoaded(true));
    api.getSprint().then(setSprint).catch(() => {}).finally(() => setSprintSettled(true));
  }, []);

  return (
    <div className="page-shell space-y-5">
      {/* Header */}
      <header className="flex items-end justify-between flex-wrap gap-3">
        <div>
          <h1 className="page-title">Leaderboard</h1>
          <p className="page-sub">Traders by performance · Season 1 points · the weekly sprint</p>
        </div>
        <Segmented
          options={[{ value: 'traders', label: 'Traders' }, { value: 'points', label: `Points${points.length ? ` · ${points.length}` : ''}` }]}
          value={board}
          onChange={(v) => setBoard(v as 'traders' | 'points')}
        />
      </header>

      {/* Weekly sprint — awarded by the indexer every Monday 00:00 UTC. Its space
          is held while it loads (104 px wide, 292 px on a phone where the columns
          stack): arriving late, it pushed the whole board down. */}
      {!sprintSettled && (
        <div aria-hidden className="bg-surface border border-border rounded-xl min-h-[292px] md:min-h-[200px] lg:min-h-[104px]" />
      )}
      {sprint?.seasonEnded && <Season1Ended ended={sprint.seasonEnded} sprint />}
      {sprint && !sprint.seasonEnded && (
        <div className="bg-surface border border-border rounded-xl px-4 py-3 flex flex-wrap items-start gap-4" data-testid="weekly-sprint">
          <div className="min-w-[220px]">
            <p className="text-[10px] font-semibold uppercase tracking-wider text-primary">Weekly sprint</p>
            <p className="text-[12px] text-foreground mt-0.5">
              Top 3 traders by volume this week earn <span className="font-mono">{sprint.prizes.map((p) => p.toLocaleString()).join(' / ')}</span> bonus points.
            </p>
            <p className="text-[11px] text-dim mt-0.5">Week resets Monday 00:00 UTC · next award in {fmtCountdown(sprint.awardAt)} · bots excluded</p>
            <p className="text-[11px] mt-1"><Link href="/competitions" className="text-primary hover:underline" data-testid="sprint-more">Full standings, rules and past winners</Link></p>
          </div>
          <div className="flex-1 min-w-[240px]">
            <p className="text-[10px] uppercase tracking-wider text-dim">Current week</p>
            {sprint.standings.length > 0 ? (
              <ol className="text-[11.5px] leading-[18px] font-mono mt-0.5 space-y-0.5">
                {sprint.standings.slice(0, 3).map((s) => (
                  <li key={s.address} className="flex items-center justify-between gap-3">
                    <span className="text-dim w-4">{s.rank}</span>
                    <span className="flex-1 flex items-center">
                      <Link href={`/trader/${s.address}`} className="text-foreground hover:text-primary">{shortenAddress(s.address, 6)}</Link>
                      {isSameAddress(s.address, address) && <YouBadge />}
                    </span>
                    <span className="text-foreground/80 tabular-nums">{formatUsd(s.volume)}</span>
                    <span className="text-primary tabular-nums w-16 text-right">+{sprint.prizes[s.rank - 1]?.toLocaleString()}</span>
                  </li>
                ))}
              </ol>
            ) : (
              <p className="text-[12px] text-dim mt-0.5">Nobody has traded yet this week: the first trade takes the lead. <Link href="/trade" className="text-primary hover:underline">Trade →</Link></p>
            )}
          </div>
          {sprint.lastWinners.length > 0 && (
            <div className="min-w-[200px]">
              <p className="text-[10px] uppercase tracking-wider text-dim">Last week</p>
              <ol className="text-[11.5px] leading-[18px] font-mono mt-0.5 space-y-0.5">
                {sprint.lastWinners.map((w) => (
                  <li key={`${w.week_start}-${w.address}`} className="flex justify-between gap-3">
                    <span className="text-foreground/80 flex items-center">{w.rank}. {shortenAddress(w.address, 4)}{isSameAddress(w.address, address) && <YouBadge />}</span>
                    <span className="text-primary">+{Number(w.points).toLocaleString()}</span>
                  </li>
                ))}
              </ol>
            </div>
          )}
        </div>
      )}

      {board === 'points' && (
        <div className="bg-surface border border-border rounded-xl overflow-hidden">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-dim text-[10px] uppercase tracking-wider font-medium border-b border-border bg-surface-2/30">
                <th className="text-left px-4 py-2.5 w-16">Rank</th>
                <th className="text-left px-4 py-2.5">Wallet</th>
                <th className="text-right px-4 py-2.5">Total</th>
                <th className="text-right px-4 py-2.5 hidden md:table-cell">Trading</th>
                <th className="text-right px-4 py-2.5 hidden md:table-cell">Node</th>
                <th className="text-right px-4 py-2.5 hidden md:table-cell" title="Maker vault deposits: 0.1 point per MRSN per day">Vault LP</th>
                <th className="text-right px-4 py-2.5 hidden md:table-cell">Referral</th>
                <th className="text-right px-4 py-2.5 hidden md:table-cell" title="Weekly sprint prizes and bug bounty awards">Bonus</th>
                <th className="text-right px-4 py-2.5">Tier</th>
              </tr>
            </thead>
            <tbody>
              {!pointsLoaded ? placeholderRows(9) : points.length === 0 ? (
                <tr><td colSpan={9} className="text-center py-12 text-dim text-xs">No points awarded yet this season.</td></tr>
              ) : points.map((p) => {
                const rb = rankBadge(p.rank);
                return (
                  <tr key={p.address} className={cn('border-b border-border last:border-0 hover:bg-surface-2/40 transition-colors', isSameAddress(p.address, address) && 'bg-primary/[0.04]')}>
                    <td className="px-4 py-2.5">
                      <span className={cn('inline-flex items-center justify-center w-7 h-7 rounded-md font-mono font-bold text-[12px]', rb ? rb.tone : 'text-dim bg-surface-2')}>{rb ? rb.label : p.rank}</span>
                    </td>
                    <td className="px-4 py-2.5">
                      <div className="flex items-center">
                        <Link href={`/trader/${p.address}`} className="flex items-center gap-2.5 hover:opacity-80 transition-opacity">
                          <AddressAvatar address={p.address} size={26} />
                          <span className="text-foreground font-mono text-[12.5px]">{shortenAddress(p.address, 6)}</span>
                        </Link>
                        {isSameAddress(p.address, address) && <YouBadge />}
                      </div>
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono font-semibold tabular-nums text-primary">{formatPoints(p.totalPoints)}</td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums text-foreground/70 hidden md:table-cell">{formatPoints(p.tradingPoints || 0)}</td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums text-foreground/70 hidden md:table-cell">{formatPoints(p.nodePoints || 0)}</td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums text-foreground/70 hidden md:table-cell">{formatPoints(p.lpPoints || 0)}</td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums text-foreground/70 hidden md:table-cell">{formatPoints(p.referralPoints || 0)}</td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums text-foreground/70 hidden md:table-cell">{formatPoints(p.bonusPoints || 0)}</td>
                    <td className="px-4 py-2.5 text-right text-[11px] text-dim">{p.tier}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* Filters — segmented controls */}
      {board === 'traders' && (
      <div className="flex flex-wrap items-center gap-3">
        <Segmented
          options={PERIODS.map((p) => ({ value: p, label: PERIOD_LABEL[p] }))}
          value={period}
          onChange={setPeriod}
        />
        <Segmented
          options={SORTS.map((s) => ({ value: s, label: SORT_LABEL[s] }))}
          value={sort}
          onChange={setSort}
        />
        {/* The column tooltip does not exist on a phone: the definition is also a line of text. */}
        <p className="basis-full text-[11px] text-dim leading-relaxed" data-testid="result-note">
          Result: {RESULT_TOOLTIP.charAt(0).toLowerCase() + RESULT_TOOLTIP.slice(1)} Updated every 10 minutes.
          {shortSince && period !== 'alltime' && (
            <> The {PERIOD_LABEL[period]} result is measured since {formatDay(shortSince)}, when the result history starts.</>
          )}
        </p>
      </div>
      )}

      {/* Mobile: card list */}
      {board === 'traders' && (<>
      <div className="md:hidden space-y-2">
        {loading ? Array.from({ length: PLACEHOLDER_ROWS }, (_, i) => (
          <div key={`placeholder-${i}`} className="h-[59px] px-3 flex items-center bg-surface border border-border rounded-lg text-dim text-xs">
            {i === 0 ? 'Loading…' : <span aria-hidden className="block h-2.5 w-full rounded bg-surface-2/70 animate-pulse" />}
          </div>
        )) : traders.length > 0 ? phoneTraders.map((t) => {
          const rb = rankBadge(t.rank);
          return (
            <Link
              key={t.address}
              href={`/trader/${t.address}`}
              className={cn('flex items-center justify-between px-3 py-3 bg-surface border border-border rounded-lg active:bg-surface-2 transition-colors', isSameAddress(t.address, address) && 'border-primary/30')}
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <span className={cn(
                  'w-7 h-7 rounded-md flex items-center justify-center font-mono font-bold text-[12px] shrink-0',
                  rb ? rb.tone : 'text-dim bg-surface-2'
                )}>
                  {rb ? rb.label : t.rank}
                </span>
                <AddressAvatar address={t.address} size={26} />
                <div className="min-w-0">
                  <div className="text-[12px] text-foreground font-mono flex items-center">{shortenAddress(t.address, 4)}{isSameAddress(t.address, address) && <YouBadge />}</div>
                  <div className="text-[10px] text-dim font-mono truncate">{formatPoints(t.trades)} trades · {formatReturn(t.pnlPct)} return</div>
                </div>
              </div>
              <span className={cn('text-[13px] font-mono font-semibold tabular-nums shrink-0 pl-2', t.pnl >= 0 ? 'text-green' : 'text-red')}>
                {formatSigned(t.pnl)} <span className="text-[10px] font-normal text-dim">MRSN</span>
              </span>
            </Link>
          );
        }        ) : (
          <div className="text-center py-10 px-4">
            <p className="text-[13px] font-semibold text-foreground">Be the first to make the board</p>
            <p className="text-xs text-dim mt-1">Place a trade to get ranked by result and volume.</p>
          </div>
        )}
        {!loading && traders.length > PHONE_TRADERS && (
          <button
            type="button"
            onClick={() => setShowAllTraders((v) => !v)}
            aria-expanded={showAllTraders}
            data-testid="traders-show-all"
            className="w-full px-3 py-3 bg-surface border border-border rounded-lg text-[13px] font-medium text-primary active:bg-surface-2"
          >{showAllTraders ? `Show the top ${PHONE_TRADERS}` : `Show all ${traders.length}`}</button>
        )}
      </div>

      {/* Desktop: table */}
      <div className="hidden md:block bg-surface border border-border rounded-xl overflow-hidden">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-dim text-[10px] uppercase tracking-wider font-medium border-b border-border bg-surface-2/30">
              <th className="text-left px-4 py-2.5 w-16">Rank</th>
              <th className="text-left px-4 py-2.5">Trader</th>
              <th className="text-right px-4 py-2.5 cursor-help" title={RESULT_TOOLTIP}>Result (MRSN)</th>
              <th className="text-right px-4 py-2.5 cursor-help" title="The result as a percentage of everything the wallet deposited">Return on deposits</th>
              <th className="text-right px-4 py-2.5" title="Notional traded at USD-quoted prices">Volume ($)</th>
              <th className="text-right px-4 py-2.5">Trades</th>
            </tr>
          </thead>
          <tbody>
            {loading ? placeholderRows(6) : traders.length > 0 ? traders.map((t) => {
              const rb = rankBadge(t.rank);
              return (
                <tr key={t.address} className={cn('border-b border-border last:border-0 hover:bg-surface-2/40 transition-colors', isSameAddress(t.address, address) && 'bg-primary/[0.04]')}>
                  <td className="px-4 py-2.5">
                    <span className={cn(
                      'inline-flex items-center justify-center w-7 h-7 rounded-md font-mono font-bold text-[12px]',
                      rb ? rb.tone : 'text-dim bg-surface-2'
                    )}>
                      {rb ? rb.label : t.rank}
                    </span>
                  </td>
                  <td className="px-4 py-2.5">
                    <div className="flex items-center">
                      <Link href={`/trader/${t.address}`} className="flex items-center gap-2.5 hover:opacity-80 transition-opacity">
                        <AddressAvatar address={t.address} size={26} />
                        <span className="text-foreground font-mono text-[12.5px] hover:text-primary transition-colors">{shortenAddress(t.address, 6)}</span>
                      </Link>
                      {isSameAddress(t.address, address) && <YouBadge />}
                    </div>
                  </td>
                  <td className={cn('px-4 py-2.5 text-right font-mono font-semibold tabular-nums', t.pnl >= 0 ? 'text-green' : 'text-red')}>
                    {formatSigned(t.pnl)} <span className="text-[10px] font-normal text-dim">MRSN</span>
                  </td>
                  <td className={cn('px-4 py-2.5 text-right font-mono tabular-nums', t.pnlPct > 0 ? 'text-green' : t.pnlPct < 0 ? 'text-red' : 'text-foreground/70')}>{formatReturn(t.pnlPct)}</td>
                  <td className="px-4 py-2.5 text-right text-foreground/80 font-mono tabular-nums">{formatUsd(t.volume)}</td>
                  <td className="px-4 py-2.5 text-right text-foreground/70 font-mono tabular-nums">{formatPoints(t.trades)}</td>
                </tr>
              );
            }            ) : (
              <tr><td colSpan={6} className="text-center py-14">
                {loadError ? (
                  <>
                    <p className="text-[13px] font-semibold text-foreground">Leaderboard unavailable</p>
                    <p className="text-xs text-dim mt-1">The trade API did not answer ({loadError}). Try again in a moment.</p>
                  </>
                ) : (<>
                <p className="text-[13px] font-semibold text-foreground">Be the first to make the board</p>
                <p className="text-xs text-dim mt-1">Place a trade and you&apos;ll show up here ranked by result and volume.</p>
                </>)}
              </td></tr>
            )}
          </tbody>
        </table>
      </div>
      </>)}
    </div>
  );
}

function Segmented({
  options, value, onChange,
}: {
  options: { value: string; label: string }[];
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <div className="flex items-center gap-px bg-background rounded-md border border-border overflow-hidden">
      {options.map((o) => (
        <button
          key={o.value}
          onClick={() => onChange(o.value)}
          className={cn(
            'px-3 py-1.5 text-[11.5px] font-medium transition-colors',
            value === o.value
              ? 'bg-foreground/[0.07] text-foreground'
              : 'bg-surface-2 text-dim hover:text-foreground'
          )}
        >{o.label}</button>
      ))}
    </div>
  );
}
