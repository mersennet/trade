'use client';
import { useEffect, useRef } from 'react';

// One array for every render without flows: a new [] each time would rebuild the chart.
const NO_FLOWS: { time: string; amount: number }[] = [];

/** Compact equity/PnL line chart (lightweight-charts), green when the final
 * value is up, red when down. Shared by Analytics, Portfolio and trader pages. */
export default function EquityCurve({ data, height = 180, flows = NO_FLOWS }: { data: { time: number; value: number }[]; height?: number; flows?: { time: string; amount: number }[] }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<unknown>(null);

  useEffect(() => {
    // One chart per effect run. The async import can resolve after the
    // effect was cleaned up (route change, data change), so every step after
    // an await checks `disposed`; the cleanup removes exactly the chart this
    // run created, disconnects its ResizeObserver first, and tolerates a
    // chart that lightweight-charts already tore down ("Object is disposed").
    if (!containerRef.current || data.length < 2) return;
    let disposed = false;
    let chart: { remove: () => void; applyOptions: (o: unknown) => void } | null = null;
    let ro: ResizeObserver | null = null;
    (async () => {
      const { createChart, LineSeries, createSeriesMarkers } = await import('lightweight-charts');
      if (disposed || !containerRef.current) return;
      const c = createChart(containerRef.current, {
        width: containerRef.current.clientWidth,
        height,
        layout: {
          background: { color: 'transparent' },
          textColor: 'rgba(255,255,255,0.55)',
          // Numbers in the mono face, at the 12 px floor of the rest of the page.
          fontSize: 12,
          fontFamily: '"JetBrains Mono", "SF Mono", ui-monospace, monospace',
        },
        grid: {
          vertLines: { color: 'rgba(255,255,255,0.03)' },
          horzLines: { color: 'rgba(255,255,255,0.03)' },
        },
        crosshair: {
          vertLine: { color: 'rgba(43,217,106,0.25)', labelBackgroundColor: '#101511' },
          horzLine: { color: 'rgba(43,217,106,0.25)', labelBackgroundColor: '#101511' },
        },
        // entireTextOnly: no label cut in half at the top or bottom edge.
        rightPriceScale: { borderColor: 'rgba(255,255,255,0.06)', entireTextOnly: true },
        timeScale: { borderColor: 'rgba(255,255,255,0.06)' },
      });
      chart = c as unknown as typeof chart;
      chartRef.current = c;

      const { points, bucket } = evenTimeSeries(data);
      const lastValue = points[points.length - 1].value;
      const axis = axisFormat(points.map((d) => d.value));
      let series: { priceToCoordinate: (price: number) => number | null } | null = null;
      const created = c.addSeries(LineSeries, {
        color: lastValue >= 0 ? '#2bd96a' : '#ef4444',
        lineWidth: 2,
        crosshairMarkerRadius: 4,
        priceFormat: {
          type: 'custom',
          minMove: 0.01,
          formatter: (v: number) => axis.one(v),
          // The label of the last value is drawn on the axis at the line's end. A
          // grid label at about the same height showed through above and below
          // it: that one grid label is left out (its grid line stays).
          tickmarksFormatter: (prices: number[]) => {
            const labels = axis.ticks(prices);
            let lastY: number | null = null;
            try { lastY = series ? series.priceToCoordinate(lastValue) : null; } catch { /* scale not ready */ }
            if (lastY == null) return labels;
            return labels.map((label, i) => {
              let y: number | null = null;
              try { y = series!.priceToCoordinate(prices[i]); } catch { /* keep the label */ }
              return y != null && Math.abs(y - lastY!) < LABEL_CLEARANCE_PX ? '' : label;
            });
          },
        },
      });
      series = created as unknown as typeof series;

      // Minutes and hours on the axis only when the whole curve spans less than a few days.
      c.applyOptions({ timeScale: { timeVisible: bucket < 86400, secondsVisible: false } });

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      created.setData(points as any);
      // Money put in (arrow up) or taken out: the line itself does not move with it.
      const marks = new Map<number, number>();
      for (const f of flows) {
        const t = Math.floor(new Date(f.time).getTime() / 1000);
        const at = t - (t % bucket);
        if (at >= points[0].time && at <= points[points.length - 1].time) marks.set(at, (marks.get(at) || 0) + f.amount);
      }
      if (marks.size) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        createSeriesMarkers(created as any, [...marks].sort((a, b) => a[0] - b[0]).map(([time, amount]) => ({
          time, position: amount > 0 ? 'belowBar' : 'aboveBar', shape: amount > 0 ? 'arrowUp' : 'arrowDown', color: '#8e9792', size: 0.8,
          text: `${amount > 0 ? '+' : '-'}${Math.abs(amount).toLocaleString('en-US', { maximumFractionDigits: 0 })}`,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        })) as any);
      }
      c.timeScale().fitContent();

      ro = new ResizeObserver(() => {
        if (disposed || !containerRef.current) return;
        try { c.applyOptions({ width: containerRef.current.clientWidth }); } catch { /* chart already removed */ }
      });
      ro.observe(containerRef.current);
    })().catch(() => { /* chart is decorative; the page stays usable without it */ });

    return () => {
      disposed = true;
      ro?.disconnect();
      if (chartRef.current === chart) chartRef.current = null;
      // A paint queued by the last update runs on the next frame and throws
      // "Object is disposed" if the chart is already gone: remove it after that frame.
      const c = chart;
      requestAnimationFrame(() => { try { c?.remove(); } catch { /* already disposed */ } });
    };
  }, [data, height, flows]);

  if (data.length < 2) {
    return (
      <div className="flex items-center justify-center text-dim text-xs" style={{ height }}>
        Not enough trades for a curve yet
      </div>
    );
  }

  // The chart's height is held from the first paint: the canvas arrives after a
  // dynamic import and would otherwise push what is below it down.
  return <div ref={containerRef} className="w-full" style={{ height }} />;
}

// A 12 px label in its box is about 20 px tall: a grid label whose centre is
// closer than this to the last value's centre would touch it.
const LABEL_CLEARANCE_PX = 18;

/**
 * Numbers for the value axis: one unit for the whole axis (K, M or B once the
 * values are large) and as many decimals as the grid values need, so "161.72K"
 * and "161.73K" stay apart and a phone-width axis is not filled by
 * "161724.99". `ticks` formats the grid labels together; `one` formats a
 * single value (the last value's label, the crosshair) in the same unit.
 */
export function axisFormat(values: number[]): { one: (v: number) => string; ticks: (prices: number[]) => string[] } {
  const peak = values.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
  const [unit, suffix] = peak >= 1e9 ? [1e9, 'B'] : peak >= 1e6 ? [1e6, 'M'] : peak >= 1e4 ? [1e3, 'K'] : [1, ''];
  const text = (v: number, decimals: number) => {
    const body = (Math.abs(v) / unit).toFixed(decimals);
    if (Number(body) === 0) return '0';
    return (v < 0 ? '-' : '') + body + suffix;
  };
  // Decimals of the last grid drawn: a single value is shown one digit finer.
  let gridDecimals = unit === 1 ? 1 : 2;
  return {
    one: (v) => text(v, Math.min(gridDecimals + 1, 4)),
    ticks: (prices) => {
      // The fewest decimals that write every grid value exactly (a 2.5K step needs one: "7.5K", not "8K").
      const exact = (d: number) => prices.every((p) => { const x = (Math.abs(p) / unit) * 10 ** d; return Math.abs(x - Math.round(x)) < 1e-6 * Math.max(1, x); });
      let d = 0;
      while (d < 4 && !exact(d)) d++;
      gridDecimals = d;
      return prices.map((p) => text(p, gridDecimals));
    },
  };
}

/**
 * lightweight-charts spaces points evenly by index, not by time, so a burst of
 * trades on one day took several tick positions that all read "8" (8 Oct) on
 * the portfolio chart. One point per time bucket (a day; an hour or a minute
 * for short curves), carrying the last value through quiet buckets, makes the
 * spacing follow time and every axis label distinct. At most ~600 points.
 */
export function evenTimeSeries(data: { time: number; value: number }[]): { points: { time: number; value: number }[]; bucket: number } {
  const sorted = [...data].sort((a, b) => a.time - b.time);
  if (sorted.length < 2) return { points: sorted, bucket: 86400 };
  const span = sorted[sorted.length - 1].time - sorted[0].time;
  let bucket = span > 3 * 86400 ? 86400 : span > 6 * 3600 ? 3600 : 60;
  while (span / bucket > 600) bucket *= 2;
  const last = new Map<number, number>();
  for (const d of sorted) last.set(d.time - (d.time % bucket), d.value); // the bucket's closing value
  const first = sorted[0].time - (sorted[0].time % bucket);
  const end = sorted[sorted.length - 1].time - (sorted[sorted.length - 1].time % bucket);
  const points: { time: number; value: number }[] = [];
  let value = sorted[0].value;
  for (let t = first; t <= end; t += bucket) {
    if (last.has(t)) value = last.get(t)!;
    points.push({ time: t, value });
  }
  if (points.length < 2) return { points: sorted.filter((d, i, a) => i === 0 || d.time !== a[i - 1].time), bucket: 60 };
  return { points, bucket };
}
