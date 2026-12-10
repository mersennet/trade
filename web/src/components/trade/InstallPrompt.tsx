'use client';
import { useEffect, useState } from 'react';
import { useStore } from '@/stores/useStore';

/**
 * "Install the app": one dismissible line on a phone, once the visitor has a
 * reason to come back (a first placed order, or a third visit).
 *
 * Android and other Chromium browsers fire `beforeinstallprompt` when the site
 * can be installed; the button hands the visitor the browser's own install
 * sheet. iOS Safari has no such event, so the line says where the option is.
 * Nothing is shown inside the installed app, in a browser that offers no
 * install, or after the line was dismissed (remembered in this browser).
 */
const DISMISSED_KEY = 'mersennet-trade_install_dismissed';
const VISITS_KEY = 'mersennet-trade_visits';
const VISIT_COUNTED_KEY = 'mersennet-trade_visit_counted';
const firstOrderKey = (address: string) => `mersennet-trade_first_order_${address.toLowerCase()}`;

interface InstallEvent extends Event {
  prompt: () => Promise<unknown>;
  userChoice?: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

// The browser fires the event once, soon after load: it is caught as soon as
// this file is loaded, not when the line first renders.
let pendingInstall: InstallEvent | null = null;
const installListeners = new Set<() => void>();
if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault(); // no browser banner of its own: the line below offers it
    pendingInstall = e as InstallEvent;
    installListeners.forEach((l) => l());
  });
  window.addEventListener('appinstalled', () => {
    pendingInstall = null;
    installListeners.forEach((l) => l());
  });
}

const read = (store: 'local' | 'session', key: string): string | null => {
  try { return (store === 'local' ? localStorage : sessionStorage).getItem(key); } catch { return null; }
};
const write = (store: 'local' | 'session', key: string, value: string) => {
  try { (store === 'local' ? localStorage : sessionStorage).setItem(key, value); } catch { /* storage unavailable: lasts for this visit */ }
};

export default function InstallPrompt() {
  const address = useStore((s) => s.wallet.address);
  // An open position or a resting order of this wallet is a placed order.
  const hasOrderNow = useStore((s) => !!s.wallet.address
    && ((s.positions.length > 0 && s.positionsOwner === s.wallet.address.toLowerCase())
      || s.orders.some((o) => o.owner?.toLowerCase() === s.wallet.address!.toLowerCase())));
  const [installEvent, setInstallEvent] = useState<InstallEvent | null>(null);
  // Read from the browser after hydration; null until then (and on the server).
  const [device, setDevice] = useState<{ ios: boolean; visits: number; dismissed: boolean } | null>(null);
  const [orderedBefore, setOrderedBefore] = useState(false);

  useEffect(() => {
    const sync = () => setInstallEvent(pendingInstall);
    sync();
    installListeners.add(sync);
    return () => { installListeners.delete(sync); };
  }, []);

  useEffect(() => {
    const nav = window.navigator as Navigator & { standalone?: boolean };
    const standalone = window.matchMedia('(display-mode: standalone)').matches || nav.standalone === true;
    const phone = window.matchMedia('(max-width: 767px)').matches;
    if (standalone || !phone) return;
    // One visit per browser session, however many pages it opens.
    let visits = Number(read('local', VISITS_KEY)) || 0;
    if (!read('session', VISIT_COUNTED_KEY)) {
      visits += 1;
      write('local', VISITS_KEY, String(visits));
      write('session', VISIT_COUNTED_KEY, '1');
    }
    const ua = nav.userAgent;
    // iPhone or iPad, in Safari itself (the other iOS browsers name themselves).
    const ios = /iPhone|iPad|iPod/.test(ua) && /Safari/.test(ua) && !/CriOS|FxiOS|EdgiOS|OPiOS|GSA\//.test(ua);
    setDevice({ ios, visits, dismissed: read('local', DISMISSED_KEY) === '1' });
  }, []);

  useEffect(() => {
    setOrderedBefore(!!address && read('local', firstOrderKey(address)) === '1');
  }, [address]);

  if (!device || device.dismissed) return null;
  if (!(hasOrderNow || orderedBefore || device.visits >= 3)) return null;
  if (!installEvent && !device.ios) return null;

  const dismiss = () => {
    write('local', DISMISSED_KEY, '1');
    setDevice({ ...device, dismissed: true });
  };
  const install = async () => {
    if (!installEvent) return;
    try {
      await installEvent.prompt();
      await installEvent.userChoice;
    } catch { /* the browser refused to show its sheet: nothing more to offer */ }
    // Installed or declined, the browser's event is spent and the question was answered.
    pendingInstall = null;
    setInstallEvent(null);
    dismiss();
  };

  return (
    <div data-testid="install-prompt" className="md:hidden shrink-0 flex items-center gap-2 pl-3 pr-1.5 py-1.5 bg-surface-2 border-b border-border text-[13px] text-muted">
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="shrink-0 text-primary" aria-hidden>
        <rect x="6" y="2" width="12" height="20" rx="2" /><path d="M12 7v7" /><path d="m9 11 3 3 3-3" />
      </svg>
      <p className="flex-1 min-w-0 leading-snug">
        {/* With the browser's own install sheet one tap away, the words stop at the offer. */}
        <span className="font-medium text-foreground">Install the app{installEvent ? '' : '.'}</span>
        {!installEvent && ' In Safari, tap Share, then Add to Home Screen.'}
      </p>
      {installEvent && (
        <button
          type="button"
          onClick={install}
          className="px-2.5 py-1 rounded-md bg-primary/15 text-primary text-[12px] font-medium active:bg-primary/25 whitespace-nowrap"
        >Install</button>
      )}
      <button
        type="button"
        onClick={dismiss}
        aria-label="Hide the install line for good"
        className="w-8 h-8 flex items-center justify-center rounded text-dim active:text-foreground shrink-0"
      >
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" aria-hidden><line x1="6" y1="6" x2="18" y2="18" /><line x1="18" y1="6" x2="6" y2="18" /></svg>
      </button>
    </div>
  );
}
