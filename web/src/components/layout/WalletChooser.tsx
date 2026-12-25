'use client';
import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { requestWalletAnnouncements, useAnnouncedWallets, type WalletChoice } from '@/hooks/useWallet';
import { WALLETCONNECT_PROJECT_ID } from '@/lib/walletconnect';
import TermsLine, { acceptTerms } from '@/components/shared/TermsLine';

/** The docs' wallet guide (network details, MetaMask steps). */
const WALLET_GUIDE = 'https://docs.mersennet.com/getting-started/wallet-setup/';

export type WalletPick = { kind: 'injected'; choice: WalletChoice } | { kind: 'walletconnect' };

const FOCUSABLE = 'button:not([disabled]), a[href]';

/**
 * "Connect wallet" opens this: one row per wallet the browser announced
 * (EIP-6963, with the wallet's own name and icon), one "Browser wallet" row
 * when an older wallet only sets window.ethereum, WalletConnect for a phone
 * wallet, and a way out for someone with no wallet. It is shown even when
 * there is a single choice: it says what is about to happen before the
 * wallet's own window opens.
 *
 * A dialog: focus stays inside it, Escape or a click outside closes it, and
 * focus goes back to where it was. Rendered on <body> because the header it
 * is opened from has a backdrop filter, which would trap a fixed layer.
 */
export default function WalletChooser({ open, onClose, onPick }: {
  open: boolean;
  onClose: () => void;
  onPick: (pick: WalletPick) => void;
}) {
  const wallets = useAnnouncedWallets();
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    // A wallet enabled since the page loaded announces itself now.
    requestWalletAnnouncements();
    const before = document.activeElement as HTMLElement | null;
    const panel = panelRef.current;
    (panel?.querySelector<HTMLElement>('[data-wallet-entry]') ?? panel)?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.stopPropagation(); onClose(); return; }
      if (e.key !== 'Tab' || !panel) return;
      const items = Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE));
      if (items.length === 0) { e.preventDefault(); return; }
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement as HTMLElement | null;
      if (!active || !panel.contains(active)) { e.preventDefault(); first.focus(); }
      else if (e.shiftKey && active === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && active === last) { e.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      if (before && document.contains(before)) before.focus();
    };
  }, [open, onClose]);

  if (!open || typeof document === 'undefined') return null;

  const pick = (p: WalletPick) => { acceptTerms(); onPick(p); };

  const legacy = typeof window !== 'undefined' ? window.ethereum : undefined;
  const walletConnect = !!WALLETCONNECT_PROJECT_ID;
  const row = 'w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-left border border-transparent hover:bg-surface-2 hover:border-border focus-visible:bg-surface-2 focus-visible:border-primary/50 outline-none transition-colors';
  const name = 'block text-[14px] font-medium text-foreground truncate';
  const sub = 'block text-[12px] text-dim';
  const tile = 'w-8 h-8 rounded-md bg-surface-2 border border-border flex items-center justify-center shrink-0 text-muted overflow-hidden';

  return createPortal(
    <div
      className="fixed inset-0 z-[95] flex items-end sm:items-center justify-center bg-black/70 p-3 sm:p-4"
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}
      data-testid="wallet-chooser"
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="wallet-chooser-title"
        aria-describedby="wallet-chooser-note"
        tabIndex={-1}
        className="w-full max-w-sm bg-surface border border-border rounded-xl shadow-2xl outline-none"
      >
        <div className="flex items-start justify-between gap-3 px-4 pt-4">
          <h2 id="wallet-chooser-title" className="text-[15px] font-semibold text-foreground">Connect a wallet</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="-mt-1 -mr-1.5 w-8 h-8 flex items-center justify-center rounded-md text-dim hover:text-foreground hover:bg-surface-2 transition-colors"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" aria-hidden><line x1="6" y1="6" x2="18" y2="18" /><line x1="18" y1="6" x2="6" y2="18" /></svg>
          </button>
        </div>
        <p id="wallet-chooser-note" className="px-4 mt-1 text-[13px] text-dim leading-relaxed">
          Pick a wallet. It will ask you to approve the connection and, the first time, to add the Mersennet testnet. Nothing here has real value.
        </p>

        <ul className="px-2 py-3 space-y-0.5">
          {wallets.map((w) => (
            <li key={w.id}>
              <button type="button" data-wallet-entry onClick={() => pick({ kind: 'injected', choice: { provider: w.provider, rdns: w.rdns || undefined } })} className={row}>
                <span className={tile}>
                  {w.icon
                    // eslint-disable-next-line @next/next/no-img-element
                    ? <img src={w.icon} alt="" width={32} height={32} className="w-full h-full object-contain" />
                    : <WalletGlyph />}
                </span>
                <span className="min-w-0">
                  <span className={name}>{w.name}</span>
                  <span className={sub}>Found in this browser</span>
                </span>
              </button>
            </li>
          ))}
          {wallets.length === 0 && legacy && (
            <li>
              <button type="button" data-wallet-entry onClick={() => pick({ kind: 'injected', choice: { provider: legacy } })} className={row}>
                <span className={tile}><WalletGlyph /></span>
                <span className="min-w-0">
                  <span className={name}>Browser wallet</span>
                  <span className={sub}>The wallet extension in this browser</span>
                </span>
              </button>
            </li>
          )}
          {wallets.length === 0 && !legacy && (
            <li className="px-3 py-2.5 text-[13px] text-dim leading-relaxed" data-testid="wallet-chooser-none">
              No wallet found in this browser.{' '}
              <span className="md:hidden">Open this page in the browser of your wallet app{walletConnect ? ', or use WalletConnect.' : '.'}</span>
              <span className="hidden md:inline">
                {walletConnect
                  ? 'Use WalletConnect with a wallet on your phone, or install a wallet extension and reload.'
                  : 'Install a wallet extension and reload.'}
              </span>
            </li>
          )}
          {walletConnect && (
            <li>
              <button type="button" data-wallet-entry onClick={() => pick({ kind: 'walletconnect' })} className={row}>
                <span className={tile}>
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                    <rect x="3" y="3" width="7" height="7" rx="1" /><rect x="14" y="3" width="7" height="7" rx="1" /><rect x="3" y="14" width="7" height="7" rx="1" /><path d="M14 14h3v3h-3zM20 14v.01M14 20v.01M17 20h3v-3" />
                  </svg>
                </span>
                <span className="min-w-0">
                  <span className={name}>WalletConnect</span>
                  <span className={sub}>
                    <span className="md:hidden">Use a wallet app on this phone</span>
                    <span className="hidden md:inline">Scan a QR code with a wallet on your phone</span>
                  </span>
                </span>
              </button>
            </li>
          )}
        </ul>

        <div className="px-4 py-3 border-t border-border text-[13px] text-dim space-y-1.5">
          <p>
            No wallet yet?{' '}
            <a href={WALLET_GUIDE} target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">Read the wallet guide</a>
          </p>
          <TermsLine />
        </div>
      </div>
    </div>,
    document.body,
  );
}

function WalletGlyph() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M21 12V7H5a2 2 0 0 1 0-4h14v4" /><path d="M3 5v14a2 2 0 0 0 2 2h16v-5" /><path d="M18 12a2 2 0 0 0 0 4h4v-4Z" />
    </svg>
  );
}
