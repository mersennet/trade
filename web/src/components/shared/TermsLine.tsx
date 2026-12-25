/** Kept from the welcome window this line replaced, so whoever accepted there has accepted. */
const TERMS_KEY = 'mersennet-trade_welcome_acknowledged_v2';

/** Call it when the visitor goes on from a place that shows the TermsLine. */
export function acceptTerms() {
  try {
    if (!localStorage.getItem(TERMS_KEY)) localStorage.setItem(TERMS_KEY, JSON.stringify({ at: Date.now() }));
  } catch { /* storage unavailable: the line is shown again next time */ }
}

/** Shown wherever somebody starts using an account: the market itself is open to look at. */
export default function TermsLine({ action = 'connecting', className = '' }: { action?: string; className?: string }) {
  return (
    <p className={`text-[12px] text-dim ${className}`} data-testid="terms-line">
      By {action} you accept the{' '}
      <a href="/risk" target="_blank" className="underline hover:text-foreground">risk disclosure</a> and the{' '}
      <a href="/terms" target="_blank" className="underline hover:text-foreground">terms of use</a>.
    </p>
  );
}
