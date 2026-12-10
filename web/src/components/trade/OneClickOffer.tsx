'use client';
import { useOneClickSetup } from '@/components/shared/SettingsModal';

const OFFER_DONE_KEY = 'mersennet-trade_oneclick_offer_done';

/** The offer was answered (or seen and passed over) in this browser session. */
export function oneClickOfferDone(): boolean {
  try { return sessionStorage.getItem(OFFER_DONE_KEY) === '1'; } catch { return false; }
}

export function markOneClickOfferDone(): void {
  try { sessionStorage.setItem(OFFER_DONE_KEY, '1'); } catch { /* storage unavailable: asked again on the next order */ }
}

/**
 * One-click trading offered where it is first useful: in the confirmation of
 * the first order of a session. "Enable" runs the same flow as Settings
 * (`useOneClickSetup`); "Not now" is remembered for the session.
 */
export default function OneClickOffer({ onDismiss }: { onDismiss: () => void }) {
  const { isConnected, oneClickEnabled, status, busy, step, error, enable } = useOneClickSetup();
  // Nothing to offer without a wallet, or before the chain allows agent keys.
  if (!isConnected || (status && !status.active)) return null;

  if (oneClickEnabled) {
    return (
      <div data-testid="one-click-offer" role="status" className="rounded-md border border-primary/30 bg-primary/[0.06] px-2.5 py-2 text-[11px] leading-snug text-foreground">
        One-click trading is on. This order needs no wallet signature.
      </div>
    );
  }

  return (
    <div data-testid="one-click-offer" className="rounded-md border border-border bg-surface-2 px-2.5 py-2">
      <p className="text-[11px] leading-snug text-muted">
        <span className="font-semibold text-foreground">One-click trading.</span>{' '}
        A session key in this browser can place and cancel orders for this account without a wallet signature, and it cannot withdraw.
      </p>
      {step && <p role="status" className="mt-1.5 text-[11px] leading-snug text-primary">{step}</p>}
      {error && <p role="alert" className="mt-1.5 text-[11px] leading-snug text-red">{error}</p>}
      <div className="mt-2 flex items-center gap-2">
        <button
          type="button" data-one-click-enable
          onClick={() => void enable()}
          disabled={!!busy}
          className="px-2.5 py-1 rounded-md bg-primary text-[11px] font-semibold text-[#02120a] hover:bg-primary-hover transition-colors disabled:opacity-60 disabled:cursor-wait"
        >{busy === 'enable' ? 'Setting up…' : 'Enable'}</button>
        <button
          type="button" data-one-click-later
          onClick={() => { markOneClickOfferDone(); onDismiss(); }}
          disabled={!!busy}
          className="px-2.5 py-1 rounded-md border border-border text-[11px] font-medium text-dim hover:text-foreground transition-colors disabled:opacity-60"
        >Not now</button>
      </div>
    </div>
  );
}
