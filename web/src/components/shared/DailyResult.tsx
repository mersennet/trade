'use client';
import { useMemo } from 'react';

const DAY = 86_400;

/** The change of each UTC day from a curve of results: [{ day, change }], the running day last. */
export function dailyChanges(curve: { time: number; value: number }[], days = 30): { day: number; change: number }[] {
  const close = new Map<number, number>();
  for (const p of [...curve].sort((a, b) => a.time - b.time)) close.set(Math.floor(p.time / DAY), p.value);
  const keys = [...close.keys()];
  if (keys.length < 2) return [];
  const out: { day: number; change: number }[] = [];
  let prev = close.get(keys[0])!;
  // A day without a snapshot did not change.
  for (let d = keys[0] + 1; d <= keys[keys.length - 1]; d++) {
    const v = close.get(d) ?? prev;
    out.push({ day: d * DAY, change: v - prev });
    prev = v;
  }
  return out.slice(-days);
}

/** One bar a day, up in green and down in red, under the result line. */
export default function DailyResult({ curve }: { curve: { time: number; value: number }[] }) {
  const days = useMemo(() => dailyChanges(curve), [curve]);
  const peak = days.reduce((m, d) => Math.max(m, Math.abs(d.change)), 0);
  if (days.length < 2 || peak < 0.01) return null;
  const label = (t: number) => new Date(t * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
  const amount = (v: number) => `${v > 0 ? '+' : v < 0 ? '-' : ''}${Math.abs(v).toLocaleString('en-US', { maximumFractionDigits: Math.abs(v) < 100 ? 2 : 0 })} MRSN`;
  return (
    <div className="mt-3" data-testid="daily-result" style={{ maxWidth: days.length * 43 }}>
      <p className="text-xs text-dim mb-1.5 whitespace-nowrap">Result per day (UTC)</p>
      <div className="flex items-stretch gap-[3px] h-16 min-w-[160px]" role="img" aria-label={`Result per day: ${days.map((d) => `${label(d.day)} ${amount(d.change)}`).join(', ')}`}>
        {days.map((d) => (
          <div key={d.day} className="flex-1 min-w-0 max-w-[40px] flex flex-col" title={`${label(d.day)}: ${amount(d.change)}`}>
            <div className="flex-1 flex items-end">{d.change > 0 && <div className="w-full bg-green/70 rounded-t-[2px]" style={{ height: `${Math.max(4, (d.change / peak) * 100)}%` }} />}</div>
            <div className="h-px bg-border shrink-0" />
            <div className="flex-1 flex items-start">{d.change < 0 && <div className="w-full bg-red/70 rounded-b-[2px]" style={{ height: `${Math.max(4, (-d.change / peak) * 100)}%` }} />}</div>
          </div>
        ))}
      </div>
      <div className="flex justify-between gap-3 min-w-[160px] text-xs text-dim mt-1 whitespace-nowrap"><span>{label(days[0].day)}</span><span>{label(days[days.length - 1].day)}</span></div>
    </div>
  );
}
