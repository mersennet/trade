'use client';
import Season1Ended, { type SeasonEnded } from '@/components/points/Season1Ended';
import Link from 'next/link';
import { useStore } from '@/stores/useStore';
import { useEffect, useState, type ReactNode } from 'react';
import { useWallet } from '@/hooks/useWallet';
import { api, type PointsResponse, type PointsEntry } from '@/lib/api';
import { formatPoints, shortenAddress, cn } from '@/lib/utils';
import AddressAvatar from '@/components/AddressAvatar';
import YouBadge, { isSameAddress } from '@/components/YouBadge';
import NodeRunnerCard from '@/components/points/NodeRunnerCard';
import { standing, TOP_N, type BoardRow, type Standing } from '@/components/points/standing';

const TIERS = [
  { name: 'Bronze',   min: 0,       tone: 'text-orange',     dot: 'bg-orange' },
  { name: 'Silver',   min: 1000,    tone: 'text-foreground', dot: 'bg-foreground' },
  { name: 'Gold',     min: 10000,   tone: 'text-yellow',     dot: 'bg-yellow' },
  { name: 'Platinum', min: 100000,  tone: 'text-cyan',       dot: 'bg-cyan' },
  { name: 'Diamond',  min: 1000000, tone: 'text-primary',    dot: 'bg-primary' },
];

function tierTone(name: string) {
  const t = TIERS.find((x) => x.name.toLowerCase() === (name || '').toLowerCase());
  return t?.tone || 'text-dim';
}

const plural = (n: number) => `${formatPoints(n)} ${Math.floor(n) === 1 ? 'point' : 'points'}`;

export default function PointsPage() {
  const { address, isConnected } = useWallet();
  const [points, setPoints] = useState<PointsResponse | null>(null);
  const [pointsFailed, setPointsFailed] = useState(false);
  const [leaderboard, setLeaderboard] = useState<PointsEntry[]>([]);
  // Wallets with points this season (the board lists the first 100 of them).
  const [ranked, setRanked] = useState<number | null>(null);
  const [showAll, setShowAll] = useState(false);
  // Set once the chain is past the Season 1 freeze block (the sprint answer carries it).
  const [ended, setEnded] = useState<SeasonEnded | null>(null);

  useEffect(() => {
    if (address) {
      api.getPoints(address).then((p) => { setPoints(p); setPointsFailed(false); }).catch(() => setPointsFailed(true));
    }
    api.getSprint().then((sp) => setEnded(sp.seasonEnded ?? null)).catch(() => {});
    api.getPointsLeaderboard().then((r) => {
      setLeaderboard(r.leaderboard);
      const n = (r as { total?: number | null }).total;
      setRanked(typeof n === 'number' ? n : null);
    }).catch(() => {});
  }, [address]);

  // Only the connected wallet's own reading (a previous wallet's is ignored).
  const mine = isConnected && points && isSameAddress(points.address, address) ? points : null;
  const where = mine && address ? standing(address, mine, leaderboard, ranked) : null;
  const rows = showAll ? leaderboard : leaderboard.slice(0, TOP_N);

  const howToEarn = <HowToEarn />;
  const nodeRunner = <NodeRunnerCard />;
  const board = (
    <div className="bg-surface border border-border rounded-xl overflow-hidden" data-testid="points-board">
      <div className="px-4 py-2.5 border-b border-border flex items-center justify-between gap-3">
        <h3 className="text-[11px] font-semibold text-foreground uppercase tracking-wider">Points Leaderboard</h3>
        {leaderboard.length > 0 && (
          <span className="text-[10px] text-dim font-mono text-right">
            {showAll ? `Top ${leaderboard.length}` : `Top ${Math.min(TOP_N, leaderboard.length)}`}
            {ranked != null && ranked >= leaderboard.length ? ` of ${ranked.toLocaleString('en-US')} wallets` : ''}
          </span>
        )}
      </div>
      <BoardTable rows={rows} viewer={address} empty="No points earned yet" />
      {leaderboard.length > TOP_N && (
        <button
          onClick={() => setShowAll((v) => !v)}
          className="w-full px-4 py-2.5 border-t border-border text-[11px] font-semibold uppercase tracking-wider text-primary hover:bg-surface-2/40 transition-colors"
          data-testid="points-board-toggle"
        >
          {showAll ? `Show top ${TOP_N}` : `Show all ${leaderboard.length}`}
        </button>
      )}
    </div>
  );

  return (
    <div className="page-shell space-y-5">
      <header>
        <div className="flex items-center gap-2 flex-wrap">
          <h1 className="page-title">Points & Rewards</h1>
          <span className="px-1.5 py-0.5 bg-primary/10 text-primary rounded text-[9px] font-semibold uppercase tracking-wider">{ended ? 'Season 1 · Ended' : 'Season 1 · Live'}</span>
        </div>
        <p className="page-sub">{ended
          ? 'Season 1 counted trading, verified nodes, liquidity in the maker vault, referrals and the weekly sprint. These are the final figures.'
          : 'Earn points by trading, running a verified node, providing liquidity in the maker vault, referring traders and winning the weekly sprint'}</p>
      </header>
      {ended && <Season1Ended ended={ended} />}

      {isConnected ? (
        <>
          {/* Where am I, and what is next. */}
          {mine && where ? (
            <StandingCard points={mine} where={where} />
          ) : (
            <div className="bg-surface border border-border rounded-xl p-5 md:p-6 text-sm text-dim" data-testid="points-standing-loading">
              {pointsFailed ? 'Could not read your points just now. Reload the page to try again.' : 'Reading your points…'}
            </div>
          )}

          {where && where.around.length > 0 && (
            <div className="bg-surface border border-border rounded-xl overflow-hidden" data-testid="points-around">
              <div className="px-4 py-2.5 border-b border-border">
                <h3 className="text-[11px] font-semibold text-foreground uppercase tracking-wider">Around you</h3>
              </div>
              <BoardTable rows={where.around} viewer={address} />
            </div>
          )}

          {howToEarn}
          {nodeRunner}
          {board}
        </>
      ) : (
        <>
          {howToEarn}
          <div className="bg-surface border border-border rounded-xl px-4 py-3.5 md:px-5 flex flex-col sm:flex-row items-start sm:items-center gap-3" data-testid="points-connect">
            <div className="flex-1">
              <p className="text-sm text-foreground font-semibold">Connect a wallet to see your points</p>
              <p className="text-xs text-dim mt-1 leading-relaxed">Your rank, tier, points by source and the gap to the next place are read for the connected address. The board below works without a wallet.</p>
            </div>
            <button
              onClick={() => useStore.getState().requestConnect()}
              className="px-5 h-9 premium-gradient text-black rounded-lg text-[11.5px] font-semibold transition-all hover:brightness-110 shrink-0"
            >
              Connect Wallet
            </button>
          </div>
          {board}
          {nodeRunner}
        </>
      )}

      <p className="text-[11px] text-dim leading-relaxed">
        Points record testnet participation. They have no monetary value and promise no token, allocation or
        reward; totals may be recalculated, and points from wash trading, farming or exploits forfeited. See the{' '}
        <Link href="/terms" className="text-primary hover:underline">terms</Link>.
      </p>
    </div>
  );
}

/** Rank, total, tier, the gap to the next rank and tier, and points by source. */
function StandingCard({ points, where }: { points: PointsResponse; where: Standing }) {
  const total = points.totalPoints || 0;
  const currentTier = TIERS.slice().reverse().find((t) => total >= t.min) || TIERS[0];
  const nextTier = TIERS[TIERS.indexOf(currentTier) + 1];
  // Share of the next threshold already earned (5,500 / 10,000 = 55.0%), floored
  // to one decimal so it never shows 100.0% before the tier is reached.
  const progress = nextTier ? Math.min(1000, Math.floor(total * 1000 / nextTier.min)) / 10 : 100;
  const pointsToNext = nextTier ? Math.max(0, nextTier.min - Math.floor(total)) : 0;

  let nextRank: ReactNode;
  if (where.rank == null) {
    nextRank = 'No points yet. Your first trade puts you on the board.';
  } else if (where.ahead) {
    nextRank = where.ahead.gap > 0
      ? <><Num>{plural(where.ahead.gap)}</Num> behind #{where.ahead.rank}</>
      : <>Level with #{where.ahead.rank}</>;
  } else if (where.toBoard) {
    nextRank = <><Num>{plural(where.toBoard.gap)}</Num> behind #{where.toBoard.rank}, the last place on the board</>;
  } else if (where.rank === 1) {
    nextRank = where.behind
      ? <>You lead the board. #{where.behind.rank} is <Num>{plural(where.behind.gap)}</Num> behind.</>
      : 'You lead the board.';
  } else {
    nextRank = 'The board is updating. Check again in a few minutes.';
  }

  const sources = [
    { label: 'Trading',  value: points.tradingPoints },
    { label: 'Node',     value: points.nodePoints || 0 },
    { label: 'Referral', value: points.referralPoints },
    { label: 'Bonus',    value: points.bonusPoints || 0, hint: 'Weekly sprint prizes and bug bounty awards' },
    { label: 'LP',       value: points.lpPoints },
  ];

  return (
    <div className="bg-surface border border-border rounded-xl overflow-hidden" data-testid="points-standing">
      <div className="p-5 md:p-6 grid gap-x-10 gap-y-5 md:grid-cols-[auto_1fr] md:items-start">
        {/* Rank and total sit side by side, also on a phone; they wrap if a number grows too long. */}
        <div className="flex flex-wrap items-start gap-x-8 md:gap-x-10 gap-y-4">
          <div>
            <p className="text-[10.5px] text-dim uppercase tracking-wider">Your rank</p>
            <p className="mt-1.5 font-mono font-bold text-foreground tabular-nums leading-none whitespace-nowrap" data-testid="points-rank">
              <span className="text-[28px] sm:text-[36px] md:text-[44px]">{where.rank != null ? `#${where.rank.toLocaleString('en-US')}` : '-'}</span>
              {where.rank != null && where.of != null && (
                <span className="ml-2 text-[12px] sm:text-[13px] font-normal text-dim">of {where.of.toLocaleString('en-US')}</span>
              )}
            </p>
            <div className="flex items-center gap-2 mt-2.5">
              <span className={cn('w-2 h-2 rounded-full', currentTier.dot)} />
              <span className={cn('text-[12px] font-semibold uppercase tracking-wider', currentTier.tone)}>{currentTier.name}</span>
            </div>
          </div>

          <div>
            <p className="text-[10.5px] text-dim uppercase tracking-wider">Total points</p>
            <p className="mt-1.5 text-[28px] sm:text-[36px] md:text-[44px] font-mono font-bold text-foreground tabular-nums leading-none whitespace-nowrap" data-testid="points-total">
              {formatPoints(total)}
            </p>
          </div>
        </div>

        <div className="md:justify-self-end w-full md:max-w-[380px] space-y-3" data-testid="points-next">
          <div>
            <p className="text-[10.5px] text-dim uppercase tracking-wider">Next rank</p>
            <p className="mt-1 text-[13px] text-foreground/90 leading-snug">{nextRank}</p>
          </div>
          <div>
            <p className="text-[10.5px] text-dim uppercase tracking-wider">Next tier</p>
            {nextTier ? (
              <>
                <p className="mt-1 text-[13px] text-foreground/90 leading-snug">
                  <Num>{plural(pointsToNext)}</Num> to <span className={cn('font-semibold', nextTier.tone)}>{nextTier.name}</span>
                </p>
                <div className="mt-2 h-1.5 bg-surface-2 rounded-full overflow-hidden">
                  <div className={cn('h-full rounded-full transition-all duration-500', nextTier.dot)} style={{ width: `${progress}%` }} />
                </div>
                {/* total / threshold: with the remainder above, the numbers add up on sight. */}
                <p className="text-[10.5px] text-dim mt-1.5 font-mono tabular-nums">
                  <span className="text-foreground">{formatPoints(total)}</span> / {formatPoints(nextTier.min)} · {progress.toFixed(1)}%
                </p>
              </>
            ) : (
              <p className="mt-1 text-[13px] text-foreground/90 leading-snug">
                <span className={cn('font-semibold', currentTier.tone)}>{currentTier.name}</span> is the top tier
              </p>
            )}
          </div>
        </div>
      </div>

      {/* Points by source */}
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-px bg-border border-t border-border">
        {sources.map((s, i) => (
          <div key={s.label} className={cn('bg-surface px-4 py-3', i === sources.length - 1 && 'col-span-2 sm:col-span-1')} title={s.hint}>
            <p className="text-[10px] text-dim uppercase tracking-wider font-medium mb-1.5">{s.label}</p>
            <p className="text-[17px] font-mono font-semibold text-foreground tabular-nums leading-none">{formatPoints(s.value)}</p>
          </div>
        ))}
      </div>
    </div>
  );
}

function Num({ children }: { children: ReactNode }) {
  return <span className="font-mono font-semibold text-foreground tabular-nums">{children}</span>;
}

function BoardTable({ rows, viewer, empty }: { rows: BoardRow[]; viewer?: string | null; empty?: string }) {
  return (
    <table className="w-full text-sm">
      <thead>
        <tr className="text-dim text-[10px] uppercase tracking-wider font-medium border-b border-border bg-surface-2/30">
          <th className="text-left px-3 sm:px-4 py-2 w-12 sm:w-16">Rank</th>
          <th className="text-left px-3 sm:px-4 py-2">Trader</th>
          <th className="text-right px-3 sm:px-4 py-2">Points</th>
          <th className="hidden sm:table-cell text-right px-4 py-2">Tier</th>
        </tr>
      </thead>
      <tbody>
        {rows.length > 0 ? rows.map((e) => {
          const you = isSameAddress(e.address, viewer);
          return (
            <tr
              key={e.address}
              data-you={you ? 'true' : undefined}
              className={cn(
                'border-b border-border last:border-0 hover:bg-surface-2/40 transition-colors',
                you && 'bg-primary/[0.08] shadow-[inset_3px_0_0_var(--primary)]',
              )}
            >
              <td className="px-3 sm:px-4 py-2.5">
                <span className={cn(
                  'inline-flex items-center justify-center min-w-7 h-7 px-1 rounded-md font-mono font-bold text-[12px]',
                  e.rank === 1 ? 'text-yellow bg-yellow/10' :
                  e.rank === 2 ? 'text-foreground bg-surface-2' :
                  e.rank === 3 ? 'text-orange bg-orange/10' : 'text-dim bg-surface-2'
                )}>{e.rank}</span>
              </td>
              <td className="px-3 sm:px-4 py-2.5">
                <div className="flex items-center gap-2.5">
                  <AddressAvatar address={e.address} size={22} />
                  <span className="text-foreground font-mono text-[12.5px] whitespace-nowrap">
                    <span className="sm:hidden">{shortenAddress(e.address, 4)}</span>
                    <span className="hidden sm:inline">{shortenAddress(e.address, 6)}</span>
                  </span>
                  {you && <YouBadge />}
                </div>
              </td>
              <td className="px-3 sm:px-4 py-2.5 text-right font-mono font-semibold tabular-nums whitespace-nowrap">
                <span className="text-foreground">{formatPoints(e.totalPoints)}</span>
                {/* Phones have no tier column: the tier is the dot's colour. */}
                <span className={cn('sm:hidden inline-block w-1.5 h-1.5 rounded-full ml-2 align-middle bg-current', tierTone(e.tier))} title={e.tier} />
              </td>
              <td className={cn('hidden sm:table-cell px-4 py-2.5 text-right text-[12px] font-semibold uppercase tracking-wider', tierTone(e.tier))}>{e.tier}</td>
            </tr>
          );
        }) : (
          <tr><td colSpan={4} className="text-center py-10 text-dim text-xs">{empty || 'Nothing to show yet'}</td></tr>
        )}
      </tbody>
    </table>
  );
}

function HowToEarn() {
  const link = 'text-primary hover:underline';
  const ways: { action: string; desc: ReactNode }[] = [
    { action: 'Trading',       desc: '1 point per $1 traded (both sides of a fill, maker and taker count the same), on the first $100,000 of volume per wallet per day (UTC). Counted from your on-chain volume and updated every few minutes. Trades in the markets this terminal lists count; from block 5,254,200 (about midnight UTC, 18 Dec 2026) trades in a market somebody else created earn nothing. Volume above the daily cap still counts for the weekly sprint.' },
    { action: 'Node runner',   desc: '500 points a day per operator wallet with a verified, online node (one node counts per operator). Verify yours in the box on this page.' },
    { action: 'Vault LP',      desc: <>0.1 point per MRSN per day deposited in the <Link href="/vault" className={link}>maker vault</Link> (1,000 MRSN for a day = 100 points), credited every few minutes. Deposits opened September 20, 2026 (block 1,605,600).</> },
    { action: 'Referrals',     desc: <>10% of referee trading points: share your code from the <Link href="/referrals" className={link}>Referrals page</Link>; the referee confirms with one signature</> },
    { action: 'Weekly sprint', desc: <>Top 3 by volume each week (Monday 00:00 UTC): 3,000 / 2,000 / 1,000 bonus points. Standings and rules are on the <Link href="/competitions" className={link}>Competitions page</Link>.</> },
    { action: 'Bug bounty',    desc: <>A security issue reported privately to <a href="mailto:security@mersennet.com" className={link}>security@mersennet.com</a>: 50,000 / 20,000 / 5,000 / 1,000 bonus points by severity. Rules in the docs (Points: Season 1)</> },
  ];
  return (
    <div className="bg-surface border border-border rounded-xl overflow-hidden" data-testid="points-how">
      <div className="px-4 py-2.5 border-b border-border">
        <h3 className="text-[11px] font-semibold text-foreground uppercase tracking-wider">How to Earn</h3>
      </div>
      <div className="divide-y divide-border">
        {ways.map((e) => (
          <div key={e.action} className="flex items-center justify-between gap-3 px-4 py-3">
            <div>
              <p className="text-foreground text-[13px] font-medium">{e.action}</p>
              <p className="text-[11.5px] text-dim mt-0.5">{e.desc}</p>
            </div>
            <span className="font-mono text-[11px] font-semibold uppercase tracking-wider px-2 py-0.5 rounded text-primary bg-primary/10 shrink-0">Live</span>
          </div>
        ))}
      </div>
    </div>
  );
}
