/**
 * One plain line for a wallet or node error. The wallet library wraps the real
 * reason ("could not coalesce error") and names a stale transaction number in
 * its own words ("nonce has already been used"): neither tells a trader what to do.
 */
export function walletErrorText(e: unknown): string {
  const x = (e ?? {}) as { message?: string; code?: unknown; error?: { message?: string }; info?: { error?: { message?: string } } };
  const raw = x.message || '';
  const inner = x.info?.error?.message || x.error?.message || '';
  if (x.code === 'NONCE_EXPIRED' || /nonce has already been used|nonce too low/i.test(`${raw} ${inner}`)) {
    return 'your wallet used an old transaction number, so nothing was sent. Reload the page and try again. If it repeats, clear the activity data of this account in your wallet settings.';
  }
  if (inner && /could not coalesce error/i.test(raw)) return inner;
  return raw || 'unknown error';
}
