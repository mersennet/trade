'use client';
import { useEffect, useState } from 'react';
import { cn } from '@/lib/utils';

/**
 * Three-step tour of the trade terminal, for whoever asks for it ("Show me
 * around" in the checklist): nothing opens by itself over the market.
 * Anchored to real regions of the page (market bar, order form,
 * book/positions) via data-tour attributes.
 */
const START = 'mersennet-trade:tour';
export const startTour = () => window.dispatchEvent(new Event(START));

const STEPS = [
  {
    anchor: '[data-tour="market-bar"]',
    title: 'Pick your market',
    body: 'The price, best bid and ask, the outside index price, open interest and the long/short split live here. Click any market to switch.',
  },
  {
    anchor: '[data-trade-form]',
    title: 'Place wallet-signed orders',
    body: 'Every order is a signed transaction to the on-chain order book. Fills land in about 2 seconds. Set a bracket right after.',
  },
  {
    anchor: '[data-tour="positions"]',
    title: 'Track positions & brackets',
    body: 'Positions, open orders, fills and your TP/SL brackets live in this panel. Hover the book for instant fill pricing.',
  },
];

export default function OnboardingTour() {
  const [step, setStep] = useState(0);
  const [visible, setVisible] = useState(false);
  const [rect, setRect] = useState<DOMRect | null>(null);

  useEffect(() => {
    const show = () => { setStep(0); setVisible(true); };
    window.addEventListener(START, show);
    return () => window.removeEventListener(START, show);
  }, []);

  useEffect(() => {
    if (!visible) return;
    const measure = () => {
      const el = document.querySelector(STEPS[step].anchor);
      setRect(el ? el.getBoundingClientRect() : null);
    };
    measure();
    window.addEventListener('resize', measure);
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setVisible(false); };
    document.addEventListener('keydown', onKey);
    return () => { window.removeEventListener('resize', measure); document.removeEventListener('keydown', onKey); };
  }, [visible, step]);

  if (!visible) return null;

  const finish = () => setVisible(false);

  const s = STEPS[step];

  return (
    <div className="fixed inset-0 z-[90] overflow-hidden">
      <div className={cn('absolute inset-0', !rect && 'bg-black/60')} onClick={finish} />
      {rect && (
        <div
          // The shadow dims everything but the part the step is about.
          className="absolute border-2 border-primary/60 rounded-xl pointer-events-none transition-all duration-300 shadow-[0_0_0_200vmax_rgba(0,0,0,0.6)]"
          style={{ top: rect.top - 6, left: rect.left - 6, width: rect.width + 12, height: rect.height + 12 }}
        />
      )}
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`Tour step ${step + 1} of ${STEPS.length}: ${s.title}`}
        className={cn(
          'absolute w-72 bg-surface border border-border rounded-xl shadow-2xl p-4',
          !rect && 'left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2'
        )}
        style={rect ? {
          top: Math.min(window.innerHeight - 190, rect.bottom + 14),
          left: Math.max(12, Math.min(window.innerWidth - 300, rect.left)),
        } : undefined}
      >
        <div className="flex items-center justify-between mb-2">
          <p className="text-[13px] font-semibold text-foreground">{s.title}</p>
          <span className="text-[10px] text-dim font-mono">{step + 1}/{STEPS.length}</span>
        </div>
        <p className="text-[11.5px] text-dim leading-relaxed mb-3">{s.body}</p>
        <div className="flex items-center justify-between">
          <button onClick={finish} className="text-[11px] text-dim hover:text-foreground transition-colors">Close</button>
          <button
            onClick={() => (step === STEPS.length - 1 ? finish() : setStep(step + 1))}
            className="px-3.5 py-1.5 bg-primary text-black rounded-md text-[11.5px] font-semibold hover:brightness-110 transition-all"
          >{step === STEPS.length - 1 ? 'Done' : 'Next'}</button>
        </div>
      </div>
    </div>
  );
}
