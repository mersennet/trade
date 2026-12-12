'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { api, type SprintStatus } from '@/lib/api';
import { useStore } from '@/stores/useStore';
import { startPoll } from '@/lib/poll';

/**
 * Where the connected trader stands in the weekly sprint (the top three by
 * volume win points; the week resets Monday 00:00 UTC), as one line in the
 * last 48 hours of the week: "Weekly sprint: you are 4th, $1.2M behind 3rd".
 * It links to the competitions page and can be hidden for the rest of the week.
 *
 * Nothing is shown, and nothing is fetched, outside those 48 hours, without a
 * wallet, or for a wallet with no volume this week.
 *
 * Desktop: the line sits in the free middle of the fixed status line at the
 * bottom of the window. Phone (no status line): a line under the tab bar.
 */
const HIDDEN_KEY = 'mersennet-trade_sprint_hidden_week';
const WINDOW_MS = 48 * 3_600_000;
const WEEK_MS = 7 * 86_400_000;

/** This week's Monday 00:00 UTC, as the API computes it. */
function weekStartUtc(now: number): number {
  const d = new Date(now);
  const day = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  return day - ((d.getUTCDay() + 6) % 7) * 86_400_000;
}

const ordinal = (n: number) => {
  const tens = n % 100;
  if (tens >= 11 && tens <= 13) return `${n}th`;
  return `${n}${['th', 'st', 'nd', 'rd'][n % 10] || 'th'}`;
};

/** "$1.2M", "$310K", "$850". */
function shortUsd(n: number): string {
  const a = Math.max(0, n);
  if (a >= 1e9) return `$${(a / 1e9).toFixed(1)}B`;
  if (a >= 1e6) return `$${(a / 1e6).toFixed(1)}M`;
  if (a >= 1e3) return `$${Math.round(a / 1e3)}K`;
  return `$${Math.round(a)}`;
}

type Standing = { place: string; gap: string | null; versus: string | null };

/** The wallet's line from the standings, or null when it has no volume this week. */
function standingOf(sprint: SprintStatus, me: string, ownVolume: { volume: number; atLeast: boolean } | null): Standing | null {
  const list = sprint.standings;
  const mine = list.find((s) => s.address.toLowerCase() === me);
  const third = list.find((s) => s.rank === 3);
  if (mine) {
    if (!(mine.volume > 0)) return null;
    if (mine.rank >= 4 && third) return { place: ordinal(mine.rank), gap: shortUsd(third.volume - mine.volume), versus: 'behind 3rd' };
    if (mine.rank <= 2 && third) return { place: ordinal(mine.rank), gap: shortUsd(mine.volume - third.volume), versus: 'ahead of 3rd' };
    const fourth = list.find((s) => s.rank === 4);
    if (mine.rank === 3 && fourth) return { place: '3rd', gap: shortUsd(mine.volume - fourth.volume), versus: 'ahead of 4th' };
    return { place: ordinal(mine.rank), gap: null, versus: null };
  }
  // The API lists the top ten. Below them the wallet's own trades give its volume.
  if (!ownVolume || !(ownVolume.volume > 0) || !third || list.length < 10) return null;
  return {
    place: 'outside the top 10',
    gap: `${ownVolume.atLeast ? 'up to ' : ''}${shortUsd(third.volume - ownVolume.volume)}`,
    versus: 'behind 3rd',
  };
}

export default function SprintStanding() {
  const address = useStore((s) => s.wallet.address);
  // The clock, read once a minute: the line appears when the window opens and goes at the reset.
  const [now, setNow] = useState<number | null>(null);
  const [hiddenWeek, setHiddenWeek] = useState<string | null>(null);
  const [result, setResult] = useState<{ address: string; week: string; standing: Standing | null } | null>(null);

  useEffect(() => {
    const tick = () => setNow(Date.now());
    tick();
    try { setHiddenWeek(localStorage.getItem(HIDDEN_KEY)); } catch { /* storage unavailable */ }
    const t = setInterval(tick, 60_000);
    return () => clearInterval(t);
  }, []);

  const weekStart = now == null ? null : weekStartUtc(now);
  const week = weekStart == null ? null : new Date(weekStart).toISOString().slice(0, 10);
  const inWindow = now != null && weekStart != null && weekStart + WEEK_MS - now <= WINDOW_MS;
  const active = inWindow && !!address && hiddenWeek !== week;

  useEffect(() => {
    if (!active || !address || !week) return;
    const me = address.toLowerCase();
    let alive = true;
    const load = async () => {
      const sprint = await api.getSprint();
      // After the Season 1 freeze the week is not awarded: no standing line.
      if (sprint.seasonEnded) { if (alive) setResult(null); return; }
      // The API's own week: around the reset its clock decides, not this one.
      const apiWeek = sprint.weekStart.slice(0, 10);
      let own: { volume: number; atLeast: boolean } | null = null;
      if (!sprint.standings.some((s) => s.address.toLowerCase() === me) && sprint.standings.length >= 10) {
        const since = new Date(sprint.weekStart).getTime();
        const { trades } = await api.getUserTrades(me, 500);
        const inWeek = (trades || []).filter((t) => new Date(t.time).getTime() >= since);
        // Both sides of a fill count, as in the standings.
        const volume = inWeek.reduce((sum, t) => sum + Number(t.price) * Number(t.size)
          * ((t.taker?.toLowerCase() === me ? 1 : 0) + (t.maker?.toLowerCase() === me ? 1 : 0)), 0);
        own = { volume, atLeast: (trades || []).length >= 500 && inWeek.length === trades.length };
      }
      if (alive) setResult({ address: me, week: apiWeek, standing: standingOf(sprint, me, own) });
    };
    load().catch(() => { /* the next poll tries again */ });
    const stop = startPoll(load, 60_000);
    return () => { alive = false; stop(); };
  }, [active, address, week]);

  if (!active || !address || !result || result.address !== address.toLowerCase() || result.week !== week || !result.standing) return null;
  const { place, gap, versus } = result.standing;
  const hide = () => {
    try { localStorage.setItem(HIDDEN_KEY, week!); } catch { /* storage unavailable: hidden for this visit */ }
    setHiddenWeek(week);
  };
  const sentence = `Weekly sprint: you are ${place}${gap ? `, ${gap} ${versus}` : ''}`;

  return (
    <div
      data-testid="sprint-standing"
      className="shrink-0 flex items-center justify-center gap-1 pl-3 pr-1.5 py-1 bg-surface border-b border-border text-[12px] text-dim md:fixed md:bottom-0 md:left-[19rem] md:right-[17rem] md:z-[41] md:h-6 md:p-0 md:bg-transparent md:border-0 md:pointer-events-none"
    >
      <Link
        href="/competitions"
        title={`${sentence}. The top 3 by volume this week win points. Open the standings.`}
        className="min-w-0 truncate hover:text-foreground transition-colors md:pointer-events-auto max-md:flex-1"
      >
        <span className="text-muted md:max-lg:hidden">Weekly sprint: </span>
        <span className="hidden md:max-lg:inline text-muted">Sprint: </span>
        <span className="md:max-lg:hidden">you are </span>
        <span className={/^\d/.test(place) ? 'font-mono text-foreground' : 'text-foreground'}>{place}</span>
        {gap && <>, <span className="font-mono text-foreground">{gap}</span> {versus}</>}
      </Link>
      <button
        type="button"
        onClick={hide}
        aria-label="Hide the sprint standing for this week"
        title="Hide for this week"
        className="w-7 h-7 md:w-5 md:h-5 flex items-center justify-center rounded text-dim hover:text-foreground transition-colors shrink-0 md:pointer-events-auto"
      >
        <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" aria-hidden><line x1="6" y1="6" x2="18" y2="18" /><line x1="18" y1="6" x2="6" y2="18" /></svg>
      </button>
    </div>
  );
}
