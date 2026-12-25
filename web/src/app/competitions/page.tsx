'use client';
import Season1Ended from '@/components/points/Season1Ended';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useWallet } from '@/hooks/useWallet';
import { api, type SprintOverview } from '@/lib/api';
import { formatPoints, formatUsd, formatUtcShort, shortenAddress, cn } from '@/lib/utils';
import { RESULT_TOOLTIP, formatDay, formatSigned } from '@/lib/pnl';
import AddressAvatar from '@/components/AddressAvatar';
import YouBadge, { isSameAddress } from '@/components/YouBadge';
import { startPoll } from '@/lib/poll';

/**
 * The home of competitions. One program is live: the weekly sprint (the top
 * three by volume each week win 3,000, 2,000 and 1,000 bonus points, awarded
 * by the indexer). Everything here comes from GET /competitions/sprint: the
 * running week's full standings, the same week ranked by result (shown for
 * interest, it has no prize), the viewer's own places and the past winners.
 */
const DAY_MS = 86_400_000;
const PLACES = ['1st', '2nd', '3rd'];
const ordinal = (n: number) => {
  const tens = n % 100;
  if (tens >= 11 && tens <= 13) return `${n}th`;
  return `${n}${['th', 'st', 'nd', 'rd'][n % 10] || 'th'}`;
};

/** "2d 4h", "5h 12m", "now". */
function timeLeft(iso: string, now: number): string {
  const ms = new Date(iso).getTime() - now;
  if (!(ms > 0)) return 'now';
  const h = Math.floor(ms / 3_600_000);
  const d = Math.floor(h / 24);
  if (d >= 1) return `${d}d ${h % 24}h`;
  return `${h}h ${Math.floor((ms % 3_600_000) / 60_000)}m`;
}

function rankTone(rank: number) {
  if (rank === 1) return 'text-yellow bg-yellow/10';
  if (rank === 2) return 'text-foreground bg-surface-3';
  if (rank === 3) return 'text-orange bg-orange/10';
  return 'text-dim bg-surface-2';
}

/** Rows of a board before "Show all"; the viewer's own row is listed whatever its place. */
const FIRST_ROWS = 20;

type Board = 'volume' | 'result';

export default function CompetitionsPage() {
  const { address, isConnected, connect } = useWallet();
  const [state, setState] = useState<{ for: string; data: SprintOverview | null; error: string | null } | null>(null);
  const [board, setBoard] = useState<Board>('volume');
  const [now, setNow] = useState<number | null>(null);
  const [showAll, setShowAll] = useState(false);

  useEffect(() => {
    const tick = () => setNow(Date.now());
    tick();
    const t = setInterval(tick, 30_000);
    return () => clearInterval(t);
  }, []);

  const viewerKey = isConnected && address ? address.toLowerCase() : '';
  useEffect(() => {
    let alive = true;
    const load = () => api.getSprintOverview(viewerKey || null)
      .then((data) => { if (alive) setState({ for: viewerKey, data, error: null }); })
      .catch((e: Error) => {
        if (alive) setState((prev) => (prev && prev.data ? prev : { for: viewerKey, data: null, error: e?.message || 'request failed' }));
        throw e;
      });
    load().catch(() => {});
    const stop = startPoll(load, 30_000);
    return () => { alive = false; stop(); };
  }, [viewerKey]);

  const s = state?.data ?? null;
  // The viewer's places belong to the wallet they were asked for.
  const viewer = s && state?.for === viewerKey ? s.viewer : null;
  const weekEnd = s ? new Date(new Date(s.awardAt).getTime() - DAY_MS) : null;
  const rb = s?.resultBoard ?? null;
  const cut = <T extends { rank: number; address: string }>(rows: T[]) => (showAll ? rows : rows.filter((r) => r.rank <= FIRST_ROWS || isSameAddress(r.address, address)));
  const boardRows = board === 'volume' ? (s?.standings.length ?? 0) : (rb?.standings.length ?? 0);

  return (
    <div className="page-shell space-y-5">
      <header>
        <h1 className="page-title">Competition</h1>
        <p className="page-sub">{s?.seasonEnded
          ? 'The weekly sprint ran through Season 1. Its past weeks and winners stay here.'
          : 'One competition is running: the weekly sprint. Every wallet that trades is in, there is nothing to join.'}</p>
      </header>
      {s?.seasonEnded && <Season1Ended ended={s.seasonEnded} sprint />}

      {!state ? (
        <div aria-hidden className="bg-surface border border-border rounded-xl h-[150px] animate-pulse" />
      ) : !s ? (
        <div className="bg-surface border border-border rounded-xl p-8 text-center">
          <p className="text-sm font-semibold text-foreground">Standings unavailable</p>
          <p className="text-xs text-dim mt-1">The trade API did not answer ({state.error}). Try again in a moment.</p>
        </div>
      ) : (
        <>
          {/* The sprint */}
          <section className="bg-surface border border-border rounded-xl p-4 md:p-5" data-testid="sprint-summary">
            <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
              <div className="min-w-0">
                <p className="text-xs font-semibold text-primary">Weekly sprint</p>
                <h2 className="text-lg font-semibold text-foreground mt-0.5">The top three by volume win bonus points</h2>
                <p className="text-xs text-dim mt-1">
                  This week: Monday {formatDay(s.weekStart)} to Sunday {weekEnd ? formatDay(weekEnd) : '-'} (UTC) · <span className="font-mono text-foreground/80">{formatPoints(s.participants)}</span> {s.participants === 1 ? 'trader' : 'traders'} so far
                </p>
              </div>
              <div className="text-left sm:text-right shrink-0">
                {s.seasonEnded ? (
                  <>
                    <p className="text-xs text-dim">This week</p>
                    <p className="text-xl font-semibold text-foreground" data-testid="sprint-time-left">No prizes</p>
                    <p className="text-xs text-dim">the season has ended</p>
                  </>
                ) : (
                  <>
                    <p className="text-xs text-dim">Time left</p>
                    <p className="text-xl font-mono font-semibold text-foreground" data-testid="sprint-time-left">{now == null ? '-' : timeLeft(s.awardAt, now)}</p>
                    <p className="text-xs text-dim">ends {formatUtcShort(s.awardAt)} UTC</p>
                  </>
                )}
              </div>
            </div>
            <dl className="grid grid-cols-3 gap-3 mt-4" data-testid="sprint-prizes">
              {s.prizes.map((p, i) => (
                <div key={i} className="bg-surface-2/60 border border-border rounded-lg px-3 py-2.5">
                  <dt className="text-xs text-dim">{PLACES[i] ?? ordinal(i + 1)} place</dt>
                  <dd className="text-base font-mono font-semibold text-foreground">{formatPoints(p)} <span className="text-xs font-text font-normal text-dim">points</span></dd>
                </div>
              ))}
            </dl>
          </section>

          {/* The viewer */}
          <section className="bg-surface border border-border rounded-xl p-4" data-testid="sprint-viewer">
            <h2 className="text-sm font-semibold text-foreground mb-2">Your position</h2>
            {!isConnected || !address ? (
              <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="text-xs text-dim leading-relaxed max-w-xl">Connect a wallet to see where it stands this week, how far it is from third place, and its place on the board by result.</p>
                <button
                  onClick={() => { connect().catch(() => {}); }}
                  className="px-5 h-9 premium-gradient text-black rounded-lg text-xs font-semibold transition-all hover:brightness-110 shrink-0"
                >Connect Wallet</button>
              </div>
            ) : !viewer || !viewer.volume ? (
              <p className="text-xs text-dim">Loading your position…</p>
            ) : (
              <div className="grid sm:grid-cols-2 gap-x-6 gap-y-3 text-xs">
                <div>
                  <p className="text-dim">By volume (the prize board)</p>
                  {viewer.volume.rank == null ? (
                    <p className="text-foreground mt-0.5 leading-relaxed">
                      No volume yet this week.{' '}
                      {viewer.volume.behindPrize != null
                        ? <>Third place stands at <span className="font-mono">{formatUsd(viewer.volume.behindPrize)}</span>.</>
                        : <>Fewer than three wallets have traded: the next trade takes a prize place.</>}{' '}
                      <Link href="/trade" className="text-primary hover:underline">Trade</Link>
                    </p>
                  ) : (
                    <p className="text-foreground mt-0.5 leading-relaxed">
                      <span className="text-base font-mono font-semibold">{ordinal(viewer.volume.rank)}</span> of <span className="font-mono">{formatPoints(s.participants)}</span> with <span className="font-mono">{formatUsd(viewer.volume.volume)}</span> in <span className="font-mono">{formatPoints(viewer.volume.trades)}</span> fills.{' '}
                      {viewer.volume.prize != null && <>As it stands: <span className="font-mono text-primary">+{formatPoints(viewer.volume.prize)}</span> points.{' '}</>}
                      {viewer.volume.behindPrize != null && <><span className="font-mono">{formatUsd(viewer.volume.behindPrize)}</span> behind third place.</>}
                      {viewer.volume.aheadOfNext != null && <><span className="font-mono">{formatUsd(viewer.volume.aheadOfNext)}</span> ahead of fourth place.</>}
                    </p>
                  )}
                </div>
                {viewer.result && rb && (
                  <div>
                    <p className="text-dim">By result (for display, no prize)</p>
                    {viewer.result.rank != null ? (
                      <p className="text-foreground mt-0.5 leading-relaxed">
                        <span className="text-base font-mono font-semibold">{ordinal(viewer.result.rank)}</span> of <span className="font-mono">{formatPoints(rb.eligible - rb.unmeasured)}</span> with{' '}
                        <span className={cn('font-mono', (viewer.result.result ?? 0) > 0 ? 'text-green' : (viewer.result.result ?? 0) < 0 ? 'text-red' : '')}>{formatSigned(viewer.result.result)} MRSN</span>{viewer.result.partial ? ' since your result history starts' : ' this week'}.
                      </p>
                    ) : viewer.result.volumeNeeded > 0 ? (
                      <p className="text-foreground mt-0.5 leading-relaxed">Not listed yet: <span className="font-mono">{formatUsd(viewer.result.volumeNeeded)}</span> more volume this week reaches the <span className="font-mono">{formatUsd(rb.minVolume)}</span> the board asks for.</p>
                    ) : (
                      <p className="text-foreground mt-0.5 leading-relaxed">Enough volume, but no result measured for this wallet yet. Results are measured for wallets on the leaderboard, every 10 minutes.</p>
                    )}
                  </div>
                )}
              </div>
            )}
          </section>

          {/* The boards */}
          <section className="bg-surface border border-border rounded-xl overflow-hidden" data-testid="sprint-boards">
            <div className="px-4 py-3 border-b border-border flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-px bg-background rounded-md border border-border overflow-hidden" role="group" aria-label="Board">
                {([['volume', 'By volume (prizes)'], ['result', 'By result (no prize)']] as [Board, string][]).map(([v, label]) => (
                  <button
                    key={v}
                    type="button"
                    onClick={() => setBoard(v)}
                    aria-pressed={board === v}
                    data-testid={`board-${v}`}
                    className={cn('px-3 py-1.5 text-xs font-medium transition-colors', board === v ? 'bg-foreground/[0.07] text-foreground' : 'bg-surface-2 text-dim hover:text-foreground')}
                  >{label}</button>
                ))}
              </div>
              <p className="text-xs text-dim">
                {board === 'volume'
                  ? <>Standings this week{s.participants > s.standings.length ? <>, the first <span className="font-mono">{s.standings.length}</span> of <span className="font-mono">{formatPoints(s.participants)}</span></> : ''} · refreshed every 30 s</>
                  : <>For display, no prize{rb?.updatedAt ? <> · results as of {formatUtcShort(rb.updatedAt)} UTC</> : ''}</>}
              </p>
            </div>

            {board === 'volume' ? (
              s.standings.length === 0 ? (
                <p className="text-xs text-dim text-center py-12 px-4">Nobody has traded yet this week: the first trade takes the lead. <Link href="/trade" className="text-primary hover:underline">Trade</Link></p>
              ) : (
                <table className="w-full text-xs" data-testid="board-volume-table">
                  <thead>
                    <tr className="text-dim border-b border-border bg-surface-2/30">
                      <th className="text-left font-medium pl-4 pr-2 py-2 w-14">Rank</th>
                      <th className="text-left font-medium px-2 py-2">Trader</th>
                      <th className="text-right font-medium px-2 py-2 hidden sm:table-cell">Fills</th>
                      <th className="text-right font-medium px-2 py-2" title="Notional traded this week, as taker and as maker">Volume</th>
                      <th className="text-right font-medium pl-2 pr-4 py-2">Prize</th>
                    </tr>
                  </thead>
                  <tbody>
                    {cut(s.standings).map((r) => (
                      <tr key={r.address} className={cn('border-b border-border/40 last:border-0', isSameAddress(r.address, address) && 'bg-primary/[0.04]')}>
                        <td className="pl-4 pr-2 py-2"><span className={cn('inline-flex items-center justify-center w-7 h-6 rounded font-semibold', rankTone(r.rank))}>{r.rank}</span></td>
                        <td className="px-2 py-2"><Trader address={r.address} me={address} /></td>
                        <td className="px-2 py-2 text-right text-foreground/80 hidden sm:table-cell">{formatPoints(r.trades)}</td>
                        <td className="px-2 py-2 text-right text-foreground">{formatUsd(r.volume)}</td>
                        <td className="pl-2 pr-4 py-2 text-right">{s.prizes[r.rank - 1] != null ? <span className="text-primary">+{formatPoints(s.prizes[r.rank - 1])}</span> : <span className="text-dim">-</span>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )
            ) : rb && (
              <>
                <p className="px-4 py-2.5 text-xs text-dim leading-relaxed border-b border-border/60" data-testid="result-board-note">
                  The same week ranked by result, for wallets with at least <span className="font-mono">{formatUsd(rb.minVolume)}</span> of volume this week. It is shown for interest: it has no prize and changes no points.
                  Result: each wallet&apos;s result now minus its result at the start of the week, in MRSN. {RESULT_TOOLTIP}
                  {rb.historyShort && rb.historySince && <> The result history starts on {formatUtcShort(rb.historySince)} UTC, after this week began, so this week&apos;s figures are measured from there.</>}
                  {rb.unmeasured > 0 && <> <span className="font-mono">{rb.unmeasured}</span> {rb.unmeasured === 1 ? 'wallet has' : 'wallets have'} the volume but no result on record (results are measured for wallets on the leaderboard).</>}
                </p>
                {rb.standings.length === 0 ? (
                  <p className="text-xs text-dim text-center py-12 px-4">No wallet with <span className="font-mono">{formatUsd(rb.minVolume)}</span> of volume has a result on record yet this week.</p>
                ) : (
                  <table className="w-full text-xs" data-testid="board-result-table">
                    <thead>
                      <tr className="text-dim border-b border-border bg-surface-2/30">
                        <th className="text-left font-medium pl-4 pr-2 py-2 w-14">Rank</th>
                        <th className="text-left font-medium px-2 py-2">Trader</th>
                        <th className="text-right font-medium px-2 py-2 hidden sm:table-cell">Volume</th>
                        <th className="text-right font-medium pl-2 pr-4 py-2" title={RESULT_TOOLTIP}>Result this week (MRSN)</th>
                      </tr>
                    </thead>
                    <tbody>
                      {cut(rb.standings).map((r) => (
                        <tr key={r.address} className={cn('border-b border-border/40 last:border-0', isSameAddress(r.address, address) && 'bg-primary/[0.04]')}>
                          <td className="pl-4 pr-2 py-2"><span className="inline-flex items-center justify-center w-7 h-6 rounded font-semibold text-dim bg-surface-2">{r.rank}</span></td>
                          <td className="px-2 py-2"><Trader address={r.address} me={address} /></td>
                          <td className="px-2 py-2 text-right text-foreground/80 hidden sm:table-cell">{formatUsd(r.volume)}</td>
                          <td className={cn('pl-2 pr-4 py-2 text-right font-semibold', r.result > 0 ? 'text-green' : r.result < 0 ? 'text-red' : 'text-foreground/80')}>
                            {formatSigned(r.result)}
                            {r.partial && !rb.historyShort && r.since && <span className="ml-1.5 font-text font-normal text-dim" title="This wallet's result history starts after the week began">since {formatDay(r.since)}</span>}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </>
            )}
            {boardRows > FIRST_ROWS && (
              <button
                type="button"
                onClick={() => setShowAll((v) => !v)}
                aria-expanded={showAll}
                data-testid="board-show-all"
                className="w-full px-4 py-2.5 border-t border-border text-xs font-medium text-primary hover:bg-surface-2/40 transition-colors"
              >{showAll ? `Show the first ${FIRST_ROWS}` : `Show all ${boardRows}`}</button>
            )}
          </section>

          <div className="grid lg:grid-cols-2 gap-5">
            {/* Rules */}
            <section className="bg-surface border border-border rounded-xl p-4" data-testid="sprint-rules">
              <h2 className="text-sm font-semibold text-foreground mb-2">Rules</h2>
              <ul className="space-y-1.5 text-xs text-foreground/80 leading-relaxed list-disc pl-4">
                <li>A week runs from Monday 00:00 UTC to the next Monday 00:00 UTC. The standings start from zero each week.</li>
                <li>Your volume is the notional of your fills (price times size at USD-quoted prices). A fill counts for its taker and for its maker.</li>
                <li>When the week ends, the three wallets with the most volume receive {s.prizes.map((p, i) => (
                  <span key={i}>{i > 0 && (i === s.prizes.length - 1 ? ' and ' : ', ')}<span className="font-mono">{formatPoints(p)}</span></span>
                ))} bonus points, added to their points within minutes of Monday 00:00 UTC.</li>
                <li>There is nothing to join: every wallet that trades is in the standings.</li>
                <li>The network&apos;s market-making bots, the Maker Vault and wallets excluded from points are not ranked.</li>
                <li>The award counts the same trades as trading points do, so volume on a market that earns no points does not count for the prize. From block 5,254,200 (about midnight UTC, 18 Dec 2026) that includes every market not listed in the terminal.</li>
                <li>Points are a record of testnet activity and have no monetary value. See <Link href="/points" className="text-primary hover:underline">Points</Link> and the <Link href="/terms" className="text-primary hover:underline">terms</Link>.</li>
              </ul>
            </section>

            {/* Past winners */}
            <section className="bg-surface border border-border rounded-xl overflow-hidden" data-testid="sprint-winners">
              <h2 className="text-sm font-semibold text-foreground px-4 pt-4 pb-2">Past winners</h2>
              {s.winners.length === 0 ? (
                <p className="text-xs text-dim px-4 pb-4">No week has been awarded yet.</p>
              ) : (
                <div className="max-h-[420px] overflow-y-auto">
                  {s.winners.map((w) => (
                    <div key={w.weekStart} className="px-4 py-2.5 border-t border-border/50">
                      <p className="text-xs text-dim mb-1">Week of {formatDay(`${w.weekStart}T00:00:00Z`)}</p>
                      <ol className="space-y-1 text-xs">
                        {w.winners.map((x) => (
                          <li key={x.address} className="flex items-center gap-3">
                            <span className={cn('inline-flex items-center justify-center w-6 h-5 rounded font-mono font-semibold shrink-0', rankTone(x.rank))}>{x.rank}</span>
                            <span className="flex-1 min-w-0"><Trader address={x.address} me={address} /></span>
                            <span className="font-mono text-foreground/80 hidden sm:inline">{formatUsd(x.volume)}</span>
                            <span className="font-mono text-primary w-16 text-right shrink-0">+{formatPoints(x.points)}</span>
                          </li>
                        ))}
                      </ol>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>
          <p className="text-xs text-dim">The all-time boards by result, volume and points are on the <Link href="/leaderboard" className="text-primary hover:underline">leaderboard</Link>.</p>
        </>
      )}
    </div>
  );
}

function Trader({ address, me }: { address: string; me?: string | null }) {
  return (
    <span className="flex items-center min-w-0">
      <Link href={`/trader/${address}`} className="inline-flex items-center gap-2 text-foreground hover:text-primary min-w-0">
        <AddressAvatar address={address} size={18} initials={false} />
        <span className="font-mono truncate">{shortenAddress(address, 4)}</span>
      </Link>
      {isSameAddress(address, me) && <YouBadge />}
    </span>
  );
}
