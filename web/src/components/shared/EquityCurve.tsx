'use client';
import { useEffect, useRef } from 'react';

/** Compact equity/PnL line chart (lightweight-charts), green when the final
 * value is up, red when down. Shared by Analytics, Portfolio and trader pages. */
export default function EquityCurve({ data, height = 180 }: { data: { time: number; value: number }[]; height?: number }) {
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
      const { createChart, LineSeries } = await import('lightweight-charts');
      if (disposed || !containerRef.current) return;
      const c = createChart(containerRef.current, {
        width: containerRef.current.clientWidth,
        height,
        layout: {
          background: { color: 'transparent' },
          textColor: 'rgba(255,255,255,0.4)',
          fontSize: 10,
        },
        grid: {
          vertLines: { color: 'rgba(255,255,255,0.03)' },
          horzLines: { color: 'rgba(255,255,255,0.03)' },
        },
        crosshair: {
          vertLine: { color: 'rgba(43,217,106,0.25)', labelBackgroundColor: '#101511' },
          horzLine: { color: 'rgba(43,217,106,0.25)', labelBackgroundColor: '#101511' },
        },
        rightPriceScale: { borderColor: 'rgba(255,255,255,0.06)' },
        timeScale: { borderColor: 'rgba(255,255,255,0.06)' },
      });
      chart = c as unknown as typeof chart;
      chartRef.current = c;

      const series = c.addSeries(LineSeries, {
        color: data[data.length - 1].value >= 0 ? '#2bd96a' : '#ef4444',
        lineWidth: 2,
        crosshairMarkerRadius: 4,
        priceFormat: { type: 'price', precision: 2, minMove: 0.01 },
      });

      const { points, bucket } = evenTimeSeries(data);
      // Minutes and hours on the axis only when the whole curve spans less than a few days.
      c.applyOptions({ timeScale: { timeVisible: bucket < 86400, secondsVisible: false } });

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      series.setData(points as any);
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
  }, [data, height]);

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
