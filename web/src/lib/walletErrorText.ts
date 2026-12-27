/**
 * One plain line for a wallet or node error. The wallet library wraps the real
 * reason ("could not coalesce error") and names a stale transaction number in
 * its own words ("nonce has already been used"): neither tells a trader what to do.
 *
 * `oneClick`: the transaction was signed by the one-click (agent) key. That key
 * lives in this browser and takes its next transaction number from the chain at
 * every send, so the wallet's settings have nothing to do with it: a stale number
 * there means another transaction of the same key went out at the same moment
 * (another tab of the terminal, a bracket or conditional order firing).
 */
export function walletErrorText(e: unknown, { oneClick = false }: { oneClick?: boolean } = {}): string {
  const x = (e ?? {}) as { message?: string; code?: unknown; error?: { message?: string }; info?: { error?: { message?: string } } };
  const raw = x.message || '';
  const inner = x.info?.error?.message || x.error?.message || '';
  if (x.code === 'NONCE_EXPIRED' || /nonce has already been used|nonce too low/i.test(`${raw} ${inner}`)) {
    return oneClick
      ? 'your one-click key used a transaction number that another order from this key had just taken (another tab of the terminal, or a bracket or conditional order), so nothing was sent. Wait a few seconds and try again. If it repeats, close the other terminal tabs.'
      : 'your wallet used an old transaction number, so nothing was sent. Reload the page and try again. If it repeats, clear the activity data of this account in your wallet settings.';
  }
  if (inner && /could not coalesce error/i.test(raw)) return inner;
  return raw || 'unknown error';
}
