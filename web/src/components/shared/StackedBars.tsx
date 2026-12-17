'use client';
import { useState } from 'react';
import { cn } from '@/lib/utils';

export interface StackedBar {
  key: string;
  /** Full name of the bar for its tooltip and the table view ("Wed 9 Dec 2026", "08:00 to 09:00 UTC"). */
  label: string;
  /** Short name under the axis; shown only for the bars listed in `ticks`. */
  tick?: string;
  /** The two stacked parts, bottom then top. */
  a: number;
  b: number;
  /** One more line for the tooltip ("12 fills"). */
  note?: string;
}

/**
 * Bars of two stacked parts (taker under maker everywhere it is used), one
 * scale, with a legend, a tooltip per bar (pointer, touch and keyboard) and a
 * table of the same numbers. The parts wear the series colours of
 * globals.css; all text stays in the text colours.
 */
export default function StackedBars({
  bars, aLabel, bLabel, format, ticks, height = 160, tableLabel, caption,
}: {
  bars: StackedBar[];
  aLabel: string;
  bLabel: string;
  format: (n: number) => string;
  /** Keys of the bars that get a label under the axis. */
  ticks: string[];
  height?: number;
  /** Heading of the first column of the table view ("Day", "Hour"). */
  tableLabel: string;
  /** What the bars measure, for the table's caption and screen readers. */
  caption: string;
}) {
  const [active, setActive] = useState<number | null>(null);
  const max = Math.max(0, ...bars.map((d) => d.a + d.b));
  const shown = active != null ? bars[active] : null;
  const tickSet = new Set(ticks);
  // The tooltip follows its bar but stays inside the chart.
  const at = active == null || bars.length === 0 ? 0 : ((active + 0.5) / bars.length) * 100;
  const align = at < 25 ? 'left-0' : at > 75 ? 'right-0' : 'left-1/2 -translate-x-1/2';

  return (
    <div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-dim mb-2" aria-hidden>
        <span className="inline-flex items-center gap-1.5 whitespace-nowrap"><span className="w-2.5 h-2.5 rounded-sm" style={{ background: 'var(--series-1)' }} />{aLabel}</span>
        <span className="inline-flex items-center gap-1.5 whitespace-nowrap"><span className="w-2.5 h-2.5 rounded-sm" style={{ background: 'var(--series-2)' }} />{bLabel}</span>
        <span className="ml-auto whitespace-nowrap">top of scale <span className="font-mono">{format(max)}</span></span>
      </div>
      <div className="relative" onMouseLeave={() => setActive(null)}>
        {shown && (
          <div
            role="status"
            className={cn('absolute z-10 -top-1 -translate-y-full pointer-events-none bg-surface-2 border border-border rounded-md px-2.5 py-1.5 text-xs whitespace-nowrap shadow-lg', align)}
          >
            <p className="text-foreground font-medium">{shown.label}</p>
            <p className="text-dim">{aLabel} <span className="font-mono text-foreground">{format(shown.a)}</span> · {bLabel} <span className="font-mono text-foreground">{format(shown.b)}</span></p>
            {shown.note && <p className="text-dim font-mono">{shown.note}</p>}
          </div>
        )}
        <div className="flex items-stretch border-b border-border" style={{ height }} role="img" aria-label={caption}>
          {bars.map((d, i) => {
            const total = d.a + d.b;
            const pct = (v: number) => (max > 0 ? `${(v / max) * 100}%` : '0%');
            return (
              <button
                key={d.key}
                type="button"
                tabIndex={-1}
                aria-label={`${d.label}: ${aLabel} ${format(d.a)}, ${bLabel} ${format(d.b)}`}
                onMouseEnter={() => setActive(i)}
                onFocus={() => setActive(i)}
                onBlur={() => setActive(null)}
                onClick={() => setActive(active === i ? null : i)}
                className={cn('flex-1 min-w-0 flex flex-col justify-end items-center gap-[2px] px-[1px] outline-none', active === i && 'bg-foreground/[0.05]')}
              >
                {total > 0 && d.b > 0 && (
                  <span className="w-full max-w-[22px] min-h-[2px] rounded-t-[4px]" style={{ height: pct(d.b), background: 'var(--series-2)' }} />
                )}
                {total > 0 && d.a > 0 && (
                  <span className={cn('w-full max-w-[22px] min-h-[2px]', d.b > 0 ? '' : 'rounded-t-[4px]')} style={{ height: pct(d.a), background: 'var(--series-1)' }} />
                )}
              </button>
            );
          })}
        </div>
        <div className="relative h-5 mt-1 text-xs text-dim font-mono" aria-hidden>
          {bars.map((d, i) => tickSet.has(d.key) && (
            <span
              key={d.key}
              className={cn('absolute top-0 whitespace-nowrap', i === 0 ? '' : i === bars.length - 1 ? '-translate-x-full' : '-translate-x-1/2')}
              style={{ left: `${i === 0 ? 0 : i === bars.length - 1 ? 100 : ((i + 0.5) / bars.length) * 100}%` }}
            >{d.tick ?? d.label}</span>
          ))}
        </div>
      </div>
      <details className="mt-1">
        <summary className="text-xs text-dim hover:text-foreground cursor-pointer select-none w-fit">Show as a table</summary>
        <div className="mt-2 max-h-64 overflow-y-auto border border-border rounded-lg">
          <table className="w-full text-xs">
            <caption className="sr-only">{caption}</caption>
            <thead className="sticky top-0 bg-surface-2">
              <tr className="text-dim">
                <th className="text-left font-medium px-3 py-1.5">{tableLabel}</th>
                <th className="text-right font-medium px-3 py-1.5">{aLabel}</th>
                <th className="text-right font-medium px-3 py-1.5">{bLabel}</th>
                <th className="text-right font-medium px-3 py-1.5">Total</th>
              </tr>
            </thead>
            <tbody>
              {bars.map((d) => (
                <tr key={d.key} className="border-t border-border/50">
                  <th scope="row" className="text-left font-normal text-foreground/80 px-3 py-1.5 whitespace-nowrap">{d.label}</th>
                  <td className="text-right px-3 py-1.5 text-foreground/80">{format(d.a)}</td>
                  <td className="text-right px-3 py-1.5 text-foreground/80">{format(d.b)}</td>
                  <td className="text-right px-3 py-1.5 text-foreground">{format(d.a + d.b)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
}
